-- Keep the existing single-step recovery API. Its private source table already
-- receives a sanitized draw on edits, removals and automatic invalidations.
begin;
set local lock_timeout='5s';

create table public.league_lineup_versions (
  game_id uuid not null references public.games(id) on delete cascade,
  version_id integer not null check (version_id>0),
  saved_at timestamptz,
  teams jsonb not null,
  primary key (game_id,version_id)
);
alter table public.league_lineup_versions enable row level security;
revoke all on public.league_lineup_versions from public,anon,authenticated;

create function public.league_keep_lineup_version()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  next_version integer;
begin
  -- The upsert of the one-row undo point serializes changes within a game.
  select coalesce(max(version_id),0)+1 into next_version
    from public.league_lineup_versions where game_id=new.game_id;
  insert into public.league_lineup_versions(game_id,version_id,saved_at,teams)
    values (new.game_id,next_version,clock_timestamp(),new.teams);
  delete from public.league_lineup_versions
    where game_id=new.game_id and version_id<=next_version-10;
  return null;
end $$;
revoke all on function public.league_keep_lineup_version() from public,anon,authenticated;

-- Serialize rollout with edits, leaving existing timestamps unknown rather than
-- labelling an old draw with the time of this migration.
lock table public.league_lineup_history in share row exclusive mode;
insert into public.league_lineup_versions(game_id,version_id,teams)
  select game_id,1,teams from public.league_lineup_history;
create trigger league_keep_lineup_version after insert or update of teams
  on public.league_lineup_history for each row execute function public.league_keep_lineup_version();

create function public.admin_lineup_versions(p_game uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  g public.games%rowtype;
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  select * into g from public.games where id=p_game;
  if not found or g.cancelled or g.series_paused then
    raise exception 'המשחק אינו זמין' using errcode='22023';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'version_id',v.version_id,'head_id',v.head_id,'saved_at',v.saved_at,'teams',v.teams,
      'can_restore',public.league_lineup_ok(v.teams,p_game,g.max_players) is true
    ) order by v.version_id desc)
    from (
      select version_id,saved_at,teams,max(version_id) over () as head_id
      from public.league_lineup_versions where game_id=p_game
    ) v where v.teams is distinct from g.teams
  ),'[]'::jsonb);
end $$;

create function public.admin_restore_lineup_version(p_game uuid,p_expected jsonb,p_teams jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  g public.games%rowtype;
  snapshot jsonb;
  head integer;
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  select * into g from public.games where id=p_game for update;
  if not found or g.cancelled or g.series_paused then
    raise exception 'המשחק אינו זמין' using errcode='22023';
  end if;
  -- Compare both the current publication and the archive head. Another device
  -- may have published and cleared again since an empty game was previewed.
  select max(version_id) into head from public.league_lineup_versions where game_id=p_game;
  select teams into snapshot from public.league_lineup_versions
    where game_id=p_game and to_jsonb(version_id)=p_teams->'version_id';
  if not found or g.teams is distinct from p_expected
    or to_jsonb(head) is distinct from p_teams->'head_id'
    or snapshot is distinct from p_teams->'teams' then
    raise exception 'החלוקה השתנתה. יש לרענן את המשחק לפני השחזור' using errcode='40001';
  end if;
  if snapshot=g.teams then
    raise exception 'החלוקה כבר מפורסמת' using errcode='22023';
  end if;
  if public.league_lineup_ok(snapshot,p_game,g.max_players) is not true then
    raise exception 'הסגל או מספר הקבוצות השתנו. אי אפשר לשחזר את הגרסה הזו' using errcode='22023';
  end if;
  -- The same update trigger that records an edit archives the displaced draw.
  update public.games set teams=snapshot where id=p_game;
  return true;
end $$;

revoke all on function public.admin_lineup_versions(uuid),public.admin_restore_lineup_version(uuid,jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function public.admin_lineup_versions(uuid),public.admin_restore_lineup_version(uuid,jsonb,jsonb)
  to authenticated;
notify pgrst,'reload schema';
commit;
