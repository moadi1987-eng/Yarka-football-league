-- A separate, persistent opt-in for this browser. The one-game opening and
-- bench subscriptions neither grant nor revoke consent for reporting reminders.
begin;
set local lock_timeout='5s';

create table public.league_report_devices (
  id uuid primary key default gen_random_uuid(),
  player_id uuid not null references public.players(id) on delete cascade,
  endpoint text unique not null,
  subscription jsonb not null,
  enabled_at timestamptz not null default statement_timestamp()
);
create index league_report_devices_player on public.league_report_devices(player_id);
create table public.league_report_pushes (
  game_id uuid references public.games(id) on delete cascade,
  device_id uuid references public.league_report_devices(id) on delete cascade,
  scheduled_end timestamptz not null,
  token uuid unique,
  queued_at timestamptz not null,
  claimed_at timestamptz,
  primary key (game_id,device_id),
  check ((token is null)=(claimed_at is not null))
);
create index league_report_push_device on public.league_report_pushes(device_id);
create index league_report_push_waiting on public.league_report_pushes(game_id,device_id) where claimed_at is null;
alter table public.league_report_devices enable row level security;
alter table public.league_report_pushes enable row level security;
revoke all on public.league_report_devices,public.league_report_pushes from public,anon,authenticated,service_role;

create function public.league_report_subscribed(p_phone text,p_endpoint text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.league_report_devices
    where endpoint=p_endpoint and player_id=public.league_bench_player(p_phone))
$$;

create function public.league_report_unsubscribe(p_phone text,p_endpoint text) returns boolean
language sql security definer set search_path='' as $$
  delete from public.league_report_devices where endpoint=p_endpoint
    and player_id=public.league_bench_player(p_phone);
  select true
$$;

create function public.league_report_subscribe(p_phone text,p_subscription jsonb) returns boolean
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
  insert into public.league_report_devices as d(player_id,endpoint,subscription)
    values(pid,dest,jsonb_build_object('endpoint',dest,
      'keys',jsonb_build_object('auth',secret,'p256dh',client_key)))
    on conflict(endpoint) do update set
      player_id=excluded.player_id,subscription=excluded.subscription,
      enabled_at=case when d.player_id=excluded.player_id then d.enabled_at else excluded.enabled_at end;
  return true;
end $$;
revoke all on function public.league_report_subscribed(text,text),public.league_report_unsubscribe(text,text),
  public.league_report_subscribe(text,jsonb) from public,anon,authenticated;
grant execute on function public.league_report_subscribed(text,text),public.league_report_unsubscribe(text,text),
  public.league_report_subscribe(text,jsonb) to anon,authenticated;

-- The same browser endpoint may also serve the manager, bench and opening
-- reminders. Turning one feature off must leave the others working.
create or replace function public.league_reminders_active(p_endpoint text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.league_game_reminders where endpoint=p_endpoint)
    or exists(select 1 from public.league_bench_devices where endpoint=p_endpoint)
    or exists(select 1 from public.league_report_devices where endpoint=p_endpoint)
$$;
create or replace function public.admin_push_expire(p_endpoint text) returns void
language sql security definer set search_path='' as $$
  delete from public.admin_push_devices where endpoint=p_endpoint;
  delete from public.league_game_reminders where endpoint=p_endpoint;
  delete from public.league_bench_devices where endpoint=p_endpoint;
  delete from public.league_report_devices where endpoint=p_endpoint
$$;

-- Read the live roster at enqueue AND claim. A waiting substitute counts
-- only with explicit attendance. A pending report already satisfies the task.
create view public.league_report_due with (security_invoker=true) as
select g.id as game_id,d.id as device_id,b.deadline-interval '24 hours' as scheduled_end
from public.games g
cross join lateral (select upper(public.league_report_window(g)) as deadline) b
cross join lateral public.league_attendance_roster(g.id) r
join public.league_report_devices d on d.player_id=r.player_id
where g.game_date between (statement_timestamp() at time zone 'Asia/Jerusalem')::date-3
                       and (statement_timestamp() at time zone 'Asia/Jerusalem')::date
  and not g.cancelled and not g.series_paused
  and d.enabled_at<b.deadline-interval '24 hours'
  and statement_timestamp()>=b.deadline-interval '24 hours' and statement_timestamp()<b.deadline
  and (r.attendance='present' or (r.place=0 and r.attendance is null))
  and not exists(select 1 from public.league_match_reports m
                  where m.game_id=g.id and m.player_id=r.player_id);
