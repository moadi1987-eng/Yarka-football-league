-- Keep the published draw intact. Each present player has at most one actual
-- team in this match, including substitutes assigned by the manager.
begin;
set local lock_timeout='5s';

alter table public.league_attendance add column team_no smallint
  check (team_no between 1 and 4 and status='present' or team_no is null);

create function public.league_lineup_team(p_teams jsonb,p_player uuid)
returns smallint language sql immutable strict set search_path='' as $$
  select n::smallint
  from jsonb_array_elements(case when jsonb_typeof(p_teams)='array' then p_teams else '[]'::jsonb end)
       with ordinality as t(team,n)
  where n<=4 and team->'players' @> jsonb_build_array(jsonb_build_object('id',p_player))
  order by n limit 1
$$;

update public.league_attendance a set team_no=public.league_lineup_team(g.teams,a.player_id)
from public.games g where g.id=a.game_id and a.status='present' and g.teams is not null;

create function public.league_capture_played_team()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.status<>'present' then
    new.team_no:=null;
  elsif tg_op='INSERT' or old.status<>'present' then
    select public.league_lineup_team(g.teams,new.player_id) into new.team_no
    from public.games g where g.id=new.game_id;
  end if;
  return new;
end $$;
create trigger league_capture_played_team before insert or update of status on public.league_attendance
  for each row execute function public.league_capture_played_team();

-- Moving a player or filling a previously missing team changes the context
-- for an existing report. Attendance status corrections have their own trigger.
create function public.league_recheck_played_team()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.league_match_reports
    set approved=false,revision=revision+1,updated_at=statement_timestamp()
    where game_id=new.game_id and player_id=new.player_id;
  return null;
end $$;
create trigger league_recheck_played_team after update of team_no on public.league_attendance
  for each row when (old.team_no is distinct from new.team_no)
  execute function public.league_recheck_played_team();

-- A lineup can also be published after the first attendance marks.
-- Only fill missing slots. Later draws never overwrite a recorded team.
create function public.league_fill_played_teams()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.league_attendance a set team_no=public.league_lineup_team(new.teams,a.player_id)
    where a.game_id=new.id and a.status='present' and a.team_no is null;
  return null;
end $$;
create trigger league_fill_played_teams after update of teams on public.games
  for each row when (new.teams is not null and new.teams is distinct from old.teams)
  execute function public.league_fill_played_teams();

revoke all on function public.league_lineup_team(jsonb,uuid),public.league_capture_played_team(),
  public.league_recheck_played_team(),public.league_fill_played_teams() from public,anon,authenticated;

-- Never overwrite a player's own submission. The review covers all actual
-- reports. Only approved reports can affect teammates' totals and ratings.
create view public.league_team_results with (security_invoker=true) as
  select r.game_id,a.team_no,min(r.wins) as team_wins,
    min(r.wins) filter(where r.approved) as approved_wins,
    min(r.wins)<>max(r.wins) as conflict
  from public.league_eligible_reports r
  join public.league_attendance a using(game_id,player_id)
  where a.team_no is not null
  group by r.game_id,a.team_no;

create view public.league_win_rows with (security_invoker=true) as
  select a.game_id,g.game_date,g.start_time::text,
    case when g.max_players=24 then 4 else 3 end as team_count,a.team_no,
    a.player_id,p.full_name::text,m.goals,m.assists,m.saves,m.wins,m.revision,m.approved,
    coalesce(t.conflict,false) as conflict,t.team_wins,t.approved_wins,
    md5((jsonb_agg(jsonb_build_array(a.player_id,a.team_no,m.revision,m.wins,m.approved,g.max_players))
      over (partition by a.game_id order by a.player_id rows between unbounded preceding and unbounded following))::text) as snapshot
  from public.league_attendance a
  join public.players p on p.id=a.player_id and p.status='approved'
  join public.games g on g.id=a.game_id and not g.cancelled and not g.series_paused
  left join public.league_match_reports m using(game_id,player_id)
  left join public.league_team_results t on t.game_id=a.game_id and t.team_no=a.team_no
  where a.status='present' and g.game_date+g.start_time::time <= (statement_timestamp() at time zone 'Asia/Jerusalem');
