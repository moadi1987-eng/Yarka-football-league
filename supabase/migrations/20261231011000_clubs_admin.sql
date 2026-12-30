-- Only the site owner can establish or delegate a club. An invitation URL
-- selects a club. It is never a credential.
begin;
set local lock_timeout = '5s';

create table public.club_manager_invites (
  id uuid primary key default gen_random_uuid(),
  club_id bigint not null references public.clubs(id),
  email text not null check (email = lower(btrim(email)) and length(email) between 3 and 254),
  created_by uuid not null references public.club_owners(user_id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '7 days'),
  unique(club_id,email)
);
alter table public.club_manager_invites enable row level security;
revoke all on public.club_manager_invites from public,anon,authenticated;
create index club_manager_invites_by_email on public.club_manager_invites(email);
create index clubs_audit_recent on public.clubs_audit(club_id,id desc);

-- Store event identifiers only. Do not copy profile details, votes, emails,
-- notification tokens, reports or other private payloads into the log.
create function public.club_audit_action() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  actor uuid := auth.uid();
  row_data jsonb;
  cid bigint;
  event text := tg_table_name || '.' || lower(tg_op);
begin
  if actor is null then return null; end if;
  row_data := case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end;
  cid := (row_data->>'club_id')::bigint;
  if tg_table_name='clubs' then
    cid := (row_data->>'id')::bigint;
    if tg_op='UPDATE' and old.frozen is distinct from new.frozen then
      event := case when new.frozen then 'clubs.freeze' else 'clubs.unfreeze' end;
    end if;
  elsif cid is null and row_data->>'game_id' is not null then
    select club_id into cid from public.games where id=(row_data->>'game_id')::uuid;
  elsif cid is null and tg_table_name='admin_player_ratings' then
    select club_id into cid from public.players where id=(row_data->>'target_id')::uuid;
  end if;
  if cid is null or public.club_admin(cid) is not true then return null; end if;
  insert into public.clubs_audit(club_id,actor_id,action,detail,created_at)
    values(cid,actor,event,jsonb_strip_nulls(jsonb_build_object(
      'id',row_data->>'id','game_id',row_data->>'game_id',
      'user_id',case when tg_table_name='club_managers' then row_data->>'user_id' end
    )),statement_timestamp());
  return null;
end $$;
revoke all on function public.club_audit_action() from public,anon,authenticated;

do $$
declare rel text;
begin
  foreach rel in array array['clubs','club_managers','club_manager_invites','games','players','members',
    'registrations','league_series','game_signups','app_settings','league_attendance','admin_player_ratings',
    'league_match_reports','league_rounds','league_task_completions'] loop
    execute format('create trigger club_audit after insert or update or delete on public.%I
      for each row execute function public.club_audit_action()',rel);
  end loop;
end $$;

create function public.admin_club_history(p_club bigint,p_before bigint default null) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
begin
  if public.site_owner() is not true then raise insufficient_privilege; end if;
  return (select coalesce(jsonb_agg(x order by x.id desc),'[]'::jsonb) from (
    select a.id,a.created_at,a.action,u.email as actor,v.email as affected
    from public.clubs_audit a
    left join auth.users u on u.id=a.actor_id
    left join auth.users v on v.id=(a.detail->>'user_id')::uuid
    where a.club_id=p_club and (p_before is null or a.id<p_before)
    order by a.id desc limit 30
  ) x);
end $$;

-- Return only the clubs this account can manage. Manager identities and
-- invitations are owner-only. The selected club is checked independently of
-- the identity, even for accounts managing more than one club.
create function public.admin_clubs() returns jsonb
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
      || case when is_owner then jsonb_build_object('managers',(
        select coalesce(jsonb_agg(m order by m.email),'[]'::jsonb) from (
          select u.email,cm.user_id,null::uuid as invite_id,null::timestamptz as expires_at
          from public.club_managers cm join auth.users u on u.id=cm.user_id where cm.club_id=c.id
          union all
          select i.email,null,i.id,i.expires_at from public.club_manager_invites i where i.club_id=c.id
        ) m
      )) else '{}'::jsonb end order by c.id
    ),'[]'::jsonb) from public.clubs c where is_owner or public.club_admin(c.id) is true
  ));
end $$;

create function public.admin_save_club(p_club bigint,p_name text,p_color text,p_logo text,p_before jsonb) returns bigint
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  cid bigint := p_club;
  clean_name text := btrim(regexp_replace(p_name,'[[:space:]]+',' ','g'));
