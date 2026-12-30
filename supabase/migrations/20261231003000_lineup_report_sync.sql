-- An explicit actual team may differ from the draw, particularly for substitutes.
-- Preserve legacy exceptions unless there is evidence of a stale automatic assignment.
begin;
set local lock_timeout='5s';

alter table public.league_attendance add column team_manual boolean not null default false;
update public.league_attendance a set team_manual=true
from public.games g left join public.league_lineup_history h on h.game_id=g.id
where a.game_id=g.id and a.status='present' and a.team_no is not null
  and a.team_no is distinct from public.league_lineup_team(coalesce(g.teams,h.teams),a.player_id);

create or replace function public.league_capture_played_team()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.status<>'present' then
    new.team_no:=null;
    new.team_manual:=false;
  elsif tg_op='INSERT' or old.status<>'present' then
    select public.league_lineup_team(g.teams,new.player_id) into new.team_no
      from public.games g where g.id=new.game_id;
    new.team_manual:=false;
  end if;
  return new;
end $$;

-- The existing trigger only fires for a changed, non-null draw. Clearing a
-- draw for editing or queue changes therefore preserves actual attendance.
-- league_recheck_played_team invalidates approvals only for changed team numbers.
create or replace function public.league_fill_played_teams()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.league_attendance a
     set team_no=public.league_lineup_team(new.teams,a.player_id)
   where a.game_id=new.id and a.status='present' and not a.team_manual
     and a.team_no is distinct from public.league_lineup_team(new.teams,a.player_id);
  return null;
end $$;

-- Returning to the published team explicitly resumes following future edits.
create or replace function public.admin_set_played_team(p_game uuid,p_player uuid,p_team integer,p_snapshot text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  target public.league_win_rows%rowtype;
  published smallint;
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  select public.league_lineup_team(g.teams,p_player) into published from public.games g where g.id=p_game for update;
  select * into target from public.league_win_rows where game_id=p_game and player_id=p_player;
  if not found or p_team is null or p_team not between 1 and target.team_count then
    raise exception 'יש לבחור שחקן שהגיע וקבוצה במשחק הזה' using errcode='22023';
  end if;
  if target.snapshot is distinct from p_snapshot then
    raise exception 'הנוכחות או הדיווחים השתנו. יש לרענן את הרשימה' using errcode='40001';
  end if;
  if target.team_no is distinct from p_team then
    update public.league_attendance set team_no=p_team,team_manual=(published is distinct from p_team)
      where game_id=p_game and player_id=p_player;
  end if;
  return true;
end $$;

revoke all on function public.league_capture_played_team(),public.league_fill_played_teams(),
  public.admin_set_played_team(uuid,uuid,integer,text) from public,anon,authenticated;
grant execute on function public.admin_set_played_team(uuid,uuid,integer,text) to authenticated;
notify pgrst,'reload schema';
commit;