revoke all on public.league_team_results,public.league_win_rows from public,anon,authenticated;

create function public.admin_match_win_review()
returns setof public.league_win_rows language plpgsql stable security definer set search_path='' as $$
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  return query select * from public.league_win_rows
    order by game_date desc,start_time desc,game_id,team_no nulls first,full_name,player_id;
end $$;

create function public.admin_set_played_team(p_game uuid,p_player uuid,p_team integer,p_snapshot text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  target public.league_win_rows%rowtype;
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  perform 1 from public.games where id=p_game for update;
  select * into target from public.league_win_rows where game_id=p_game and player_id=p_player;
  if not found or p_team is null or p_team not between 1 and target.team_count then
    raise exception 'יש לבחור שחקן שהגיע וקבוצה במשחק הזה' using errcode='22023';
  end if;
  if target.snapshot is distinct from p_snapshot then
    raise exception 'הנוכחות או הדיווחים השתנו. יש לרענן את הרשימה' using errcode='40001';
  end if;
  if target.team_no is distinct from p_team then
    update public.league_attendance set team_no=p_team where game_id=p_game and player_id=p_player;
  end if;
  return true;
end $$;
revoke all on function public.admin_match_win_review(),public.admin_set_played_team(uuid,uuid,integer,text)
  from public,anon,authenticated;
grant execute on function public.admin_match_win_review(),public.admin_set_played_team(uuid,uuid,integer,text)
  to authenticated;

-- Only the wins term changes. Legacy approved reports without a known team
-- retain their own wins until the manager assigns a team and approves again.
create or replace function public.players_public()
returns table(id uuid,full_name text,pos text,strong_foot text,rating numeric,ratings_count integer)
language sql stable security definer set search_path='' as $$
  with votes as (
    select r.target_id,r.score,1 as weight from public.player_ratings r
      join public.players voter on voter.id=r.rater_id and voter.status='approved'
    union all
    select r.target_id,r.score,2 as weight from public.admin_player_ratings r
  ), totals as (
    select v.target_id,sum(v.score*v.weight)/sum(v.weight) as mean,count(*)::int as n
    from votes v where (select public.league_manager()) is true
    group by v.target_id
  ), performance as (
    select r.player_id,avg(least(0.10,(r.goals+r.assists)*0.02+r.saves*0.005+coalesce(t.approved_wins,r.wins)*0.01)) as bonus
    from public.league_eligible_reports r
    join public.league_attendance a using(game_id,player_id)
    left join public.league_team_results t on t.game_id=r.game_id and t.team_no=a.team_no
    where r.approved and (select public.league_manager()) is true
    group by r.player_id
  )
  select p.id,p.full_name,null::text,null::text,
         case when t.mean is not null then least(5,t.mean+coalesce(b.bonus,0)) end,coalesce(t.n,0)
  from public.players p
  left join totals t on t.target_id=p.id
  left join performance b on b.player_id=p.id
  where p.status='approved' order by p.full_name
$$;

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
    'team_no',a.team_no,'team_wins',results.approved_wins,
    'team',case when r.attendance='present' then
      coalesce(g.teams->(a.team_no-1)->>'name',(array['קבוצה א׳','קבוצה ב׳','קבוצה ג׳','קבוצה ד׳'])[a.team_no])
    else (select t->>'name'
      from jsonb_array_elements(case when jsonb_typeof(g.teams)='array' then g.teams else '[]'::jsonb end) t
      where t->'players' @> jsonb_build_array(jsonb_build_object('id',p_player)) limit 1) end,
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
  left join public.league_attendance a on a.game_id=g.id and a.player_id=p_player and r.attendance='present'
  left join public.league_team_results results on results.game_id=g.id and results.team_no=a.team_no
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
  -- A substitute may submit within the same 24 hours even before assignment.
  -- No new approval is possible until the manager has linked the player.
  if p_admin and not exists(select from public.league_attendance
      where game_id=p_game and player_id=p_player and team_no is not null) then
    raise exception 'יש לשייך את השחקן לקבוצה לפני אישור הדיווח' using errcode='P2502';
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
