-- Peer rating progress across the league. Only the manager may see who rated whom.
begin;
set local lock_timeout = '5s';

create function public.admin_rating_progress()
returns table(id uuid, full_name text, rated_ids uuid[])
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.league_rating_admins a where a.user_id = auth.uid()
  ) then
    raise exception 'למנהלים בלבד' using errcode = '42501';
  end if;

  return query
    select p.id, p.full_name::text, array(
      select distinct r.target_id
      from public.player_ratings r
      join public.players target on target.id = r.target_id and target.status = 'approved'
      where r.rater_id = p.id and r.target_id <> p.id
      order by r.target_id
    )
    from public.players p
    where p.status = 'approved'
    order by p.full_name, p.id;
end;
$$;

revoke execute on function public.admin_rating_progress() from public, anon;
grant execute on function public.admin_rating_progress() to authenticated;
notify pgrst, 'reload schema';
commit;
