-- Private inbox. Do not duplicate names, phone numbers or other profile data.
begin;
set local lock_timeout='5s';
create extension if not exists pg_net with schema extensions;
create table public.admin_alerts (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null references public.league_rating_admins(user_id) on delete cascade,
 kind text not null check (kind in ('member','booking','player','signup')),
 member_id uuid references public.members(id) on delete cascade,
 booking_id uuid references public.registrations(id) on delete cascade,
 player_id uuid references public.players(id) on delete cascade,
 game_id uuid,
 foreign key(game_id,player_id) references public.game_signups(game_id,player_id) on delete cascade,
 created_at timestamptz not null default clock_timestamp(),
 read_at timestamptz
);
create index admin_alerts_owner_time on public.admin_alerts(owner_id,created_at desc);
alter table public.admin_alerts enable row level security;
revoke all on public.admin_alerts from public,anon,authenticated;
grant select on public.admin_alerts to authenticated;
create policy own_admin_alerts on public.admin_alerts for select to authenticated using(owner_id=(select auth.uid()));
alter publication supabase_realtime add table public.admin_alerts;

create function public.admin_recent_alerts(p_id uuid default null)
 returns table(id uuid,kind text,target_id uuid,name text,status text,game_date date,start_time text,created_at timestamptz,read_at timestamptz)
 language sql stable security definer set search_path=public,pg_temp as $$
 select a.id,a.kind,coalesce(a.game_id,a.player_id,a.member_id,a.booking_id),
   coalesce(p.full_name,m.full_name,r.team_name),coalesce(p.status,m.status,r.status),
   g.game_date,g.start_time,a.created_at,a.read_at
 from public.admin_alerts a
 left join public.players p on p.id=a.player_id
 left join public.members m on m.id=a.member_id
 left join public.registrations r on r.id=a.booking_id
 left join public.games g on g.id=a.game_id
 where a.owner_id=auth.uid() and (p_id is null or a.id=p_id)
 order by a.created_at desc,a.id desc limit 60
$$;
create function public.admin_alerts_read(p_ids uuid[]) returns void
 language sql security definer set search_path=public,pg_temp as $$
 update public.admin_alerts set read_at=now()
 where owner_id=auth.uid() and read_at is null and id=any(p_ids)
$$;

-- Web Push is optional. Only the authenticated owner can enroll a browser.
create table public.admin_push_devices (
 endpoint text primary key,
 owner_id uuid not null references public.league_rating_admins(user_id) on delete cascade,
 subscription jsonb not null
);
create table public.admin_push_tokens (
 token uuid primary key default gen_random_uuid(),
 alert_id uuid not null unique references public.admin_alerts(id) on delete cascade,
 created_at timestamptz not null default now()
);
alter table public.admin_push_devices enable row level security;
alter table public.admin_push_tokens enable row level security;
revoke all on public.admin_push_devices, public.admin_push_tokens from public,anon,authenticated;
create function public.admin_push_key() returns text
 language sql stable security definer set search_path=public,pg_temp as $$
 select 'BP_dvqiNNA0BHfJKQknf2wB6m33POG9KBv2CGfDRtgNH09MX-hk0km8BUIP80w74Zsp-TSwXRV1MBanxUB6g4gc'::text from public.league_rating_admins where user_id=auth.uid()
$$;
create function public.admin_push_enabled(p_endpoint text) returns boolean
 language sql stable security definer set search_path=public,pg_temp as $$
 select exists(select 1 from public.admin_push_devices where owner_id=auth.uid() and endpoint=p_endpoint)
$$;
create function public.admin_push_subscribe(p_subscription jsonb) returns boolean
 language plpgsql security definer set search_path=public,pg_temp as $$