begin
  if public.site_owner() is not true and (cid is null or cid is distinct from public.club_id()
      or public.club_admin(cid) is not true) then raise insufficient_privilege; end if;
  if (length(clean_name) between 1 and 60 and clean_name !~ U&'[[:cntrl:]\202A-\202E\2066-\2069]'
      and p_color ~ '^#[0-9A-Fa-f]{6}$'
      and p_logo in ('⚽','🏆','🦁','🐯','🦅','🐺','🔥','⭐','🏟️','👟')) is not true then
    raise invalid_parameter_value;
  end if;
  if cid is null then
    insert into public.clubs(name,color,logo) values(clean_name,lower(p_color),p_logo) returning id into cid;
  else
    update public.clubs set name=clean_name,color=lower(p_color),logo=p_logo
      where id=cid and jsonb_build_object('name',name,'color',color,'logo',logo)=p_before;
    if not found then raise serialization_failure; end if;
  end if;
  return cid;
end $$;

create function public.admin_freeze_club(p_club bigint,p_frozen boolean) returns void
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if public.site_owner() is not true then raise insufficient_privilege; end if;
  update public.clubs set frozen=p_frozen where id=p_club and frozen<>p_frozen;
  if not found then raise serialization_failure; end if;
end $$;

-- Account matching always comes from auth.users. Neither client claims nor
-- user-editable metadata nor a signed-in phone profile prove an email address.
create function public.club_verified_account(p_email text) returns uuid
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
declare matches uuid[];
begin
  select array_agg(u.id) into matches from auth.users u
    where lower(u.email)=p_email and u.email_confirmed_at is not null
      and u.deleted_at is null and u.is_anonymous is not true;
  if cardinality(matches)=1 then return matches[1]; end if;
  return null;
end $$;
revoke all on function public.club_verified_account(text) from public,anon,authenticated;

create function public.admin_assign_club_manager(p_club bigint,p_email text) returns text
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  address text := lower(btrim(p_email));
  account uuid;
begin
  if public.site_owner() is not true then raise insufficient_privilege; end if;
  if (length(address)<=254 and address ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') is not true then
    raise invalid_parameter_value;
  end if;
  -- Keep grants serialized but allow a simultaneous claim to validate its
  -- foreign key while it holds the invitation row lock.
  perform 1 from public.clubs where id=p_club and not frozen for no key update;
  if not found then raise serialization_failure; end if;
  account := public.club_verified_account(address);
  if account is not null then
    if exists(select 1 from public.club_owners where user_id=account) then
      raise unique_violation;
    end if;
    delete from public.club_manager_invites where club_id=p_club and email=address;
    insert into public.club_managers(club_id,user_id) values(p_club,account);
    return 'assigned';
  end if;
  delete from public.club_manager_invites where club_id=p_club and email=address and expires_at<=now();
  insert into public.club_manager_invites(club_id,email,created_by) values(p_club,address,auth.uid());
  return 'pending';
end $$;

-- Called at login and on session restore. A concurrent revocation locks the
-- same appointment. Reuse and duplicate claims cannot grant an extra role.
create function public.claim_club_management() returns integer
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  account uuid := auth.uid();
  address text;
  invite record;
  claimed integer := 0;
begin
  if account is null or public.site_owner() is true then return 0; end if;
  select lower(email) into address from auth.users where id=account;
  if public.club_verified_account(address) is distinct from account then return 0; end if;
  for invite in
    select i.id,i.club_id from public.club_manager_invites i join public.clubs c on c.id=i.club_id
    where i.email=address and i.expires_at>now() and not c.frozen order by c.id for update of i
  loop
    insert into public.club_managers(club_id,user_id) values(invite.club_id,account) on conflict do nothing;
    if found then claimed := claimed+1; end if;
    delete from public.club_manager_invites where id=invite.id;
  end loop;
  return claimed;
end $$;

create function public.admin_remove_club_manager(p_club bigint,p_user uuid,p_invite uuid) returns void
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if public.site_owner() is not true then raise insufficient_privilege; end if;
  if num_nonnulls(p_user,p_invite)<>1 then raise invalid_parameter_value; end if;
  if p_user is not null then
    delete from public.club_managers where club_id=p_club and user_id=p_user;
  else
    delete from public.club_manager_invites where club_id=p_club and id=p_invite;
  end if;
  if not found then raise serialization_failure; end if;
end $$;

revoke all on function public.admin_club_history(bigint,bigint),public.admin_clubs(),
  public.admin_save_club(bigint,text,text,text,jsonb),public.admin_freeze_club(bigint,boolean),
  public.admin_assign_club_manager(bigint,text),public.claim_club_management(),
  public.admin_remove_club_manager(bigint,uuid,uuid) from public,anon,authenticated;
grant execute on function public.admin_club_history(bigint,bigint),public.admin_clubs(),
  public.admin_save_club(bigint,text,text,text,jsonb),public.admin_freeze_club(bigint,boolean),
  public.admin_assign_club_manager(bigint,text),public.claim_club_management(),
  public.admin_remove_club_manager(bigint,uuid,uuid) to authenticated;
commit;
