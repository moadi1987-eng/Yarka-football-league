-- Public game invitations use browser subscriptions independent of the manager inbox.
begin;
set local lock_timeout = '5s';

-- Keep a single outstanding ticket on each reminder. Deleting the reminder also
-- invalidates its ticket, including when a game or subscription is removed.
create table public.league_game_reminders (
  game_id uuid references public.games(id) on delete cascade,
  endpoint text not null,
  subscription jsonb not null,
  token uuid unique,
  queued_at timestamptz,
  primary key (game_id,endpoint),
  check ((token is null) = (queued_at is null))
);
create index league_reminders_endpoint on public.league_game_reminders(endpoint);
alter table public.league_game_reminders enable row level security;
revoke all on public.league_game_reminders from public, anon, authenticated;

-- Both notification types use the same service worker and VAPID public key.
create function public.league_reminder_key() returns text
language sql immutable set search_path = '' as $$
  select 'BP_dvqiNNA0BHfJKQknf2wB6m33POG9KBv2CGfDRtgNH09MX-hk0km8BUIP80w74Zsp-TSwXRV1MBanxUB6g4gc'::text
$$;
create or replace function public.admin_push_key() returns text
language sql stable security definer set search_path = '' as $$
  select public.league_reminder_key() from public.league_rating_admins where user_id = auth.uid()
$$;

create function public.league_reminder_enabled(p_game uuid, p_endpoint text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.league_game_reminders where game_id = p_game and endpoint = p_endpoint)
$$;

create function public.league_reminders_active(p_endpoint text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.league_game_reminders where endpoint = p_endpoint)
$$;

create function public.league_reminder_cancel(p_game uuid, p_endpoint text) returns boolean
language sql security definer set search_path = '' as $$
  delete from public.league_game_reminders where game_id = p_game and endpoint = p_endpoint;
  select true
$$;

create function public.league_reminder_subscribe(p_game uuid, p_subscription jsonb) returns boolean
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
    where g.id = p_game and g.status = 'open' and not g.cancelled and not g.series_paused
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
revoke all on function public.league_reminder_key(), public.league_reminder_enabled(uuid,text),
  public.league_reminders_active(text), public.league_reminder_cancel(uuid,text),
  public.league_reminder_subscribe(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.league_reminder_key(), public.league_reminder_enabled(uuid,text),
  public.league_reminders_active(text), public.league_reminder_cancel(uuid,text),
  public.league_reminder_subscribe(uuid,jsonb) to anon, authenticated;

-- Recheck the current schedule at both queue and claim time. Removing the
-- opening time on an open game makes registration available immediately.
create function public.league_reminder_due(g public.games) returns boolean
language sql stable set search_path = '' as $$
  select g.status = 'open' and not g.cancelled and not g.series_paused
    and (g.opens_at is null or g.opens_at <= statement_timestamp())
    and g.game_date + g.start_time::time > (statement_timestamp() at time zone 'Asia/Jerusalem')
$$;
revoke all on function public.league_reminder_due(public.games) from public, anon, authenticated;

create function public.league_dispatch_reminders() returns void
language plpgsql security definer set search_path = '' as $$
declare
  pending record;
  ticket uuid;
begin
  delete from public.league_game_reminders r using public.games g
    where g.id = r.game_id and (g.cancelled or
      g.game_date + g.start_time::time <= (statement_timestamp() at time zone 'Asia/Jerusalem'));

  -- A worker which never claimed the ticket gets a new one after two minutes.
  -- Row locks let overlapping runs make progress without dispatching duplicates.
  for pending in
    select r.game_id, r.endpoint from public.league_game_reminders r
    join public.games g on g.id = r.game_id
    where public.league_reminder_due(g)
      and (r.queued_at is null or r.queued_at <= statement_timestamp() - interval '2 minutes')
    order by r.queued_at nulls first, g.opens_at, r.game_id, r.endpoint
    limit 200 for update of r skip locked
  loop
    begin
      update public.league_game_reminders set token = gen_random_uuid(), queued_at = clock_timestamp()
        where game_id = pending.game_id and endpoint = pending.endpoint returning token into ticket;
      perform net.http_post(
        url := 'https://xbrrxdxxfsmxllgtnoep.supabase.co/functions/v1/league-admin-push',
        body := jsonb_build_object('token',ticket),
        headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 20000);
    exception when others then
      -- The per-device transaction rolls back its ticket, ready for the next run.
      raise warning 'Game reminder queue unavailable (SQLSTATE %)', sqlstate;
    end;
  end loop;
end;
$$;
revoke all on function public.league_dispatch_reminders() from public, anon, authenticated;

-- Keep admin fan-out and unread checks intact. A successful reminder claim
-- consumes only that game's single browser subscription, even under retries.
create or replace function public.admin_push_claim(p_token uuid)
returns table(id uuid, kind text, subscription jsonb)
language sql security definer set search_path = '' as $$
  with claimed as (
    delete from public.admin_push_tokens
      where token = p_token and created_at > now() - interval '10 minutes' returning alert_id
  ), reminders as (
    delete from public.league_game_reminders r using public.games g
      where r.token = p_token and r.queued_at > statement_timestamp() - interval '2 minutes'
        and g.id = r.game_id and public.league_reminder_due(g)
      returning r.game_id, r.subscription
  )
  select a.id, a.kind, d.subscription from claimed c
    join public.admin_alerts a on a.id = c.alert_id
    join public.admin_push_devices d on d.owner_id = a.owner_id where a.read_at is null
  union all
  select r.game_id, 'reminder'::text, r.subscription from reminders r
$$;

create or replace function public.admin_push_expire(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.admin_push_devices where endpoint = p_endpoint;
  delete from public.league_game_reminders where endpoint = p_endpoint
$$;
revoke all on function public.admin_push_claim(uuid), public.admin_push_expire(text) from public, anon, authenticated;
grant execute on function public.admin_push_claim(uuid), public.admin_push_expire(text) to service_role;

select cron.schedule('yarka-game-reminders', '* * * * *', 'select public.league_dispatch_reminders()');
notify pgrst, 'reload schema';
commit;
