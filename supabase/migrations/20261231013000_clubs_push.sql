-- Keep a manager's browser subscribed to their account. Each inbox item and
-- every dispatch is authorized separately for the club that owns its event.
begin;
set local lock_timeout = '5s';

-- Existing events, pending deliveries and browser checks belong to club 1.
-- Cron and the push worker have no selected club, so never infer an event's
-- club from their request headers.
alter table public.admin_alerts
  add column club_id bigint not null default 1 references public.clubs(id);
alter table public.admin_alerts alter column club_id drop default;
create index admin_alerts_club_inbox on public.admin_alerts(club_id,owner_id,created_at desc);
alter table public.admin_device_tests
  add column club_id bigint not null default 1 references public.clubs(id),
  drop constraint admin_device_tests_endpoint_key,
  add unique (club_id,endpoint);
alter table public.admin_device_tests alter column club_id drop default;

-- The caller here may be a player, cron or service_role. Check the actual
-- recipient, independently of the sender, at creation AND at worker claim.
create function public.club_push_recipient(p_club bigint,p_user uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from public.clubs c where c.id=p_club and not c.frozen and (
    exists(select from public.club_owners o where o.user_id=p_user)
    or exists(select from public.club_managers m where m.club_id=c.id and m.user_id=p_user)
  ))
$$;
revoke all on function public.club_push_recipient(bigint,uuid) from public,anon,authenticated,service_role;

-- A single guard for signups, cancellations, promotion, opening, reminders,
-- membership and pitch requests. Runs before league_combine_replacement.
-- Skipped rows cannot produce delivery tickets via INSERT ... RETURNING.
create function public.club_route_alert() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  source_club bigint;
begin
  if new.game_id is not null then
    select g.club_id into source_club from public.games g where g.id=new.game_id;
  elsif new.member_id is not null then
    select m.club_id into source_club from public.members m where m.id=new.member_id;
  elsif new.booking_id is not null then
    -- Approval for the shared pitch is reserved to the site owner.
    if not exists(select from public.club_owners where user_id=new.owner_id) then return null; end if;
    select r.club_id into source_club from public.registrations r where r.id=new.booking_id;
  else
    select p.club_id into source_club from public.players p where p.id=new.player_id;
  end if;
  if not public.club_push_recipient(source_club,new.owner_id) then return null; end if;
  new.club_id:=source_club;
  return new;
end $$;
revoke all on function public.club_route_alert() from public,anon,authenticated,service_role;
create trigger club_route_alert before insert on public.admin_alerts
  for each row execute function public.club_route_alert();

-- Keep direct reads, Realtime, the private inbox and read receipts in sync.
alter policy own_admin_alerts on public.admin_alerts using (
  owner_id=(select auth.uid()) and club_id=(select public.club_id()) and (select public.league_manager())
    and (booking_id is null or (select public.site_owner()))
);

create or replace function public.admin_alerts_read(p_ids uuid[]) returns void
language sql security definer set search_path='' as $$
  update public.admin_alerts set read_at=now()
  where owner_id=auth.uid() and club_id=public.club_id() and public.league_manager()
    and (booking_id is null or public.site_owner())
    and read_at is null and id=any(p_ids)
$$;

create or replace function public.admin_recent_alerts(p_id uuid default null)
returns table(id uuid,kind text,target_id uuid,name text,status text,game_date date,start_time text,created_at timestamptz,read_at timestamptz)
language sql stable security definer set search_path='' as $$
  select a.id,a.kind,coalesce(a.game_id,a.player_id,a.member_id,a.booking_id),
    case when a.kind='opening' then nullif(trim(g.title),'')
         when a.kind='replacement' then p.full_name||' ביטל · '||sub.full_name||' נכנס מהספסל'
         when a.kind='promotion' and prev.full_name is not null then p.full_name||' במקום '||prev.full_name
         else coalesce(p.full_name,m.full_name,r.team_name) end,
    case when a.kind in ('promotion','replacement') then case when q.confirmed_at is null then 'pending' else 'confirmed' end
         else coalesce(p.status,m.status,r.status) end,
    g.game_date,g.start_time,a.created_at,a.read_at
  from public.admin_alerts a
  left join public.players p on p.club_id=a.club_id and p.id=coalesce(a.activity_player_id,a.player_id)
  left join public.members m on m.club_id=a.club_id and m.id=a.member_id
  left join public.registrations r on r.club_id=a.club_id and r.id=a.booking_id
  left join public.games g on g.club_id=a.club_id and g.id=a.game_id
  left join public.league_promotions q on q.game_id=a.game_id and (q.id=a.promotion_id or
    (a.kind='promotion' and q.player_id=a.player_id))
  left join public.players sub on sub.club_id=a.club_id and sub.id=q.player_id
  left join public.players prev on prev.club_id=a.club_id and prev.id=q.replaced_id
  where a.owner_id=auth.uid() and a.club_id=public.club_id() and public.league_manager()
    and (a.booking_id is null or public.site_owner())
    and (p_id is null or a.id=p_id)
    and (a.kind not in ('confirmation_due','attendance_due') or public.league_checkin_due(g,a.kind))
    and (a.kind<>'promotion' or (q.id is not null and public.league_bench_live(g)))
  order by a.created_at desc,a.id desc limit 60
