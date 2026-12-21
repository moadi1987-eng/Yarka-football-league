-- Private preview for a manager choosing to share the league's peer averages.
-- The weighted scores used in the team draw belong to a separate query.
begin;
set local lock_timeout='5s';

create function public.admin_peer_rating_table()
returns table(full_name text, peer_average numeric, peer_count integer)
language plpgsql stable security definer set search_path='' as $$
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;

  return query
    with peer_votes as (
      select r.target_id, round(avg(r.score),2) as mean, count(*)::integer as votes
      from public.player_ratings r
      join public.players voter on voter.id=r.rater_id and voter.status='approved'
      where r.rater_id<>r.target_id
      group by r.target_id
    )
    select p.full_name::text, v.mean, coalesce(v.votes,0)
    from public.players p left join peer_votes v on v.target_id=p.id
    where p.status='approved'
    order by v.mean desc nulls last, p.full_name, p.id;
end;
$$;

revoke all on function public.admin_peer_rating_table() from public,anon;
grant execute on function public.admin_peer_rating_table() to authenticated;
notify pgrst,'reload schema';
commit;
