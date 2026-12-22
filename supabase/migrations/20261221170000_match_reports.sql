-- Editable match reports belong to individual players and require manager approval.
begin;
set local lock_timeout='5s';

create table public.league_match_reports (
  game_id uuid not null,
  player_id uuid not null,
  goals integer not null check (goals between 0 and 99),
  assists integer not null check (assists between 0 and 99),
  saves integer not null check (saves between 0 and 99),
  wins integer not null check (wins between 0 and 99),
  approved boolean not null default false,
  revision integer not null default 1 check (revision > 0),
  updated_at timestamptz not null default statement_timestamp(),
  primary key (game_id,player_id),
  foreign key (game_id,player_id) references public.game_signups(game_id,player_id) on delete cascade
);
alter table public.league_match_reports enable row level security;
revoke all on public.league_match_reports from public,anon,authenticated;

-- The same eligibility applies to substitutes who played. The attendance roster
-- already checks the clock, player status, cancellation and paused series.
create view public.league_eligible_reports with (security_invoker=true) as
  select m.*
  from public.league_match_reports m
  join public.league_attendance a using (game_id,player_id)
  join public.games g on g.id=m.game_id
  join public.players p on p.id=m.player_id
  where a.status='present' and p.status='approved' and not g.cancelled and not g.series_paused
    and g.game_date+g.start_time::time <= (statement_timestamp() at time zone 'Asia/Jerusalem');
revoke all on public.league_eligible_reports from public,anon,authenticated;

-- A corrected attendance mark hides the report. Preserve the draft, but never
-- restore an old approval or let a stale review succeed if the mark is restored.
create function public.league_revoke_report_approval()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if old.status='present' and (tg_op='DELETE' or new.status is distinct from 'present') then
    update public.league_match_reports
    set approved=false,revision=revision+1,updated_at=statement_timestamp()
    where game_id=old.game_id and player_id=old.player_id;
  end if;
  return null;
end $$;
revoke all on function public.league_revoke_report_approval() from public,anon,authenticated;
create trigger league_report_attendance after update of status or delete on public.league_attendance
  for each row execute function public.league_revoke_report_approval();

-- Preserve the existing ordered attendance history. Only the access-checked
-- profile RPC exposes the new fields to a player or the manager.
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
    'can_report',coalesce(r.attendance='present',false),
    'report',case when m.game_id is not null then jsonb_build_object(
      'goals',m.goals,'assists',m.assists,'saves',m.saves,'wins',m.wins,
      'approved',m.approved,'revision',m.revision) end
  ) order by g.game_date desc,g.start_time::time desc,g.id),'[]'::jsonb)
  from games_for_player f
  join public.games g on g.id=f.game_id and not g.cancelled and not g.series_paused
  left join lateral public.league_attendance_roster(g.id) r on r.player_id=p_player
  left join public.league_match_reports m on m.game_id=g.id and m.player_id=p_player and r.attendance='present'
  left join public.league_withdrawals w on w.game_id=g.id and w.player_id=p_player
  left join public.league_declines d on d.game_id=g.id and d.player_id=p_player
  where r.player_id is not null or w.player_id is not null or d.player_id is not null
$$;
revoke all on function public.league_player_history(uuid) from public,anon,authenticated;

create function public.league_save_report(p_player uuid,p_access text,p_admin boolean,p_game uuid,
  p_stats jsonb,p_revision integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  fields constant text[]:=array['goals','assists','saves','wins'];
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
  perform 1 from public.games where id=p_game for update;
  if not exists(select from public.league_attendance_roster(p_game)
                where player_id=p_player and attendance='present') then
    raise exception 'אפשר לדווח רק אחרי תחילת המשחק וסימון נוכחות' using errcode='22023';
  end if;
  select * into prior from public.league_match_reports
    where game_id=p_game and player_id=p_player for update;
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
