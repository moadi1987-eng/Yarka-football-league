-- Only the site owner can invite an approved player of the chosen club.
-- Use the existing Auth session for API authorization. The activation
-- secret never goes in an API URL, the advisory log or a player profile.
begin;
set local lock_timeout='5s';
lock table public.club_managers, public.club_manager_invites in access exclusive mode;
do $$ begin
 if exists(select from public.club_managers) or exists(select from public.club_manager_invites)
 then raise exception 'Review pre-existing email grants before switching to player appointments'; end if;
end $$;
drop function public.admin_assign_club_manager(bigint,text);
-- Compatibility for older open tabs. No email address can grant membership.
create or replace function public.claim_club_management() returns integer
language sql security invoker set search_path='' as $$ select 0 $$;

create table public.club_manager_accounts(
  club_id bigint not null, player_id uuid primary key,
  account uuid not null unique default gen_random_uuid(),
  device_hash bytea unique,
  auth_id uuid unique references auth.users(id) on delete set null,
  foreign key(club_id,player_id) references public.players(club_id,id) on delete cascade
);
alter table public.club_manager_accounts enable row level security;
revoke all on public.club_manager_accounts from public,anon,authenticated;
alter table public.club_managers
  add column player_id uuid not null unique,
  add column session_id uuid not null,
  add foreign key(club_id,player_id) references public.players(club_id,id) on delete cascade;
alter table public.club_manager_invites
  alter column email drop not null,
  add constraint no_contact_email check(email is null),
  add column player_id uuid not null unique,
  add column issued_phone text not null,
  add column ticket_hash bytea unique,
  add column auto_device boolean not null default false,
  add column grant_id uuid unique,
  add column claim_until timestamptz,
  add foreign key(club_id,player_id) references public.players(club_id,id) on delete cascade;
-- A fresh session cannot regain a revoked seat, even for the same Auth user.
create or replace function public.club_admin(p_club bigint) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select from public.clubs c where c.id=p_club and
  (public.site_owner() or (not c.frozen and exists(
   select from public.club_managers m join auth.sessions s on s.id=m.session_id and s.user_id=m.user_id
    join public.players p on p.id=m.player_id and p.club_id=m.club_id and p.status='approved'
   where m.club_id=c.id and m.user_id=auth.uid()
    and s.id::text=(auth.jwt()->>'session_id') and (s.not_after is null or s.not_after>now())))))
$$;

create function public.club_revoke_player_access() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.status is distinct from 'approved' or old.phone is distinct from new.phone then
   delete from public.club_manager_invites where player_id=old.id;
   delete from public.club_managers where player_id=old.id;
   update public.club_manager_accounts set device_hash=null where player_id=old.id;
 end if;
 return new;
end $$;
revoke all on function public.club_revoke_player_access() from public,anon,authenticated;
create trigger revoke_player_management after update of status,phone on public.players
 for each row execute function public.club_revoke_player_access();

create function public.club_expire_device_links() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.frozen then delete from public.club_manager_invites where club_id=new.id; end if;
 return new;
end $$;
revoke all on function public.club_expire_device_links() from public,anon,authenticated;
create trigger expire_device_links after update of frozen on public.clubs
 for each row execute function public.club_expire_device_links();

-- Private push subscriptions follow the current manager device only.
create function public.club_detach_device() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' or new.session_id is distinct from old.session_id then
   delete from public.admin_push_devices where owner_id=old.user_id;
   delete from public.admin_device_tests where owner_id=old.user_id;
 end if;
 return null;
end $$;
revoke all on function public.club_detach_device() from public,anon,authenticated;
create trigger club_detach_device after delete or update of session_id on public.club_managers
 for each row execute function public.club_detach_device();

