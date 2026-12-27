-- Logical copies of league data for accidental changes. Isolated from the
-- public API, push secrets and authentication. Restore into temporary tables
-- first so an operator can compare the affected rows without replaying events.
begin;
set local lock_timeout='5s';

create schema league_safety;
revoke all on schema league_safety from public,anon,authenticated,service_role;
create table league_safety.snapshots (
  id bigint generated always as identity primary key,
  saved_at timestamptz not null default statement_timestamp(),
  payload jsonb not null check (jsonb_typeof(payload)='object')
);
alter table league_safety.snapshots enable row level security;
revoke all on all tables in schema league_safety from public,anon,authenticated,service_role;
revoke all on all sequences in schema league_safety from public,anon,authenticated,service_role;

-- A single statement gives all tables the same point in time. The allowlist
-- deliberately excludes auth, admin privileges and push endpoints/tokens.
create function league_safety.capture() returns bigint
language plpgsql security invoker set search_path='' as $$
declare
  saved bigint;
begin
  insert into league_safety.snapshots(payload)
  select jsonb_build_object(
    'app_settings',coalesce((select jsonb_agg(t) from public.app_settings t),'[]'::jsonb),
    'league_series',coalesce((select jsonb_agg(t) from public.league_series t),'[]'::jsonb),
    'games',coalesce((select jsonb_agg(t) from public.games t),'[]'::jsonb),
    'members',coalesce((select jsonb_agg(t) from public.members t),'[]'::jsonb),
    'registrations',coalesce((select jsonb_agg(t) from public.registrations t),'[]'::jsonb),
    'players',coalesce((select jsonb_agg(t) from public.players t),'[]'::jsonb),
    'league_player_private',coalesce((select jsonb_agg(t) from public.league_player_private t),'[]'::jsonb),
    'player_ratings',coalesce((select jsonb_agg(t) from public.player_ratings t),'[]'::jsonb),
    'admin_player_ratings',coalesce((select jsonb_agg(t) from public.admin_player_ratings t),'[]'::jsonb),
    'league_teammate_choices',coalesce((select jsonb_agg(t) from public.league_teammate_choices t),'[]'::jsonb),
    'game_signups',coalesce((select jsonb_agg(t) from public.game_signups t),'[]'::jsonb),
    'league_declines',coalesce((select jsonb_agg(t) from public.league_declines t),'[]'::jsonb),
    'league_withdrawals',coalesce((select jsonb_agg(t) from public.league_withdrawals t),'[]'::jsonb),
    'league_promotions',coalesce((select jsonb_agg(t) from public.league_promotions t),'[]'::jsonb),
    'league_attendance',coalesce((select jsonb_agg(t) from public.league_attendance t),'[]'::jsonb),
    'league_match_reports',coalesce((select jsonb_agg(t) from public.league_match_reports t),'[]'::jsonb),
    'league_lineup_history',coalesce((select jsonb_agg(t) from public.league_lineup_history t),'[]'::jsonb),
    'league_lineup_versions',coalesce((select jsonb_agg(t) from public.league_lineup_versions t),'[]'::jsonb)
  ) returning id into saved;
  -- Cleanup happens only in the same transaction as a successful new copy.
  delete from league_safety.snapshots where saved_at<statement_timestamp()-interval '30 days';
  return saved;
end $$;

create function league_safety.stage(p_id bigint)
returns table(source_name text,restored_rows bigint)
language plpgsql security invoker set search_path='' as $$
declare
  archive jsonb;
  entry record;
begin
  select payload into strict archive from league_safety.snapshots where id=p_id;
  for entry in select * from jsonb_each(archive) loop
    source_name:=entry.key;
    execute format('create temporary table %I on commit drop as
      select * from jsonb_populate_recordset(null::public.%I,$1)',
      'restore_'||entry.key,entry.key) using entry.value;
    get diagnostics restored_rows = row_count;
    if restored_rows<>jsonb_array_length(entry.value) then
      raise exception 'Incomplete restore: %',entry.key;
    end if;
    return next;
  end loop;
end $$;
revoke all on all functions in schema league_safety from public,anon,authenticated,service_role;

create function public.admin_snapshot_status() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  return (select jsonb_build_object('latest',max(saved_at),
    'fresh',max(saved_at)>statement_timestamp()-interval '26 hours') from league_safety.snapshots);
end $$;
revoke all on function public.admin_snapshot_status() from public,anon,authenticated;
grant execute on function public.admin_snapshot_status() to authenticated;

select league_safety.capture();
select cron.schedule('yarka-private-snapshot','20 1 * * *','select league_safety.capture()');
notify pgrst,'reload schema';
commit;
