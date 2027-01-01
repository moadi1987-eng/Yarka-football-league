-- A published draw can grow without moving its players or changing the opener.
-- Only the live starting roster counts. A withdrawal still invalidates the draw.
begin;
set local lock_timeout='5s';

-- Called after locking the game. Process all new starters in queue order so a
-- multi-row signup creates one version and cannot pull in a waiting substitute.
create function public.league_append_signups(g public.games) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  result jsonb:=g.teams;
  active uuid[]:=public.league_roster(g.id,g.max_players);
  assigned uuid[];
  candidate record;
  position_path text[];
begin
  if g.cancelled or g.series_paused or jsonb_typeof(result) is distinct from 'array' then
    return null;
  end if;
  if jsonb_array_length(result)<>(case when g.max_players=24 then 4 else 3 end)
     or exists(select from jsonb_array_elements(result) team
               where jsonb_typeof(team->'players') is distinct from 'array') then
    return null;
  end if;

  select array_agg((pl->>'id')::uuid) into assigned
    from jsonb_array_elements(result) team, jsonb_array_elements(team->'players') pl;
  if assigned is null or cardinality(assigned)>=cardinality(active)
     or not (assigned <@ active) then
    return null;
  end if;

  for candidate in
    select p.id,p.full_name from public.game_signups s
    join public.players p on p.club_id=s.club_id and p.id=s.player_id and p.status='approved'
    where s.club_id=g.club_id and s.game_id=g.id and s.player_id=any(active)
      and not (s.player_id=any(assigned))
    order by s.queue_no
  loop
    -- On a tie take the first smallest team in the published order.
    select array[(slot-1)::text,'players'] into position_path
      from jsonb_array_elements(result) with ordinality as sides(team,slot)
      where jsonb_array_length(team->'players')<6
      order by jsonb_array_length(team->'players'),slot limit 1;
    if not found then return null; end if;
    result:=jsonb_set(result,position_path,(result#>position_path)||
      jsonb_build_array(jsonb_build_object('id',candidate.id,'name',candidate.full_name)),false);
  end loop;
  if public.league_lineup_ok(result,g.id,g.max_players) is true then return result; end if;
  return null;
exception when invalid_text_representation then
  -- Retire a malformed legacy draw without blocking signup.
  return null;
end $$;
revoke all on function public.league_append_signups(public.games) from public,anon,authenticated;

create or replace function public.league_refresh_teams() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  fixture public.games%rowtype;
  gid uuid;
  replacement jsonb;
begin
  if tg_table_name='players' then
    if new.status is distinct from old.status then
      update public.games g set teams=null where g.teams is not null and g.id in
        (select game_id from public.game_signups where player_id=new.id)
        and not public.league_lineup_ok(g.teams,g.id,g.max_players);
    end if;
    return new;
  end if;
  if tg_op='INSERT' then
    gid:=new.game_id;
    delete from public.league_declines where game_id=gid and player_id=new.player_id;
  else
    gid:=old.game_id;
  end if;

  -- Signup RPCs already lock the game. Direct manager inserts can overlap
  -- with each other or an edit. Read the roster only after acquiring the lock.
  select * into fixture from public.games where id=gid for no key update;
  if not found or fixture.teams is null then return null; end if;
  if public.league_lineup_ok(fixture.teams,gid,fixture.max_players) is true then
    return null;
  end if;
  if tg_op='INSERT' then
    replacement:=public.league_append_signups(fixture);
  end if;
  -- A single write preserves the existing history and played-team triggers.
  update public.games set teams=replacement where id=gid and club_id=fixture.club_id;
  return null;
end $$;
revoke all on function public.league_refresh_teams() from public,anon,authenticated;
commit;
