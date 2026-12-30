-- Keep management of settings separate from editing a club's public identity.
begin;
set local lock_timeout='5s';

drop policy club_manage on public.app_settings;
create policy owner_settings on public.app_settings for all to authenticated
  using (club_id=(select public.club_id()) and (select public.site_owner()))
  with check (club_id=(select public.club_id()) and (select public.site_owner()));

-- Booking screens only need the options for their own form. The non-login
-- RPC role has no writes and cannot see future private settings.
drop policy club_rpc on public.app_settings;
revoke insert,update,delete on public.app_settings from league_api;
create policy booking_options_read on public.app_settings for select to league_api
  using (club_id=(select public.club_id()) and (select public.club_access())
         and key in ('field_name','open_registration','teams'));

create function public.club_booking_options()
returns table(key text,value jsonb)
language sql stable security definer set search_path='' as $$
  select s.key,s.value from public.app_settings s
  where s.club_id=(select public.club_id()) and (select public.club_access())
    and s.key in ('field_name','open_registration','teams')
$$;
revoke all on function public.club_booking_options() from public,anon,authenticated;
grant execute on function public.club_booking_options() to anon,authenticated;
grant create on schema public to league_api;
alter function public.club_booking_options() owner to league_api;
revoke create on schema public from league_api;
notify pgrst,'reload schema';

-- Retire direct reads once the booking client uses club_booking_options.
drop policy club_public_read on public.app_settings;
commit;
