-- Players identify with the same phone number as the game signup form.
-- Keep the profile RPC signature. p_access is now the supplied phone number.
begin;
set local lock_timeout = '5s';

create or replace function public.league_check_player(p_player uuid,p_access text,p_admin boolean)
returns void language plpgsql stable security definer set search_path='' as $$
begin
 if p_admin is true then
   if public.league_manager() then return; end if;
 elsif p_admin is false and p_access is not null and exists (
   select from public.players p
   where p.id=p_player and p.status='approved' and p.phone=public.yfl_norm_phone(p_access)
     and p.phone ~ '^[0-9]{9,15}$'
 ) then return;
 end if;
 raise exception 'אין הרשאה לפרופיל הזה' using errcode='42501';
end $$;
revoke all on function public.league_check_player(uuid,text,boolean) from public,anon,authenticated;

-- Reuse the original rating functions, including approval, half-star, self-vote
-- and unique voter/target checks. Existing votes and manager weights stay intact.
grant execute on function public.player_my_ratings(text),public.player_rate(text,uuid,numeric)
 to anon,authenticated;
drop function public.player_my_ratings(text,text),public.player_rate(text,uuid,numeric,text);

-- Retire the one-time login workflow. No profile, photo, history or rating rows are removed.
drop function public.league_request_code(text),public.admin_profile_code(uuid),
 public.league_redeem_code(text,text),public.league_forget_device(text);
drop trigger league_reset_devices on public.players;
drop function public.league_reset_player_devices();
alter table public.players drop column profile_requested_at;
alter table public.league_player_private drop column challenge, drop column expires_at, drop column attempts;
drop table public.league_player_devices;

notify pgrst,'reload schema';
commit;