revoke all on public.league_report_due from public,anon,authenticated,service_role;

create function public.league_dispatch_report_reminders() returns void
language plpgsql security definer set search_path='' as $$
declare
  pending record;
  ticket uuid;
begin
  -- Drop obsolete tickets even if a schedule correction moved the deadline
  -- into the past. Keep completed rows so later schedule edits cannot replay.
  delete from public.league_report_pushes q where q.claimed_at is null and not exists(
    select 1 from public.league_report_due d where d.game_id=q.game_id and d.device_id=q.device_id
      and d.scheduled_end=q.scheduled_end
  );
  for pending in
    select d.* from public.league_report_due d
    left join public.league_report_pushes q using(game_id,device_id)
    where q.claimed_at is null and (q.queued_at is null
      or q.queued_at<=statement_timestamp()-interval '2 minutes'
      or q.scheduled_end<>d.scheduled_end)
    order by d.scheduled_end,d.game_id,d.device_id limit 200
  loop
    begin
      -- Overlapping jobs can both read a due browser. Only the first to
      -- acquire the unique row may issue a fresh, short-lived ticket.
      insert into public.league_report_pushes as q(game_id,device_id,scheduled_end,token,queued_at)
      values(pending.game_id,pending.device_id,pending.scheduled_end,gen_random_uuid(),clock_timestamp())
      on conflict(game_id,device_id) do update set
        scheduled_end=excluded.scheduled_end,token=excluded.token,queued_at=excluded.queued_at
      where q.claimed_at is null and (q.queued_at<=statement_timestamp()-interval '2 minutes'
        or q.scheduled_end<>excluded.scheduled_end)
      returning token into ticket;
      if found then
        perform net.http_post(url:='https://xbrrxdxxfsmxllgtnoep.supabase.co/functions/v1/league-admin-push',
          body:=jsonb_build_object('token',ticket),headers:='{"Content-Type":"application/json"}'::jsonb,
          timeout_milliseconds:=20000);
      end if;
    exception when others then
      raise warning 'Report reminder delayed (SQLSTATE %)',sqlstate;
    end;
  end loop;
end $$;
revoke all on function public.league_dispatch_report_reminders() from public,anon,authenticated,service_role;

-- Keep the existing manager, promotion and opening claim checks together.
-- Retain a claim marker for the lifetime of the match/device, never a name
-- or phone number. The payload carries only the game id and notification kind.
alter function public.admin_push_claim(uuid) rename to league_push_claim_base;
revoke all on function public.league_push_claim_base(uuid) from public,anon,authenticated,service_role;
create function public.admin_push_claim(p_token uuid)
returns table(id uuid,kind text,subscription jsonb)
language sql security definer set search_path='' as $$
  with claimed as (
    update public.league_report_pushes q set token=null,claimed_at=clock_timestamp()
    from public.league_report_due due
    where q.token=p_token and q.queued_at>statement_timestamp()-interval '2 minutes'
      and due.game_id=q.game_id and due.device_id=q.device_id and due.scheduled_end=q.scheduled_end
    returning q.game_id,q.device_id
  )
  select * from public.league_push_claim_base(p_token)
  union all
  select c.game_id,'report'::text,d.subscription
  from claimed c join public.league_report_devices d on d.id=c.device_id
$$;
revoke all on function public.admin_push_claim(uuid),public.admin_push_expire(text) from public,anon,authenticated;
grant execute on function public.admin_push_claim(uuid),public.admin_push_expire(text) to service_role;

select cron.schedule('yarka-report-reminders','* * * * *','select public.league_dispatch_report_reminders()');
notify pgrst,'reload schema';
commit;
