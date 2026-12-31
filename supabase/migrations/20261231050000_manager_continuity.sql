-- Registration proofs still activate once. A replacement browser needs a
-- separate, time-limited decision by the site owner for that exact device.
begin;
set local lock_timeout='5s';

alter table public.club_manager_invites
  add column pair_required boolean not null default false,
  add column approval_id uuid;

-- No raw device credentials, email addresses or phone numbers here.
-- Inert, bounded receipts prevent phone lookups via repeated requests.
create table public.club_device_requests (
  id uuid primary key default gen_random_uuid(),
  club_id bigint not null references public.clubs(id) on delete cascade,
  player_id uuid,
  ticket_hash bytea not null,
  reference text not null default upper(left(gen_random_uuid()::text,6)),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp()+interval '15 minutes',
  state text not null default 'pending' check(state in ('pending','approved','rejected')),
  foreign key(club_id,player_id) references public.players(club_id,id) on delete cascade,
  check (player_id is not null or state='pending')
);
create unique index device_claim_by_player on public.club_device_requests(player_id,ticket_hash);
create unique index device_inert_receipts on public.club_device_requests(club_id,ticket_hash) where player_id is null;
create index device_receipt_expiry on public.club_device_requests(expires_at);
alter table public.club_device_requests enable row level security;
revoke all on public.club_device_requests from public,anon,authenticated;

-- Invite cancellation, activation and revocation discard all stale decisions.
create function public.clear_club_device_requests() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from public.club_device_requests where player_id=old.player_id;
  return null;
end $$;
revoke all on function public.clear_club_device_requests() from public,anon,authenticated;
create trigger clear_invite_device_requests after delete on public.club_manager_invites
  for each row execute function public.clear_club_device_requests();
create trigger clear_manager_device_requests after delete on public.club_managers
  for each row execute function public.clear_club_device_requests();
create or replace function public.club_expire_device_links() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.frozen then
   delete from public.club_manager_invites where club_id=new.id;
   delete from public.club_device_requests where club_id=new.id;
 end if;
 return new;
end $$;

-- Serialize decisions with appointments, revocations and a concurrent sign-in.
create function public.device_request_player(cid bigint,tel text) returns uuid
language sql security definer set search_path='' as $$
 select p.id from public.players p where p.club_id=cid and p.phone=tel and p.status='approved'
 and (exists(select from public.club_managers m where m.club_id=cid and m.player_id=p.id)
   or exists(select from public.club_manager_invites i where i.club_id=cid and i.player_id=p.id
      and i.issued_phone=tel and i.expires_at>clock_timestamp()))
 for update of p
$$;
revoke all on function public.device_request_player(bigint,text) from public,anon,authenticated;

create function public.club_device_proof(cid bigint,tel text,device uuid) returns bytea
language sql immutable strict set search_path='' as $$
 select sha256(uuid_send(device)||int8send(cid)||convert_to(tel,'UTF8'))
$$;
revoke all on function public.club_device_proof(bigint,text,uuid) from public,anon,authenticated;