$$;

-- This older trigger inserts one row at a time. Only iterate over eligible
-- recipients so an unrelated manager cannot get an empty dispatch ticket.
create or replace function public.league_notify_registration() returns trigger
 language plpgsql security definer set search_path='' as $$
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
 for manager in select user_id from public.league_rating_admins
   where public.club_push_recipient(new.club_id,user_id) loop
   if tg_table_name='game_signups' and manager=auth.uid() then continue; end if;
   insert into public.admin_alerts(owner_id,kind,member_id,booking_id,player_id,game_id)
    values(manager,tg_argv[0],member,booking,player,game) returning id into alert;
   if found and exists(select 1 from public.admin_push_devices where owner_id=manager) then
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

-- An account opts this device in once. A historical league_rating_admins row
-- may remain after a revocation. Only current roles authorize subscriptions,
-- diagnostics or delivery, even if a ticket was already queued.
create or replace function public.admin_push_key() returns text
language sql stable security definer set search_path='' as $$
  select public.league_reminder_key() where public.league_manager()
$$;

create or replace function public.admin_push_enabled(p_endpoint text) returns boolean
language sql stable security definer set search_path='' as $$
  select public.league_manager() and exists(
    select from public.admin_push_devices where owner_id=auth.uid() and endpoint=p_endpoint
  )
$$;

create or replace function public.admin_push_subscribe(p_subscription jsonb) returns boolean
 language plpgsql security definer set search_path='' as $$
declare dest text:=p_subscription->>'endpoint'; owner uuid:=auth.uid();
begin
 if public.league_manager() is not true then raise exception 'למנהלים בלבד'; end if;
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

-- The delayed test must use a game in the club where it was requested, even
-- when another club plays sooner or the user switches clubs in the meantime.
create or replace function public.admin_device_test_status(p_endpoint text) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',t.id,'due_at',t.due_at,'state',
    case when t.shown then 'shown' when t.shown is false then 'blocked'
         when t.accepted is false then 'failed'
         when statement_timestamp()>t.due_at+interval '2 minutes' then 'expired'
         when t.accepted then 'accepted' when t.queued_at is not null then 'sending'
         else 'scheduled' end)
  from public.admin_device_tests t join public.admin_push_devices d using(endpoint,owner_id)
  where t.owner_id=auth.uid() and t.endpoint=p_endpoint and t.club_id=public.club_id() and public.league_manager()
