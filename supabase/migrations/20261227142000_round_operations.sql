-- Keep every existing application table and include the score sheet in the
-- same snapshot. Older snapshots remain readable with their original columns.
begin;
set local lock_timeout='5s';
create or replace function league_safety.capture() returns bigint
language plpgsql security invoker set search_path='' as $$
declare
  saved bigint;
begin
  insert into league_safety.snapshots(payload)
  select jsonb_build_object(
    'app_settings',coalesce((select jsonb_agg(t) from public.app_settings t),'[]'::jsonb),
    'league_series',coalesce((select jsonb_agg(t) from public.league_series t),'[]'::jsonb),
    'league_rounds',coalesce((select jsonb_agg(t) from public.league_rounds t),'[]'::jsonb),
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

-- Keep the previous aggregations private and extend their JSON contracts.
alter function public.admin_match_digest(uuid) rename to league_digest_base;
alter function public.admin_match_tasks(uuid) rename to league_tasks_base;
revoke all on function public.league_digest_base(uuid),public.league_tasks_base(uuid) from public,anon,authenticated;

create function public.admin_match_digest(p_game uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  digest jsonb;
  scores jsonb;
begin
  digest:=public.league_digest_base(p_game);
  select jsonb_agg(jsonb_build_object('goals',goals,'played',played) order by team_no)
    into scores from public.league_official_scores where game_id=p_game;
  return digest || jsonb_build_object('official',scores,
    'draft',exists(select 1 from public.league_rounds where game_id=p_game and not finalized and jsonb_array_length(rounds)>0));
end $$;

create function public.admin_match_tasks(p_game uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  feed jsonb;
  matches jsonb;
begin
  feed:=public.league_tasks_base(p_game);
  select coalesce(jsonb_agg(m || jsonb_build_object('results_pending',
    coalesce(not r.finalized and jsonb_array_length(r.rounds)>0,false)) order by pos),'[]'::jsonb)
    into matches from jsonb_array_elements(feed->'matches') with ordinality as items(m,pos)
    left join public.league_rounds r on r.game_id=(m->>'id')::uuid;
  return jsonb_set(feed,'{matches}',matches);
end $$;
revoke all on function public.admin_match_digest(uuid),public.admin_match_tasks(uuid) from public,anon,authenticated;
grant execute on function public.admin_match_digest(uuid),public.admin_match_tasks(uuid) to authenticated;
select league_safety.capture();
notify pgrst,'reload schema';
commit;