create function public.request_club_device(p_phone text,p_device uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 cid bigint:=public.club_id(); tel text:=public.yfl_norm_phone(p_phone);
 proof bytea:=public.club_device_proof(cid,tel,p_device); pid uuid; item public.club_device_requests;
begin
 if auth.uid() is not null or not public.club_access() then raise insufficient_privilege; end if;
 if tel is null or tel !~ '^[0-9]{9,15}$' or p_device is null then raise invalid_parameter_value; end if;
 perform 1 from public.clubs where id=cid and not frozen for no key update;
 if not found then raise insufficient_privilege; end if;
 delete from public.club_device_requests where expires_at<=clock_timestamp();
 pid:=public.device_request_player(cid,tel);
 if pid is not null then
   select * into item from public.club_device_requests where player_id=pid and ticket_hash=proof;
   if item.id is null and (select count(*) from public.club_device_requests where player_id=pid)<5
    and not exists(select from public.club_device_requests r join public.club_manager_invites i on i.approval_id=r.id
       where r.player_id=pid and r.state='approved' and (i.ticket_hash is not null or i.claim_until>clock_timestamp())) then
     insert into public.club_device_requests(club_id,player_id,ticket_hash)
      values(cid,pid,proof) returning * into item;
   end if;
 end if;
 if item.id is null then
   -- Never store the submitted phone or promote a receipt into a request.
   select * into item from public.club_device_requests
     where player_id is null and club_id=cid and ticket_hash=proof;
   if item.id is null then
     if (select count(*) from public.club_device_requests where club_id=cid and player_id is null)>=250 then
       raise exception 'Please retry later';
     end if;
     insert into public.club_device_requests(club_id,ticket_hash) values(cid,proof) returning * into item;
   end if;
 end if;
 return jsonb_build_object('reference',item.reference,'expires_at',item.expires_at);
end $$;
revoke all on function public.request_club_device(text,uuid) from public,authenticated;
grant execute on function public.request_club_device(text,uuid) to anon;

create function public.club_device_request_status(p_phone text,p_device uuid) returns text
language plpgsql stable security definer set search_path='' as $$
declare cid bigint:=public.club_id(); response text;
begin
 if auth.uid() is not null or not public.club_access() then raise insufficient_privilege; end if;
 select case when r.expires_at<=now() then 'expired'
      when r.state='approved' and (i.id is null or i.expires_at<=now() or i.ticket_hash is distinct from r.ticket_hash)
        then 'expired'
      else r.state end into response
 from public.club_device_requests r
 join public.players p on p.id=r.player_id and p.club_id=r.club_id
 left join public.club_manager_invites i on i.approval_id=r.id and i.club_id=cid and i.player_id=r.player_id
 where r.club_id=cid and p.phone=public.yfl_norm_phone(p_phone) and p.status='approved'
   and r.ticket_hash=public.club_device_proof(cid,p.phone,p_device);
 return coalesce(response,'pending');
end $$;
revoke all on function public.club_device_request_status(text,uuid) from public,authenticated;
grant execute on function public.club_device_request_status(text,uuid) to anon;

create function public.admin_decide_club_device(p_club bigint,p_request uuid,p_approve boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare item public.club_device_requests; tel text;
begin
 if public.site_owner() is not true then raise insufficient_privilege; end if;
 if p_approve is null then raise invalid_parameter_value; end if;
 perform 1 from public.clubs where id=p_club and not frozen for no key update;
 if not found then raise serialization_failure; end if;
 select p.phone into tel from public.club_device_requests r
   join public.players p on p.id=r.player_id and p.club_id=r.club_id
   where r.id=p_request and r.club_id=p_club and r.state='pending' and r.expires_at>clock_timestamp();
 if not found then raise serialization_failure; end if;
 select * into item from public.club_device_requests
 where id=p_request and club_id=p_club and state='pending' and expires_at>clock_timestamp() for update;
 if not found or public.device_request_player(p_club,tel) is distinct from item.player_id then
   raise serialization_failure;
 end if;
 if not p_approve then
   update public.club_device_requests set state='rejected' where id=p_request;
   return true;
 end if;
 -- Do not replace an already-started exchange. A fresh decision is required
 -- if that exchange timed out.
 if exists(select from public.club_manager_invites i where i.player_id=item.player_id and i.claim_until>clock_timestamp())
 then raise serialization_failure; end if;
 update public.club_device_requests set state=case when id=p_request then 'approved' else 'rejected' end
   where player_id=item.player_id and state in ('pending','approved');
 -- Keep the initial appointment's validity separate from the shorter device
 -- approval. Existing managers keep their current session until finish().
 insert into public.club_manager_invites as i
   (club_id,player_id,issued_phone,ticket_hash,created_by,expires_at,pair_required,approval_id)
 values(p_club,item.player_id,tel,item.ticket_hash,auth.uid(),item.expires_at,true,item.id)
 on conflict(player_id) do update set id=excluded.id,issued_phone=excluded.issued_phone,
   ticket_hash=excluded.ticket_hash,auto_device=false,pair_required=true,approval_id=excluded.approval_id,
   created_by=excluded.created_by,expires_at=greatest(i.expires_at,excluded.expires_at),
   grant_id=null,claim_until=null;
 return true;
end $$;
revoke all on function public.admin_decide_club_device(bigint,uuid,boolean) from public,anon;
grant execute on function public.admin_decide_club_device(bigint,uuid,boolean) to authenticated;

create or replace function public.admin_appoint_registered_player(p_club bigint,p_player uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare tel text; proof bytea;
begin
 if not public.site_owner() then raise insufficient_privilege;end if;
 perform 1 from public.clubs where id=p_club and not frozen for no key update;
 if not found then raise serialization_failure; end if;
 select phone into tel from public.players where club_id=p_club and id=p_player and status='approved' for update;
 if not found then raise serialization_failure;end if;
 insert into public.club_manager_accounts(club_id,player_id) values(p_club,p_player)
  on conflict(player_id) do nothing;
 select device_hash into proof from public.club_manager_accounts where club_id=p_club and player_id=p_player;
 if exists(select from public.club_managers where player_id=p_player) then
   raise serialization_failure;
 end if;
 delete from public.club_manager_invites where player_id=p_player;
 insert into public.club_manager_invites(club_id,player_id,issued_phone,ticket_hash,auto_device,pair_required,created_by,expires_at)
  values(p_club,p_player,tel,proof,proof is not null,proof is null,auth.uid(),clock_timestamp()+interval '7 days');
 return true;
end $$;
revoke all on function public.admin_appoint_registered_player(bigint,uuid) from public,anon;
grant execute on function public.admin_appoint_registered_player(bigint,uuid) to authenticated;

create or replace function public.club_device_begin(p_club bigint,p_ticket uuid,p_phone text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare item public.club_manager_invites; identity_row public.club_manager_accounts;
begin
 update public.club_manager_invites i set ticket_hash=null, grant_id=gen_random_uuid(),
   claim_until=least(clock_timestamp()+interval '90 seconds',i.expires_at,
     (select r.expires_at from public.club_device_requests r where r.id=i.approval_id))
 where i.club_id=p_club and (
    (i.approval_id is null and i.ticket_hash=sha256(uuid_send(p_ticket)))
    or (i.approval_id is not null and
      i.ticket_hash=public.club_device_proof(p_club,i.issued_phone,p_ticket) and exists(
      select from public.club_device_requests r where r.id=i.approval_id and r.club_id=p_club
        and r.player_id=i.player_id and r.ticket_hash=i.ticket_hash and r.state='approved'
        and r.expires_at>clock_timestamp())))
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

-- The collapsed owner dashboard needs only a count, never the players list.
create function public.admin_pending_device_count() returns integer
language plpgsql stable security definer set search_path='' as $$
begin
 if public.site_owner() is not true then raise insufficient_privilege; end if;
 return (select count(*)::integer from public.club_device_requests r
    join public.clubs c on c.id=r.club_id and not c.frozen
    join public.players p on p.id=r.player_id and p.club_id=c.id and p.status='approved'
    where r.state='pending' and r.expires_at>now()
      and (exists(select from public.club_managers m where m.player_id=p.id and m.club_id=c.id)
        or exists(select from public.club_manager_invites i where i.player_id=p.id and i.club_id=c.id
          and i.issued_phone=p.phone and i.expires_at>now())));
end $$;
revoke all on function public.admin_pending_device_count() from public,anon;
grant execute on function public.admin_pending_device_count() to authenticated;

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
          'invite_id',i.id,'expires_at',i.expires_at,'auto_device',i.auto_device and i.ticket_hash is not null,
          'pair_required',coalesce(i.pair_required or i.claim_until<=now(),false),
          'session_active',not c.frozen and p.status='approved' and exists(
            select from auth.sessions s where s.id=m.session_id and s.user_id=m.user_id
              and (s.not_after is null or s.not_after>now())),
          'awaiting_device',coalesce(i.claim_until>now(),false) or exists(select from public.club_device_requests r
             where r.id=i.approval_id and r.state='approved' and r.expires_at>now()
               and r.ticket_hash=i.ticket_hash),
          'device_requests',coalesce((select jsonb_agg(jsonb_build_object(
             'id',r.id,'reference',r.reference,'created_at',r.created_at,'expires_at',r.expires_at)
             order by r.created_at,r.id) from public.club_device_requests r
             where r.player_id=p.id and r.club_id=c.id and r.state='pending' and r.expires_at>now()
               and (m.user_id is not null or i.expires_at>now())), '[]'::jsonb)) order by p.full_name,p.id)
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

notify pgrst,'reload schema';
commit;