$$;
create or replace function public.admin_device_test(p_endpoint text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  manager uuid:=auth.uid();
  cid bigint:=public.club_id();
begin
  if not public.club_push_recipient(cid,manager) then raise insufficient_privilege; end if;
  perform 1 from public.admin_push_devices where owner_id=manager and endpoint=p_endpoint for update;
  if not found then raise exception 'המכשיר לא רשום להתראות' using errcode='42501'; end if;
  -- Deduplicate double taps and interrupted requests, including across tabs.
  delete from public.admin_device_tests where club_id=cid and endpoint=p_endpoint and
    (owner_id<>manager or shown is not null or accepted is false or due_at<now()-interval '2 minutes');
  insert into public.admin_device_tests(club_id,owner_id,endpoint) values(cid,manager,p_endpoint)
    on conflict(club_id,endpoint) do nothing;
  return public.admin_device_test_status(p_endpoint);
end $$;

create or replace function public.admin_device_test_claim(p_token uuid)
returns table(id uuid,kind text,subscription jsonb,receipt uuid)
language plpgsql security definer set search_path='' as $$
declare
  item public.admin_device_tests%rowtype;
  fixture uuid;
begin
  update public.admin_device_tests t set claimed_at=clock_timestamp(),token=null,receipt=gen_random_uuid()
    where t.token=p_token and t.claimed_at is null and t.queued_at>statement_timestamp()-interval '1 minute'
      and t.due_at>statement_timestamp()-interval '2 minutes'
    returning t.* into item;
  if not found then return; end if;
  select d.subscription into subscription from public.admin_push_devices d
    where d.owner_id=item.owner_id and d.endpoint=item.endpoint
      and public.club_push_recipient(item.club_id,item.owner_id);
  select g.id into fixture from public.games g where g.club_id=item.club_id and public.league_bench_live(g)
    order by g.game_date,g.start_time limit 1;
  if subscription is null or fixture is null then
    update public.admin_device_tests t set accepted=false where t.id=item.id;
    return;
  end if;
  id:=item.id; kind:='promotion_test'; receipt:=item.receipt;
  insert into public.admin_alerts(id,owner_id,kind,game_id) values(item.id,item.owner_id,'promotion_test',fixture);
  if found then return next; end if;
end $$;

-- All phone-based reminder and promotion RPCs resolve an approved player
-- within the selected active club. Existing game subscriptions remain keyed
-- by game UUID and endpoint. They cannot be queried or removed from elsewhere.
create or replace function public.league_bench_player(p_phone text) returns uuid
language sql stable security definer set search_path='' as $$
  select p.id from public.players p join public.clubs c on c.id=p.club_id and not c.frozen
  where public.club_access() and p.club_id=public.club_id() and p.status='approved'
    and p.phone=public.yfl_norm_phone(p_phone)
    and nullif(trim(p_phone),'') is not null
$$;

create or replace function public.admin_game_promotions(p_game uuid)
returns table(id uuid,player_id uuid,full_name text,phone text,confirmed boolean)
language plpgsql stable security definer set search_path='' as $$
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  return query
    select q.id,q.player_id,p.full_name::text,p.phone::text,q.confirmed_at is not null
      from public.league_promotions q join public.games g on g.id=q.game_id
      join public.players p on p.id=q.player_id and p.status='approved'
      where q.game_id=p_game and g.club_id=public.club_id() and p.club_id=g.club_id and public.league_bench_live(g)
      order by (q.confirmed_at is not null),q.created_at,q.id;
end $$;

create or replace function public.league_reminder_enabled(p_game uuid,p_endpoint text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(
    select from public.league_game_reminders r
    join public.games g on g.id=r.game_id join public.clubs c on c.id=g.club_id
    where r.game_id=p_game and r.endpoint=p_endpoint and g.club_id=public.club_id()
      and public.club_access() and not c.frozen
  )
$$;

create or replace function public.league_reminder_cancel(p_game uuid,p_endpoint text) returns boolean
language sql security definer set search_path='' as $$
  delete from public.league_game_reminders r using public.games g,public.clubs c
    where r.game_id=p_game and r.endpoint=p_endpoint and g.id=r.game_id and g.club_id=public.club_id()
      and public.club_access() and c.id=g.club_id and not c.frozen;
  select true
$$;

create or replace function public.league_reminder_subscribe(p_game uuid, p_subscription jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  dest text := p_subscription ->> 'endpoint';
  secret text := p_subscription #>> '{keys,auth}';
  client_key text := p_subscription #>> '{keys,p256dh}';
begin
  if dest is null or octet_length(dest) > 2048 or
     dest !~ '^https://(fcm[.]googleapis[.]com|([a-z0-9-]+[.])*updates[.]push[.]services[.]mozilla[.]com|([a-z0-9-]+[.])*push[.]apple[.]com|([a-z0-9-]+[.])+notify[.]windows[.]com)/[^[:space:]#]+$' then
    raise exception 'כתובת התראות לא נתמכת' using errcode = '22023';
  end if;
  if jsonb_typeof(p_subscription #> '{keys,auth}') is distinct from 'string' or
     jsonb_typeof(p_subscription #> '{keys,p256dh}') is distinct from 'string' or
     secret !~ '^[A-Za-z0-9_-]{22}$' or client_key !~ '^[A-Za-z0-9_-]{87}$' then
    raise exception 'פרטי המכשיר לא תקינים' using errcode = '22023';
  end if;

  perform 1 from public.games g
    where g.id=p_game and g.club_id=public.club_id() and public.club_access()
      and exists(select from public.clubs c where c.id=g.club_id and not c.frozen)
      and g.status = 'open' and not g.cancelled and not g.series_paused
      and g.opens_at > statement_timestamp()
      and g.opens_at < ((g.game_date + g.start_time::time) at time zone 'Asia/Jerusalem')
    for share;
  if not found then
    raise exception 'אין פתיחת הרשמה עתידית למשחק הזה' using errcode = '22023';
  end if;
  insert into public.league_game_reminders(game_id,endpoint,subscription)
  values (p_game, dest, jsonb_build_object('endpoint',dest,
    'keys',jsonb_build_object('auth',secret,'p256dh',client_key)))
  on conflict (game_id,endpoint) do update
    set subscription = excluded.subscription, token = null, queued_at = null;
  return true;
end;
$$;

create or replace function public.league_reminder_due(g public.games) returns boolean
language sql stable set search_path = '' as $$
  select exists(select from public.clubs c where c.id=g.club_id and not c.frozen)
    and g.status = 'open' and not g.cancelled and not g.series_paused
    and (g.opens_at is null or g.opens_at <= statement_timestamp())
    and g.game_date + g.start_time::time > (statement_timestamp() at time zone 'Asia/Jerusalem')
$$;

-- Unlike one-game reminders, reporting is a persistent browser opt-in.
-- Selecting a player in another club must not replace the original device.
alter table public.league_report_devices
  add column club_id bigint not null default 1 references public.clubs(id),
  drop constraint league_report_devices_endpoint_key,
  drop constraint league_report_devices_player_id_fkey,
  add foreign key(club_id,player_id) references public.players(club_id,id) on delete cascade,
  add unique(club_id,endpoint);
alter table public.league_report_devices alter column club_id drop default;
create index league_report_endpoint on public.league_report_devices(endpoint);

-- Only the account that enrolled the browser can check if it is safe to
-- unsubscribe locally on logout. A browser may still have personal reminders
-- in a different club. Return no details identifying any club or player.
create or replace function public.league_reminders_active(p_endpoint text) returns boolean
language sql stable security definer set search_path='' as $$
  select case when public.league_manager() and exists(
    select from public.admin_push_devices where owner_id=auth.uid() and endpoint=p_endpoint
  ) then
    exists(select from public.league_game_reminders where endpoint=p_endpoint)
    or exists(select from public.league_bench_devices where endpoint=p_endpoint)
    or exists(select from public.league_report_devices where endpoint=p_endpoint)
  else null end
$$;
revoke all on function public.league_reminders_active(text) from public,anon;

create or replace function public.league_report_subscribe(p_phone text,p_subscription jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare
  dest text:=p_subscription->>'endpoint';
  secret text:=p_subscription#>>'{keys,auth}';
  client_key text:=p_subscription#>>'{keys,p256dh}';
  pid uuid:=public.league_bench_player(p_phone);
begin
  if pid is null then raise exception 'יש לבחור שחקן מאושר' using errcode='42501'; end if;
  if dest is null or octet_length(dest)>2048 or
     dest !~ '^https://(fcm[.]googleapis[.]com|([a-z0-9-]+[.])*updates[.]push[.]services[.]mozilla[.]com|([a-z0-9-]+[.])*push[.]apple[.]com|([a-z0-9-]+[.])+notify[.]windows[.]com)/[^[:space:]#]+$' or
     jsonb_typeof(p_subscription#>'{keys,auth}') is distinct from 'string' or
     jsonb_typeof(p_subscription#>'{keys,p256dh}') is distinct from 'string' or
     secret !~ '^[A-Za-z0-9_-]{22}$' or client_key !~ '^[A-Za-z0-9_-]{87}$' then
    raise exception 'פרטי המכשיר לא תקינים' using errcode='22023';
  end if;
  -- Refreshing the same browser preserves the original opt-in time. Switching
  -- the player resets it so earlier matches can never reach the new player.
  insert into public.league_report_devices as d(club_id,player_id,endpoint,subscription)
    values(public.club_id(),pid,dest,jsonb_build_object('endpoint',dest,
      'keys',jsonb_build_object('auth',secret,'p256dh',client_key)))
    on conflict(club_id,endpoint) do update set
      player_id=excluded.player_id,subscription=excluded.subscription,
      enabled_at=case when d.player_id=excluded.player_id then d.enabled_at else excluded.enabled_at end;
  return true;
end $$;

create or replace view public.league_report_due with (security_invoker=true) as
select g.id as game_id,d.id as device_id,b.deadline-interval '24 hours' as scheduled_end
from public.games g join public.clubs c on c.id=g.club_id and not c.frozen
cross join lateral (select upper(public.league_report_window(g)) as deadline) b
cross join lateral public.league_attendance_roster(g.id) r
join public.league_report_devices d on d.player_id=r.player_id and d.club_id=g.club_id
where g.game_date between (statement_timestamp() at time zone 'Asia/Jerusalem')::date-3
                       and (statement_timestamp() at time zone 'Asia/Jerusalem')::date
  and not g.cancelled and not g.series_paused
  and d.enabled_at<b.deadline-interval '24 hours'
  and statement_timestamp()>=b.deadline-interval '24 hours' and statement_timestamp()<b.deadline
  and (r.attendance='present' or (r.place=0 and r.attendance is null))
  and not exists(select 1 from public.league_match_reports m
                  where m.game_id=g.id and m.player_id=r.player_id);

-- Keep all single-use and timing checks in the existing delivery chain.
-- admin_push_claim handles report pushes via league_report_due, then calls
-- this private helper for manager, opening and bench notifications.
create or replace function public.league_push_claim_base(p_token uuid)
returns table(id uuid,kind text,subscription jsonb)
language sql security definer set search_path='' as $$
  with claimed as (
    delete from public.admin_push_tokens
      where token=p_token and created_at>now()-interval '10 minutes' returning alert_id
  ), reminders as (
    delete from public.league_game_reminders r using public.games g
      where r.token=p_token and r.queued_at>statement_timestamp()-interval '2 minutes'
        and g.id=r.game_id and public.league_reminder_due(g)
      returning r.game_id,r.subscription
  ), promoted as (
    delete from public.league_bench_devices b using public.league_promotions q,public.games g
      where b.token=p_token and b.queued_at>statement_timestamp()-interval '2 minutes'
        and q.game_id=b.game_id and q.player_id=b.player_id and q.confirmed_at is null
        and q.created_at>statement_timestamp()-interval '10 minutes'
        and g.id=b.game_id and public.league_bench_live(g)
        and exists(select from public.clubs c where c.id=g.club_id and not c.frozen)
      returning b.game_id,b.subscription
  )
  select a.id,a.kind,d.subscription from claimed c
    join public.admin_alerts a on a.id=c.alert_id
    join public.admin_push_devices d on d.owner_id=a.owner_id where a.read_at is null
    and public.club_push_recipient(a.club_id,a.owner_id)
    and (a.booking_id is null or exists(select from public.club_owners o where o.user_id=a.owner_id))
    and (a.kind not in ('confirmation_due','attendance_due') or exists (
      select 1 from public.games g where g.id=a.game_id and public.league_checkin_due(g,a.kind)
    ))
    and (a.activity_player_id is null or exists (
      select 1 from public.games g where g.id=a.game_id and public.league_bench_live(g)
    ))
    and (a.kind<>'opening' or exists (
      select 1 from public.games g where g.id=a.game_id and public.league_reminder_due(g)
    ))
    and (a.kind<>'promotion' or exists (
      select 1 from public.league_promotions q join public.games g on g.id=q.game_id
       where q.game_id=a.game_id and q.player_id=a.player_id and q.confirmed_at is null and public.league_bench_live(g)
    ))
  union all select r.game_id,'reminder'::text,r.subscription from reminders r
  union all select b.game_id,'bench'::text,b.subscription from promoted b
$$;
revoke all on function public.league_push_claim_base(uuid) from public,anon,authenticated,service_role;

notify pgrst,'reload schema';
commit;
