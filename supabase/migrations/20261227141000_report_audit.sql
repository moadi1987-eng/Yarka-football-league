-- A manager-approved score sheet supplies wins even if a player has not
-- reported. Reopening it immediately restores the previous approval policy.
begin;
set local lock_timeout='5s';

create view public.league_official_scores with (security_invoker=true) as
select sheet.game_id, side.n::smallint as team_no,
       count(*) filter(where (r->>'winner')::int=side.n)::int as wins,
       sum(case when (r->>'a')::int=side.n then (r->>'ga')::int
                when (r->>'b')::int=side.n then (r->>'gb')::int else 0 end)::int as goals,
       count(*) filter(where side.n in ((r->>'a')::int,(r->>'b')::int))::int as played
from public.league_rounds sheet
join public.games g on g.id=sheet.game_id and not g.cancelled and not g.series_paused
cross join lateral generate_series(1,sheet.team_count) side(n)
cross join lateral jsonb_array_elements(sheet.rounds) round_data(r)
where sheet.finalized
group by sheet.game_id,side.n;
revoke all on public.league_official_scores from public,anon,authenticated;

create or replace view public.league_team_results with (security_invoker=true) as
with submitted as (
  select r.game_id,a.team_no,min(r.wins) as lowest,max(r.wins) as highest,
         min(r.wins) filter(where r.approved) as approved
    from public.league_eligible_reports r
    join public.league_attendance a using(game_id,player_id)
   where a.team_no is not null
   group by r.game_id,a.team_no
)
select game_id,team_no,s.lowest as team_wins,coalesce(o.wins,s.approved) as approved_wins,
       coalesce(s.lowest<>s.highest or s.lowest<>o.wins,false) as conflict
from submitted s full join public.league_official_scores o using(game_id,team_no);
revoke all on public.league_team_results from public,anon,authenticated;

-- Return the participant rows and all inputs to the audit in the same read.
-- Historical averages include only earlier, completed, approved matches.
create function public.admin_report_context(p_game uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  g public.games%rowtype;
  sheet public.league_rounds%rowtype;
  period tstzrange;
  people jsonb;
  hist jsonb;
  missing int;
  stamp timestamptz:=statement_timestamp();
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  select * into g from public.games where id=p_game and not cancelled and not series_paused;
  if not found then raise exception 'משחק לא זמין' using errcode='22023'; end if;
  period:=public.league_report_window(g);
  select * into sheet from public.league_rounds where game_id=p_game;
  select coalesce(jsonb_agg(to_jsonb(a) order by a.team_no nulls first,a.full_name,a.player_id),'[]'::jsonb)
    into people from public.league_win_rows a where a.game_id=p_game;
  select count(*) into missing from public.league_attendance_roster(p_game)
    where place=0 and attendance is null;
  select coalesce(jsonb_object_agg(s.player_id,to_jsonb(s)-'player_id'),'{}'::jsonb)
    into hist from (
      select m.player_id,count(*) as n,avg(m.goals) as goals,avg(m.assists) as assists,
             avg(m.saves) as saves,avg(coalesce(t.approved_wins,m.wins)) as wins
        from public.league_eligible_reports m
        join public.games past on past.id=m.game_id
        join public.league_attendance a on a.game_id=m.game_id and a.player_id=m.player_id
        join public.league_attendance here on here.game_id=p_game and here.player_id=m.player_id and here.status='present'
        left join public.league_team_results t on t.game_id=m.game_id and t.team_no=a.team_no
       where m.approved and m.game_id<>p_game
         and upper(public.league_report_window(past))-interval '24 hours'<=lower(period)
       group by m.player_id
    ) s;
  return jsonb_build_object(
    'rows',people,'history',hist,'unmarked',missing,
    'team_count',case when g.max_players=24 then 4 else 3 end,
    'rounds',coalesce(sheet.rounds,'[]'::jsonb),'finalized',coalesce(sheet.finalized,false),
    'duration_minutes',extract(epoch from (upper(period)-interval '24 hours'-lower(period)))/60,
    'elapsed_minutes',greatest(0,extract(epoch from stamp-lower(period))/60),
    -- Keep the history fingerprint stable across JavaScript's numeric round-trip.
    'token',jsonb_build_array(people->0->>'snapshot',coalesce(sheet.revision,0),missing,lower(period),upper(period),md5(hist::text))
  );
end $$;

-- Recheck after acquiring the same lock as score, assignment and report edits.
-- The manager can explicitly accept a warning. Do not silently edit the report.
create function public.admin_checked_report(p_game uuid,p_player uuid,p_stats jsonb,p_revision integer,p_token jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  perform 1 from public.games where id=p_game for update;
  if p_token is distinct from (public.admin_report_context(p_game)->'token') then
    raise exception 'התוצאות או הדיווחים השתנו, יש לבדוק שוב' using errcode='40001';
  end if;
  return public.league_save_report(p_player,null,true,p_game,p_stats,p_revision);
end $$;

revoke all on function public.admin_report_context(uuid),public.admin_checked_report(uuid,uuid,jsonb,integer,jsonb)
  from public,anon,authenticated;
grant execute on function public.admin_report_context(uuid),public.admin_checked_report(uuid,uuid,jsonb,integer,jsonb)
  to authenticated;
notify pgrst,'reload schema';
commit;
