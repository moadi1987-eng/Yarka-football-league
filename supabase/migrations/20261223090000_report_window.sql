-- The reporting period follows the scheduled finish in Israel. The upper
-- bound is exclusive and always 24 elapsed hours, including DST weekends.
begin;
set local lock_timeout='5s';

create function public.league_report_window(g public.games)
returns tstzrange language sql stable strict set search_path='' as $$
  with times as (
    -- Legacy fixtures with no end time close at the end of the match date.
    select coalesce(nullif(btrim(g.end_time),'')::time,time '24:00') as finish
  ), bounds as (
    select (g.game_date + (case when finish < g.start_time::time then 1 else 0 end) + finish)
             at time zone 'Asia/Jerusalem' as opens_at
      from times
  )
  select tstzrange(opens_at,opens_at+interval '24 hours','[)') from bounds
$$;
revoke all on function public.league_report_window(public.games) from public,anon,authenticated;

-- Keep match history and career contributions independent of edit permission.
-- can_report describes player access. The manager can still review old reports.
create or replace function public.league_player_history(p_player uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  with games_for_player as (
    select game_id from public.game_signups where player_id=p_player
    union select game_id from public.league_withdrawals where player_id=p_player
    union select game_id from public.league_declines where player_id=p_player
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'game_id',g.id,'game_date',g.game_date,'start_time',g.start_time,
    'end_time',g.end_time,'field',g.field,
    'team',(select t->>'name'
      from jsonb_array_elements(case when jsonb_typeof(g.teams)='array' then g.teams else '[]'::jsonb end) t
      where t->'players' @> jsonb_build_array(jsonb_build_object('id',p_player)) limit 1),
    'place',coalesce(r.place,w.place,0),
    'state',case
      when r.attendance is not null then r.attendance
      when r.place>0 then 'waiting'
      when r.place=0 then 'registered'
      when w.player_id is not null then 'cancelled'
      else 'declined' end,
    'started',g.game_date+g.start_time::time <= (statement_timestamp() at time zone 'Asia/Jerusalem'),
    'can_report',coalesce(r.attendance='present',false) and bounds.period @> statement_timestamp(),
    'report_opens_at',lower(bounds.period),'report_closes_at',upper(bounds.period),
    'report_server_now',statement_timestamp(),
    'report',case when m.game_id is not null then jsonb_build_object(
      'goals',m.goals,'assists',m.assists,'saves',m.saves,'wins',m.wins,
      'approved',m.approved,'revision',m.revision) end
  ) order by g.game_date desc,g.start_time::time desc,g.id),'[]'::jsonb)
  from games_for_player f
  join public.games g on g.id=f.game_id and not g.cancelled and not g.series_paused
  cross join lateral public.league_report_window(g) bounds(period)
  left join lateral public.league_attendance_roster(g.id) r on r.player_id=p_player
  left join public.league_match_reports m on m.game_id=g.id and m.player_id=p_player and r.attendance='present'
  left join public.league_withdrawals w on w.game_id=g.id and w.player_id=p_player
  left join public.league_declines d on d.game_id=g.id and d.player_id=p_player
  where r.player_id is not null or w.player_id is not null or d.player_id is not null
$$;
revoke all on function public.league_player_history(uuid) from public,anon,authenticated;

create or replace function public.league_save_report(p_player uuid,p_access text,p_admin boolean,p_game uuid,
  p_stats jsonb,p_revision integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  fields constant text[]:=array['goals','assists','saves','wins'];
  period tstzrange;
  prior public.league_match_reports%rowtype;
  proposed public.league_match_reports%rowtype;
begin
  perform public.league_check_player(p_player,p_access,p_admin);
  if p_revision is null or p_revision<0 or jsonb_typeof(p_stats) is distinct from 'object' then
    raise exception 'דיווח לא תקין' using errcode='22023';
  end if;
  if not (p_stats ?& fields) or (p_stats-fields)<>'{}'::jsonb or exists(
    select from jsonb_each(p_stats) where jsonb_typeof(value)<>'number' or value::text !~ '^[0-9]{1,2}$'
  ) then
    raise exception 'יש למלא ארבעה מספרים שלמים בין 0 ל־99' using errcode='22023';
  end if;
  proposed:=jsonb_populate_record(null::public.league_match_reports,p_stats);

  -- Serialize with admin_set_attendance and other reports for this game.
  select public.league_report_window(g) into period from public.games g where g.id=p_game for update;
  if not exists(select from public.league_attendance_roster(p_game)
                where player_id=p_player and attendance='present') then
    raise exception 'אפשר לדווח רק אחרי תחילת המשחק וסימון נוכחות' using errcode='22023';
  end if;
  select * into prior from public.league_match_reports
    where game_id=p_game and player_id=p_player for update;
  -- Read the server clock after taking the locks, including for revisions.
  if p_admin is not true then
    if period is null or clock_timestamp()<lower(period) then
      raise exception 'אפשר לדווח רק מסיום המשחק' using errcode='P2401';
    end if;
    if clock_timestamp()>=upper(period) then
      raise exception 'חלפו 24 שעות מסיום המשחק. הדיווח נסגר' using errcode='P2402';
    end if;
  end if;
  if coalesce(prior.revision,0)<>p_revision then
    raise exception 'הדיווח השתנה. יש לרענן את הפרופיל לפני השמירה' using errcode='40001';
  end if;
  if p_revision=0 then
    insert into public.league_match_reports(game_id,player_id,goals,assists,saves,wins,approved)
      values(p_game,p_player,proposed.goals,proposed.assists,proposed.saves,proposed.wins,p_admin);
  elsif (p_admin and not prior.approved) or
        (prior.goals,prior.assists,prior.saves,prior.wins)<>
        (proposed.goals,proposed.assists,proposed.saves,proposed.wins) then
    update public.league_match_reports
      set goals=proposed.goals,assists=proposed.assists,saves=proposed.saves,wins=proposed.wins,
          approved=p_admin,revision=revision+1,updated_at=statement_timestamp()
      where game_id=p_game and player_id=p_player;
  end if;
  return public.league_profile(p_player,p_access,p_admin);
end $$;
revoke all on function public.league_save_report(uuid,text,boolean,uuid,jsonb,integer) from public;
grant execute on function public.league_save_report(uuid,text,boolean,uuid,jsonb,integer) to anon,authenticated;

notify pgrst,'reload schema';
commit;
