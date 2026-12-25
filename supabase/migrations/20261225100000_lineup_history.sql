-- Keep one undo point per game. No signups, private rating data or bench order
-- are copied to the snapshot. Existing games are captured on their next change.
begin;
set local lock_timeout='5s';

create table public.league_lineup_history (
  game_id uuid primary key references public.games(id) on delete cascade,
  teams jsonb not null
);
alter table public.league_lineup_history enable row level security;
revoke all on public.league_lineup_history from public,anon,authenticated;

-- Legacy clients publish directly to games. Check only lineup writes, leaving
-- schedule updates and the automatic signup invalidation trigger independent.
create function public.league_require_lineup_manager()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='INSERT' and new.teams is null then return new; end if;
  if current_user='anon' or (current_user='authenticated' and public.league_manager() is not true) then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  return new;
end $$;
revoke all on function public.league_require_lineup_manager() from public,anon,authenticated;
create trigger league_require_lineup_manager before insert or update of teams on public.games
  for each row execute function public.league_require_lineup_manager();

-- Only retain the same fields as a published draw, even for older lineups.
create function public.league_public_lineup(p_teams jsonb)
returns jsonb language sql immutable strict set search_path='' as $$
  select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'name',team->>'name',
    'opens_match',case when team->'opens_match'='true'::jsonb then true end,
    'players',(select jsonb_agg(jsonb_build_object('id',player->>'id','name',player->>'name') order by slot)
      from jsonb_array_elements(team->'players') with ordinality as members(player,slot))
  )) order by side)
  from jsonb_array_elements(p_teams) with ordinality as draw(team,side)
$$;

create function public.league_remember_lineup()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  -- A malformed legacy value must not block clearing a game or a withdrawal.
  -- Do not check today's roster here: a withdrawal just changed that roster.
  if jsonb_typeof(old.teams)<>'array' then return null; end if;
  if jsonb_array_length(old.teams) not in (3,4) or exists (
    select from jsonb_array_elements(old.teams) team
      where jsonb_typeof(team->'players') is distinct from 'array' or team->'players'='[]'::jsonb
  ) then return null; end if;
  insert into public.league_lineup_history(game_id,teams)
    values(new.id,public.league_public_lineup(old.teams))
    on conflict (game_id) do update set teams=excluded.teams;
  return null;
end $$;
revoke all on function public.league_public_lineup(jsonb),public.league_remember_lineup()
  from public,anon,authenticated;

-- Include automatic invalidation on a roster change and clears from older
-- versions of the app. Publishing into an empty game keeps the undo point.
create trigger league_remember_lineup after update of teams on public.games
  for each row when (old.teams is not null and old.teams is distinct from new.teams)
  execute function public.league_remember_lineup();

create function public.admin_previous_lineup(p_game uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  previous jsonb;
  capacity integer;
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  select h.teams,g.max_players into previous,capacity
    from public.games g left join public.league_lineup_history h
      on h.game_id=g.id and h.teams is distinct from g.teams
    where g.id=p_game and not g.cancelled and not g.series_paused;
  if not found then
    raise exception 'המשחק אינו זמין' using errcode='22023';
  end if;
  return jsonb_build_object('teams',previous,'can_restore',
    previous is not null and public.league_lineup_ok(previous,p_game,capacity) is true);
end $$;

create function public.admin_change_lineup(p_game uuid,p_action text,p_expected jsonb,p_teams jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  g public.games%rowtype;
  previous jsonb;
  original jsonb;
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  -- Every write to the undo point comes from a change to this same game row.
  select * into g from public.games where id=p_game for update;
  if not found or g.cancelled or g.series_paused then
    raise exception 'המשחק אינו זמין' using errcode='22023';
  end if;
  if g.teams is distinct from p_expected then
    raise exception 'החלוקה השתנתה. יש לרענן את המשחק לפני השמירה' using errcode='40001';
  end if;

  if p_action='clear' then
    if g.teams is null or p_teams is not null then
      raise exception 'אין חלוקה זמינה לביטול' using errcode='22023';
    end if;
  elsif p_action='restore' then
    select teams into previous from public.league_lineup_history where game_id=p_game;
    if not found or previous=g.teams then
      raise exception 'אין חלוקה קודמת לשחזור' using errcode='22023';
    end if;
    if previous is distinct from p_teams then
      raise exception 'החלוקה לשחזור השתנתה. יש לרענן את המשחק' using errcode='40001';
    end if;
  elsif p_action='edit' then
    if g.teams is null or p_teams is null then
      raise exception 'אין חלוקה זמינה לעריכה' using errcode='22023';
    end if;
  else
    raise exception 'פעולה לא תקינה' using errcode='22023';
  end if;

  -- Recheck the current approved queue, not just the manager's preview.
  if public.league_lineup_ok(p_teams,p_game,g.max_players) is not true then
    raise exception 'הסגל או מספר הקבוצות השתנה. יש לחלק מחדש' using errcode='22023';
  end if;

  if p_action='edit' then
    original:=public.league_public_lineup(g.teams);
    -- Swaps may change player order, never team labels, side sizes, opening
    -- flags, player names or any other attributes of a published lineup.
    if exists (
      select from jsonb_array_elements(original) with ordinality as a(before_team,side)
      full join jsonb_array_elements(p_teams) with ordinality as b(after_team,side) using(side)
      where before_team-'players' is distinct from after_team-'players'
         or jsonb_array_length(before_team->'players') is distinct from jsonb_array_length(after_team->'players')
    ) or exists (
      select player from jsonb_array_elements(p_teams) t, lateral jsonb_array_elements(t->'players') player
      except all
      select player from jsonb_array_elements(original) t, lateral jsonb_array_elements(t->'players') player
    ) then
      raise exception 'בעריכת חלוקה אפשר רק להחליף שחקנים בין הקבוצות' using errcode='22023';
    end if;
  end if;

  update public.games set teams=p_teams where id=p_game;
  return true;
end $$;

revoke all on function public.admin_previous_lineup(uuid),public.admin_change_lineup(uuid,text,jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function public.admin_previous_lineup(uuid),public.admin_change_lineup(uuid,text,jsonb,jsonb)
  to authenticated;
notify pgrst,'reload schema';
commit;
