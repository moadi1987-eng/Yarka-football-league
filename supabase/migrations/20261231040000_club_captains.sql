-- Captain armbands are presentation data. No authorization path reads them.
begin;
set local lock_timeout='5s';

create table public.club_owner_captains (
  club_id bigint primary key,
  player_id uuid not null,
  owner_id uuid not null references public.club_owners(user_id) on delete cascade,
  foreign key(club_id,player_id) references public.players(club_id,id) on delete cascade
);
alter table public.club_owner_captains enable row level security;
revoke all on public.club_owner_captains from public,anon,authenticated;

create function public.set_owner_captain(p_player uuid) returns void
language plpgsql security definer set search_path='' as $$
declare cid bigint:=public.club_id();
begin
  if public.site_owner() is not true then raise insufficient_privilege; end if;
  perform 1 from public.clubs where id=cid and not frozen for share;
  if not found then raise invalid_parameter_value; end if;
  if p_player is null then
    delete from public.club_owner_captains where club_id=cid and owner_id=auth.uid();
    return;
  end if;
  perform 1 from public.players where club_id=cid and id=p_player and status='approved' for share;
  if not found then raise invalid_parameter_value; end if;
  insert into public.club_owner_captains(club_id,player_id,owner_id)
    values(cid,p_player,auth.uid())
    on conflict(club_id) do update set player_id=excluded.player_id,owner_id=excluded.owner_id;
end $$;
revoke all on function public.set_owner_captain(uuid) from public,anon,authenticated;
grant execute on function public.set_owner_captain(uuid) to authenticated;

-- A blocked or reassigned profile cannot inherit the former player's gold band.
create function public.club_clear_owner_captain() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from public.club_owner_captains where club_id=old.club_id and player_id=old.id;
  return null;
end $$;
revoke all on function public.club_clear_owner_captain() from public,anon,authenticated,service_role;
create trigger club_clear_owner_captain after update of status,phone on public.players
  for each row when (new.status is distinct from 'approved' or old.phone is distinct from new.phone)
  execute function public.club_clear_owner_captain();

-- Preserve redirect/denial behavior. Successful context checks return only
-- approved player IDs and their display roles in this club. Pending invitations
-- never count. A manager keeps the band when signed out, until removed.
CREATE OR REPLACE FUNCTION public.club_context(p_game uuid DEFAULT NULL::uuid, p_alert uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 cid bigint:=public.club_id();
 target bigint;
 c public.clubs%rowtype;
 is_owner boolean:=public.site_owner();
begin
 if p_alert is not null and auth.uid() is not null then
   select a.club_id into target from public.admin_alerts a where a.id=p_alert
    and a.owner_id=auth.uid() and public.club_admin(a.club_id);
 elsif p_game is not null then
   select g.club_id into target from public.games g join public.clubs k on k.id=g.club_id
     where g.id=p_game and (not k.frozen or public.club_admin(k.id));
 end if;
 if target is not null and target<>cid then return jsonb_build_object('redirect',target);end if;
 if public.club_access() is not true then
   if auth.uid() is not null then
     select min(id) into target from public.clubs where public.club_admin(id);
   end if;
   return jsonb_build_object('denied',true,'home',target);
 end if;
 select * into strict c from public.clubs where id=cid;
 return jsonb_build_object('id',cid,'name',c.name,'color',c.color,'logo',c.logo,'frozen',c.frozen,
  'owner',is_owner,'manager',public.league_manager(),
  'captains',coalesce((
    select jsonb_object_agg(p.id,case when gold.player_id is not null then 'owner' else 'manager' end)
      from public.players p
      left join public.club_owner_captains gold on gold.club_id=p.club_id and gold.player_id=p.id
      left join public.club_managers m on m.club_id=p.club_id and m.player_id=p.id
      where p.club_id=cid and p.status='approved' and (gold.player_id is not null or m.player_id is not null)
   ),'{}'::jsonb));
end $function$;

-- Snapshot the private owner mapping alongside the other club settings.
do $$
declare src text;
begin
 if to_regprocedure('league_safety.capture()') is not null then
   src:=replace(pg_get_functiondef('league_safety.capture()'::regprocedure),
     '''app_settings'',coalesce',
     '''club_owner_captains'',coalesce((select jsonb_agg(t) from public.club_owner_captains t),''[]''::jsonb),
        ''app_settings'',coalesce');
   if strpos(src,'''club_owner_captains''')=0 then raise exception 'Verify backup definition'; end if;
   execute src;
 end if;
end $$;
notify pgrst,'reload schema';
commit;