-- Bind a key only during the original successful signup, never on a lookup
-- or a subsequent registration from someone who knows the player's number.
create function public.league_register_device(p_full_name text,p_phone text,p_age integer,p_strong_foot text,p_device uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tel text:=public.yfl_norm_phone(p_phone); cid bigint:=public.club_id();
  existed boolean; result jsonb; pid uuid;
begin
 if public.club_access() is not true then raise insufficient_privilege;end if;
 if tel !~ '^[0-9]{9,15}$' or p_device is null then raise invalid_parameter_value;end if;
 perform pg_advisory_xact_lock(hashtextextended(tel,717));
 select exists(select from public.players where public.yfl_norm_phone(phone)=tel) into existed;
 result:=public.league_register(p_full_name,p_phone,p_age,p_strong_foot)::jsonb;
 pid:=(result->>'id')::uuid;
 if not existed and pid is not null and exists(select from public.players where id=pid and club_id=cid
   and phone=tel and status in ('pending','approved')) then
   insert into public.club_manager_accounts(club_id,player_id,device_hash)
     values(cid,pid,sha256(uuid_send(p_device)));
   return result||jsonb_build_object('device_bound',true);
 end if;
 return result;
end $$;
revoke all on function public.league_register_device(text,text,integer,text,uuid) from public;
grant execute on function public.league_register_device(text,text,integer,text,uuid) to anon,authenticated;

create function public.admin_appoint_registered_player(p_club bigint,p_player uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare tel text; proof bytea;
begin
 if not public.site_owner() then raise insufficient_privilege;end if;
 perform 1 from public.clubs where id=p_club and not frozen for no key update;
 if not found then raise serialization_failure; end if;
 select phone into tel from public.players where club_id=p_club and id=p_player and status='approved' for update;
 if not found then raise serialization_failure;end if;
 select device_hash into proof from public.club_manager_accounts where club_id=p_club and player_id=p_player;
 if proof is null or exists(select from public.club_managers where player_id=p_player) then
   raise serialization_failure;
 end if;
 delete from public.club_manager_invites where player_id=p_player;
 insert into public.club_manager_invites(club_id,player_id,issued_phone,ticket_hash,auto_device,created_by,expires_at)
  values(p_club,p_player,tel,proof,true,auth.uid(),clock_timestamp()+interval '7 days');
 return true;
end $$;
revoke all on function public.admin_appoint_registered_player(bigint,uuid) from public,anon;
grant execute on function public.admin_appoint_registered_player(bigint,uuid) to authenticated;

create function public.club_device_ready(p_phone text,p_device uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select public.club_access() and exists(select from public.club_manager_invites i
   join public.players p on p.id=i.player_id and p.club_id=i.club_id and p.status='approved'
   where i.club_id=public.club_id() and i.auto_device and i.issued_phone=p.phone
     and i.issued_phone=public.yfl_norm_phone(p_phone) and i.expires_at>now()
     and i.ticket_hash=sha256(uuid_send(p_device)))
$$;
revoke all on function public.club_device_ready(text,uuid) from public;
grant execute on function public.club_device_ready(text,uuid) to anon,authenticated;

create function public.admin_issue_club_device(p_club bigint,p_player uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare tel text; ticket uuid:=gen_random_uuid(); expiry timestamptz:=clock_timestamp()+interval '30 minutes';
begin
 if not public.site_owner() then raise insufficient_privilege;end if;
 perform 1 from public.clubs where id=p_club and not frozen for no key update;
 if not found then raise serialization_failure;end if;
 select phone into tel from public.players where id=p_player and club_id=p_club and status='approved' for update;
 if tel is null or tel !~ '^[0-9]{9,15}$' then raise serialization_failure;end if;
 insert into public.club_manager_accounts(club_id,player_id) values(p_club,p_player) on conflict(player_id) do nothing;
 delete from public.club_manager_invites where player_id=p_player;
 insert into public.club_manager_invites(club_id,player_id,issued_phone,ticket_hash,created_by,expires_at)
 values(p_club,p_player,tel,sha256(uuid_send(ticket)),auth.uid(),expiry);
 return jsonb_build_object('player_id',p_player,'phone',tel,'ticket',ticket,'expires_at',expiry);
end $$;
revoke all on function public.admin_issue_club_device(bigint,uuid) from public,anon,authenticated;
grant execute on function public.admin_issue_club_device(bigint,uuid) to authenticated;

-- Only the server function can redeem the link. Consume it atomically before
-- requesting an Auth session. A failed exchange can be replaced by the owner.
create function public.club_device_begin(p_club bigint,p_ticket uuid,p_phone text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare item public.club_manager_invites; identity_row public.club_manager_accounts;
begin
 update public.club_manager_invites i set ticket_hash=null, grant_id=gen_random_uuid(),
   claim_until=least(clock_timestamp()+interval '90 seconds',i.expires_at)
 where i.club_id=p_club and i.ticket_hash=sha256(uuid_send(p_ticket))
   and i.expires_at>clock_timestamp() and i.issued_phone=public.yfl_norm_phone(p_phone)
   and exists(select from public.clubs c where c.id=p_club and not c.frozen)
   and exists(select from public.players p where p.id=i.player_id and p.club_id=p_club
     and p.status='approved' and p.phone=i.issued_phone)
 returning * into item;
 if not found then return null; end if;
 select * into strict identity_row from public.club_manager_accounts
  where club_id=p_club and player_id=item.player_id;
 return jsonb_build_object('grant',item.grant_id,'account',identity_row.account,'auth_id',identity_row.auth_id);
end $$;
revoke all on function public.club_device_begin(bigint,uuid,text) from public,anon,authenticated;
grant execute on function public.club_device_begin(bigint,uuid,text) to service_role;

create function public.club_device_finish(p_grant uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare
 cid bigint:=public.club_id(); actor uuid:=auth.uid(); sid uuid;
 item public.club_manager_invites; pid uuid; acct public.club_manager_accounts;
begin
 if actor is null or public.site_owner() or p_grant is null then return false; end if;
 select id into sid from auth.sessions where user_id=actor and id::text=auth.jwt()->>'session_id'
    and (not_after is null or not_after>now());
 if sid is null then return false; end if;
 perform 1 from public.clubs where id=cid and not frozen for no key update;
 if not found then return false; end if;
 select p.id into pid from public.players p join public.club_manager_invites i on i.player_id=p.id
  and i.club_id=p.club_id and p.phone=i.issued_phone
  where p.club_id=cid and i.grant_id=p_grant and p.status='approved' for update of p;
 if not found then return false; end if;
 select * into item from public.club_manager_invites where player_id=pid and club_id=cid and grant_id=p_grant
   and ticket_hash is null and claim_until>clock_timestamp() and expires_at>clock_timestamp() for update;
 if not found then return false; end if;
 select * into strict acct from public.club_manager_accounts where player_id=pid and club_id=cid for update;
 if (acct.auth_id is not null and acct.auth_id<>actor) or not exists(
    select from auth.users where id=actor and deleted_at is null and email_confirmed_at is not null
      and lower(email)='club-'||acct.account::text||'@device.yarka.invalid'
 ) then return false; end if;
 update public.club_manager_accounts set auth_id=actor,device_hash=null where player_id=pid;
 delete from public.club_manager_invites where id=item.id;
 insert into public.club_managers(club_id,user_id,player_id,session_id)
 values(cid,actor,pid,sid) on conflict(club_id,user_id) do update set session_id=excluded.session_id;
 return true;
end $$;
revoke all on function public.club_device_finish(uuid) from public,anon;
grant execute on function public.club_device_finish(uuid) to authenticated;

create or replace function public.admin_remove_club_manager(p_club bigint,p_user uuid,p_invite uuid) returns void
language plpgsql security definer set search_path='' as $$
declare pid uuid;
begin
 if not public.site_owner() then raise insufficient_privilege;end if;
 if num_nonnulls(p_user,p_invite)<>1 then raise invalid_parameter_value;end if;
 perform 1 from public.clubs where id=p_club for no key update;
 if p_user is not null then
   delete from public.club_managers where club_id=p_club and user_id=p_user returning player_id into pid;
   if not found then raise serialization_failure;end if;
   delete from public.club_manager_invites where club_id=p_club and player_id=pid;
 else
   delete from public.club_manager_invites where club_id=p_club and id=p_invite;
   if not found then raise serialization_failure;end if;
 end if;
end $$;

create or replace function public.admin_clubs() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
declare
  is_owner boolean := public.site_owner() is true;
  active_club bigint := public.club_id();
  requests jsonb := '{}'::jsonb;
begin
  if not is_owner and public.club_admin(active_club) is not true then raise insufficient_privilege; end if;
  if to_regclass('public.club_field_requests') is not null then
    execute 'select coalesce(jsonb_object_agg(club_id,n),''{}''::jsonb) from (
      select club_id,count(*) as n from public.club_field_requests
      where status=''pending'' and ($1 or club_id=$2) group by club_id) pending'
      into requests using is_owner,active_club;
  end if;
  return jsonb_build_object('owner',is_owner,'clubs',(
    select coalesce(jsonb_agg(
      jsonb_build_object('id',c.id,'name',c.name,'logo',c.logo,'color',c.color,'frozen',c.frozen)
      || case when is_owner or c.id=active_club then jsonb_build_object(
        'players',(select count(*) from public.players p where p.club_id=c.id and p.status='approved'),
        'games',(select count(*) from public.games g where g.club_id=c.id and not g.cancelled and not g.series_paused),
        'requests',(select count(*) from public.registrations r where r.club_id=c.id and r.status='pending')
          + coalesce((requests->>c.id::text)::bigint,0)
      ) else '{}'::jsonb end
      || case when is_owner then jsonb_build_object(
        'managers',coalesce((select jsonb_agg(jsonb_build_object(
          'player_id',p.id,'full_name',p.full_name,'phone',p.phone,'user_id',m.user_id,
          'invite_id',i.id,'expires_at',coalesce(i.claim_until,i.expires_at),'auto_device',i.auto_device) order by p.full_name,p.id)
         from public.players p
           left join public.club_managers m on m.player_id=p.id and m.club_id=c.id
           left join public.club_manager_invites i on i.player_id=p.id and i.club_id=c.id
          where p.club_id=c.id and (m.user_id is not null or i.id is not null)), '[]'::jsonb),
        'candidates',coalesce((select jsonb_agg(jsonb_build_object('player_id',p.id,'full_name',p.full_name,
           'phone',p.phone,'device_ready',exists(select from public.club_manager_accounts a
               where a.player_id=p.id and a.device_hash is not null)) order by p.full_name,p.id)
         from public.players p where p.club_id=c.id and p.status='approved'
         and not exists(select from public.club_managers m where m.player_id=p.id)
         and not exists(select from public.club_manager_invites i where i.player_id=p.id)), '[]'::jsonb)
      ) else '{}'::jsonb end order by c.id
    ),'[]'::jsonb) from public.clubs c where is_owner or public.club_admin(c.id) is true
  ));
end $$;

create or replace function public.admin_club_history(p_club bigint,p_before bigint default null) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
begin
  if public.site_owner() is not true then raise insufficient_privilege; end if;
  return (select coalesce(jsonb_agg(x order by x.id desc),'[]'::jsonb) from (
    select a.id,a.created_at,a.action,coalesce(up.full_name,case when o.user_id is not null then 'מנהל האתר' end) as actor,vp.full_name as affected
    from public.clubs_audit a
    left join public.club_owners o on o.user_id=a.actor_id
    left join public.club_manager_accounts u on u.auth_id=a.actor_id and u.club_id=a.club_id
    left join public.players up on up.id=u.player_id
    left join public.club_manager_accounts v on v.auth_id=(a.detail->>'user_id')::uuid and v.club_id=a.club_id
    left join public.players vp on vp.id=v.player_id
    where a.club_id=p_club and (p_before is null or a.id<p_before)
    order by a.id desc limit 30
  ) x);
end $$;


-- Include the stable player-to-Auth mapping in private recovery data.
do $$
declare src text;
begin
 if to_regprocedure('league_safety.capture()') is not null then
   src:=replace(pg_get_functiondef('league_safety.capture()'::regprocedure),
     '''app_settings'',coalesce',
     '''club_manager_accounts'',coalesce((select jsonb_agg(t) from public.club_manager_accounts t),''[]''::jsonb),
        ''app_settings'',coalesce');
   if strpos(src,'''club_manager_accounts''')=0 then raise exception 'Verify backup definition'; end if;
   execute src;
 end if;
end $$;
create function public.owner_home_clubs() returns table(id bigint,name text,logo text,color text,frozen boolean)
language plpgsql stable security definer set search_path='' as $$
begin
 if public.site_owner() is not true then raise insufficient_privilege; end if;
 return query select c.id,c.name,c.logo,c.color,c.frozen from public.clubs c order by c.id;
end $$;
revoke all on function public.owner_home_clubs() from public,anon,authenticated;
grant execute on function public.owner_home_clubs() to authenticated;
notify pgrst,'reload schema';
commit;
