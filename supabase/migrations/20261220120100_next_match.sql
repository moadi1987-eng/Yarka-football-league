-- Public scoreboard. Return only the current fixture and an approved signup count.
begin;
set local lock_timeout='5s';

create function public.league_next_match()
returns table(id uuid, game_date date, start_time text, end_time text, field text,
              max_players integer, status text, opens_at timestamptz, signup_count integer, server_now timestamptz)
language sql stable security definer set search_path='' as $$
  select g.id,g.game_date,g.start_time,g.end_time,g.field,least(coalesce(g.max_players,18),18),
         g.status,g.opens_at,
         (select count(*)::integer from public.game_signups s
          join public.players p on p.id=s.player_id and p.status='approved'
          where s.game_id=g.id),
         statement_timestamp()
  from public.games g
  where not g.cancelled and not g.series_paused
    and g.game_date+g.start_time::time > (statement_timestamp() at time zone 'Asia/Jerusalem')
  order by g.game_date,g.start_time,g.id
  limit 1
$$;
revoke all on function public.league_next_match() from public;
grant execute on function public.league_next_match() to anon,authenticated;
notify pgrst, 'reload schema';
commit;