declare dest text:=p_subscription->>'endpoint'; owner uuid:=auth.uid();
begin
 if not exists(select 1 from public.league_rating_admins where user_id=owner) then raise exception 'למנהלים בלבד'; end if;
 if dest is null or length(dest)>2048 or dest !~ '^https://(fcm[.]googleapis[.]com|([a-z0-9-]+[.])*updates[.]push[.]services[.]mozilla[.]com|([a-z0-9-]+[.])*push[.]apple[.]com|([a-z0-9-]+[.])+notify[.]windows[.]com)/[^[:space:]]+$' then
   raise exception 'כתובת התראות לא נתמכת';
 end if;
 if coalesce(p_subscription#>>'{keys,auth}','') !~ '^[A-Za-z0-9_-]{22}$' or
    coalesce(p_subscription#>>'{keys,p256dh}','') !~ '^[A-Za-z0-9_-]{87}$' then
   raise exception 'פרטי המכשיר לא תקינים';
 end if;
 insert into public.admin_push_devices(endpoint,owner_id,subscription)
 values(dest,owner,jsonb_build_object('endpoint',dest,'keys',jsonb_build_object('auth',p_subscription#>>'{keys,auth}','p256dh',p_subscription#>>'{keys,p256dh}')))
 on conflict(endpoint) do update set subscription=excluded.subscription where admin_push_devices.owner_id=excluded.owner_id;
 return found;
end $$;
create function public.admin_push_unsubscribe(p_endpoint text) returns void
 language sql security definer set search_path=public,pg_temp as $$
 delete from public.admin_push_devices where owner_id=auth.uid() and endpoint=p_endpoint
$$;
revoke execute on function public.admin_recent_alerts(uuid),public.admin_alerts_read(uuid[]),public.admin_push_key(),
 public.admin_push_enabled(text),public.admin_push_subscribe(jsonb),public.admin_push_unsubscribe(text) from public,anon;
grant execute on function public.admin_recent_alerts(uuid),public.admin_alerts_read(uuid[]),public.admin_push_key(),
 public.admin_push_enabled(text),public.admin_push_subscribe(jsonb),public.admin_push_unsubscribe(text) to authenticated;

-- The edge worker can only claim a fresh, single-use dispatch token. No device
-- identifiers, credentials or player data appear in the webhook request.
create function public.admin_push_claim(p_token uuid) returns table(id uuid,kind text,subscription jsonb)
 language sql security definer set search_path=public,pg_temp as $$
 with claimed as (
   delete from public.admin_push_tokens where token=p_token and created_at>now()-interval '10 minutes' returning alert_id
 )
 select a.id,a.kind,d.subscription from claimed c join public.admin_alerts a on a.id=c.alert_id
 join public.admin_push_devices d on d.owner_id=a.owner_id where a.read_at is null
$$;
create function public.admin_push_expire(p_endpoint text) returns void
 language sql security definer set search_path=public,pg_temp as $$
 delete from public.admin_push_devices where endpoint=p_endpoint
$$;
revoke all on function public.admin_push_claim(uuid),public.admin_push_expire(text) from public,anon,authenticated;
grant execute on function public.admin_push_claim(uuid),public.admin_push_expire(text) to service_role;

create function public.league_notify_registration() returns trigger
 language plpgsql security definer set search_path=public,pg_temp as $$
declare manager uuid; alert uuid; ticket uuid; member uuid; booking uuid; player uuid; game uuid;
begin
 case tg_table_name
   when 'members' then member:=new.id;
   when 'players' then player:=new.id;
   when 'registrations' then
     if new.game_id is not null or new.status<>'pending' then return new; end if;
     booking:=new.id;
   when 'game_signups' then game:=new.game_id;player:=new.player_id;
 end case;
 delete from public.admin_alerts where created_at<now()-interval '30 days';
 delete from public.admin_push_tokens where created_at<now()-interval '10 minutes';
 for manager in select user_id from public.league_rating_admins loop
   if tg_table_name='game_signups' and manager=auth.uid() then continue; end if;
   insert into public.admin_alerts(owner_id,kind,member_id,booking_id,player_id,game_id)
    values(manager,tg_argv[0],member,booking,player,game) returning id into alert;
   if exists(select 1 from public.admin_push_devices where owner_id=manager) then
    begin
     insert into public.admin_push_tokens(alert_id) values(alert) returning token into ticket;
     perform net.http_post(url:='https://xbrrxdxxfsmxllgtnoep.supabase.co/functions/v1/league-admin-push',
       body:=jsonb_build_object('token',ticket),headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=20000);
    exception when others then
     raise warning 'Device alert unavailable (SQLSTATE %)',sqlstate;
    end;
   end if;
 end loop;
 return new;
exception when others then
 -- A notification outage must not stop someone from registering.
 raise warning 'Registration alert unavailable (SQLSTATE %)',sqlstate;
 return new;
end $$;
revoke all on function public.league_notify_registration() from public,anon,authenticated;
create trigger league_member_alert after insert on public.members for each row execute function public.league_notify_registration('member');
create trigger league_player_alert after insert on public.players for each row execute function public.league_notify_registration('player');
create trigger league_booking_alert after insert on public.registrations for each row execute function public.league_notify_registration('booking');
create trigger league_signup_alert after insert on public.game_signups for each row execute function public.league_notify_registration('signup');
notify pgrst,'reload schema';
commit;
