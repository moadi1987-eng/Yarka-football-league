-- Public calendar for approved times outside the selected club. Own-club
-- details still come from registrations under their existing row policies.
begin;
set local lock_timeout='5s';

-- The three new output columns change the function's return type.
drop function public.club_busy_slots();
create function public.club_busy_slots()
returns table (
  match_date date, scheduled_day text, scheduled_time text, scheduled_end_time text,
  club_name text, club_logo text, scheduled_field text
)
language sql stable security definer set search_path='' as $$
  with today as (select (now() at time zone 'Asia/Jerusalem')::date as d)
  select r.match_date, public.league_day(r.match_date),
    to_char(r.scheduled_time::time,'HH24:MI'), to_char(r.scheduled_end_time::time,'HH24:MI'),
    c.name, c.logo, case when c.id is not null then g.field::text end
  from public.registrations r
  left join public.games g on g.id=r.game_id and g.club_id=r.club_id
  -- Only a live match in an active club has public details. Unlinked
  -- bookings and frozen clubs still occupy the court, anonymously.
  left join public.clubs c on c.id=g.club_id and not c.frozen
  cross join today
  where (select public.club_access()) and r.club_id<>(select public.club_id())
    and r.status='approved' and (r.game_id is null or (not g.cancelled and not g.series_paused))
    and r.match_date between d-extract(dow from d)::int and d+41
  order by r.match_date,r.scheduled_time
$$;
revoke all on function public.club_busy_slots() from public,anon,authenticated;
grant execute on function public.club_busy_slots() to anon,authenticated;
notify pgrst, 'reload schema';
commit;
