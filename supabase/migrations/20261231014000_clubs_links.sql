begin;
-- Resolve old shared links and notification actions before mounting the app.
-- A manager visiting a different club does not get a public data session there.
create function public.club_context(p_game uuid default null,p_alert uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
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
     where g.id=p_game and ((auth.uid() is null and not k.frozen) or public.club_admin(k.id));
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
  'owner',is_owner,'manager',public.league_manager());
end $$;
revoke all on function public.club_context(uuid,uuid) from public;
grant execute on function public.club_context(uuid,uuid) to anon,authenticated;

-- Include the new administrative data in the existing private backup job.
do $$
declare src text:=pg_get_functiondef('league_safety.capture()'::regprocedure); rel text;
begin
 foreach rel in array array['clubs','club_owners','club_managers','club_manager_invites','clubs_audit',
                            'club_field_requests','league_task_completions','league_rating_admins'] loop
   src:=replace(src,'''app_settings'',coalesce',format('%L,coalesce((select jsonb_agg(t) from public.%I t),''[]''::jsonb),
    ''app_settings'',coalesce',rel,rel));
 end loop;
 if strpos(src,'''club_managers''')=0 then raise exception 'Verify backup definition';end if;
 execute src;
end $$;
notify pgrst,'reload schema';
commit;
