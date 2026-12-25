-- The game filter is a read-only view of the same preference picker.
-- Prefer the player's next fixture, falling back to the league's next match.
begin;
set local lock_timeout='5s';

create function public.league_teammate_match(p_player uuid,p_access text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform public.league_check_player(p_player,p_access,false);
  return (
    with next_game as (
      select g.id,g.game_date,g.start_time,public.league_match_capacity(g.max_players) as capacity,
             mine.player_id is not null as registered
      from public.games g
      left join public.game_signups mine on mine.game_id=g.id and mine.player_id=p_player
      where not g.cancelled and not g.series_paused
        and g.game_date+g.start_time::time > (statement_timestamp() at time zone 'Asia/Jerusalem')
      order by registered desc,g.game_date,g.start_time::time,g.id
      limit 1
    ), roster as (
      -- Count the viewer's place in the queue before hiding their own row.
      select p.id,p.full_name,s.queue_no,
             row_number() over(order by s.queue_no)>g.capacity as bench
      from next_game g
      join public.game_signups s on s.game_id=g.id
      join public.players p on p.id=s.player_id and p.status='approved'
    )
    select jsonb_build_object('game_id',g.id,'game_date',g.game_date,'start_time',g.start_time,
      'registered',g.registered,'players',coalesce((
        select jsonb_agg(jsonb_build_object('id',r.id,'full_name',r.full_name,'bench',r.bench)
                         order by r.queue_no)
        from roster r where r.id<>p_player
      ),'[]'::jsonb))
    from next_game g
  );
end $$;
revoke all on function public.league_teammate_match(uuid,text) from public,anon,authenticated;
grant execute on function public.league_teammate_match(uuid,text) to anon,authenticated;

notify pgrst,'reload schema';
commit;
