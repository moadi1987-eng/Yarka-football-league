-- Notify the current managers once when a scheduled game becomes available.
begin;
set local lock_timeout = '5s';

alter table public.admin_alerts
  drop constraint admin_alerts_kind_check,
  add constraint admin_alerts_kind_check check (kind in ('member','booking','player','signup','opening')),
  add constraint admin_alerts_game_id_fkey foreign key (game_id) references public.games(id) on delete cascade;
alter table public.admin_push_tokens add column opening_attempt_at timestamptz;
create unique index admin_opening_per_game on public.admin_alerts(game_id,owner_id) where kind = 'opening';

create or replace function public.admin_recent_alerts(p_id uuid default null)
returns table(id uuid,kind text,target_id uuid,name text,status text,game_date date,start_time text,created_at timestamptz,read_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select a.id, a.kind, coalesce(a.game_id,a.player_id,a.member_id,a.booking_id),
    case when a.kind = 'opening' then nullif(trim(g.title),'') else coalesce(p.full_name,m.full_name,r.team_name) end,
    coalesce(p.status,m.status,r.status), g.game_date, g.start_time, a.created_at, a.read_at
  from public.admin_alerts a
  left join public.players p on p.id = a.player_id
  left join public.members m on m.id = a.member_id
  left join public.registrations r on r.id = a.booking_id
  left join public.games g on g.id = a.game_id
  where a.owner_id = auth.uid() and (p_id is null or a.id = p_id)
  order by a.created_at desc, a.id desc limit 60
$$;

-- Presence in this table means a game still needs its first opening
-- alert, or a future opening has been rescheduled. Inbox cleanup never rearms it.
create table public.league_admin_openings (
  game_id uuid primary key references public.games(id) on delete cascade
);
alter table public.league_admin_openings enable row level security;
revoke all on public.league_admin_openings from public, anon, authenticated;

create function public.league_track_admin_opening() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.cancelled or new.opens_at > statement_timestamp() then
    -- A replacement schedule retires the old inbox entry and any unclaimed push.
    delete from public.admin_alerts where game_id = new.id and kind = 'opening';
  elsif new.series_paused or new.status <> 'open' then
    delete from public.admin_push_tokens t using public.admin_alerts a
      where t.alert_id = a.id and a.game_id = new.id and a.kind = 'opening';
  end if;

  if new.cancelled then
    delete from public.league_admin_openings where game_id = new.id;
  elsif tg_op = 'INSERT' or old.cancelled or new.opens_at > statement_timestamp() then
    insert into public.league_admin_openings(game_id) values (new.id) on conflict do nothing;
  end if;
  -- Moving an opening to now (including clearing opens_at) keeps its pending row.
  return new;
end;
$$;
revoke all on function public.league_track_admin_opening() from public, anon, authenticated;
create trigger league_track_admin_opening after insert or update of opens_at,cancelled,series_paused,status on public.games
  for each row execute function public.league_track_admin_opening();

-- Install the trigger before seeding to avoid missing concurrent schedule edits.
-- Never send retroactive alerts for registrations that were already available.
insert into public.league_admin_openings(game_id)
  select g.id from public.games g
  where not g.cancelled and not public.league_reminder_due(g)
    and g.game_date + g.start_time::time > (statement_timestamp() at time zone 'Asia/Jerusalem');

create function public.league_dispatch_admin_openings() returns void
language plpgsql security definer set search_path = '' as $$
declare
  event record;
  ticket uuid;
begin
  -- Use the live game for both eligibility and timing. Lock its schedule through
  -- inbox insertion so another run or a concurrent reschedule cannot double-send.
  for event in
    select g.id, public.league_reminder_due(g) as due
    from public.league_admin_openings pending join public.games g on g.id = pending.game_id
    where public.league_reminder_due(g) or g.cancelled
      or g.game_date + g.start_time::time <= (statement_timestamp() at time zone 'Asia/Jerusalem')
    for update of g, pending skip locked
  loop
    delete from public.league_admin_openings where game_id = event.id;
    if not found or not event.due then continue; end if;

    with created as (
      insert into public.admin_alerts(owner_id,kind,game_id)
        select user_id, 'opening', event.id from public.league_rating_admins
        on conflict do nothing returning id, owner_id
    )
    insert into public.admin_push_tokens(alert_id)
      select a.id from created a
      where exists(select 1 from public.admin_push_devices d where d.owner_id = a.owner_id);
  end loop;

  -- Retry only short-lived, unclaimed requests. A claim consumes the same token
  -- atomically, so even a delayed first request cannot cause a second push.
  for ticket in
    select t.token from public.admin_push_tokens t
    join public.admin_alerts a on a.id=t.alert_id
    join public.games g on g.id=a.game_id
    where a.kind='opening' and a.read_at is null and public.league_reminder_due(g)
      and t.created_at > statement_timestamp() - interval '5 minutes'
      and (t.opening_attempt_at is null or t.opening_attempt_at <= statement_timestamp() - interval '90 seconds')
    for update of t skip locked
  loop
    begin
      update public.admin_push_tokens set opening_attempt_at=clock_timestamp() where token=ticket;
      perform net.http_post(
        url := 'https://xbrrxdxxfsmxllgtnoep.supabase.co/functions/v1/league-admin-push',
        body := jsonb_build_object('token',ticket),
        headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 20000);
    exception when others then
      -- Retry on the next tick if pg_net could not enqueue the request.
      raise warning 'Game opening push unavailable (SQLSTATE %)', sqlstate;
    end;
  end loop;
end;
$$;
revoke all on function public.league_dispatch_admin_openings() from public, anon, authenticated;

-- The game can close or kick off between queueing and the worker's request.
-- Check that case at claim time without changing player reminder delivery.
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
    and (a.kind <> 'opening' or exists (
      select 1 from public.games g where g.id = a.game_id and public.league_reminder_due(g)
    ))
  union all
  select r.game_id, 'reminder'::text, r.subscription from reminders r
$$;

select cron.schedule('yarka-admin-openings', '* * * * *', 'select public.league_dispatch_admin_openings()');
notify pgrst, 'reload schema';
commit;
