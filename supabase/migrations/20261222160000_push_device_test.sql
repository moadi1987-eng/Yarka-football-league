-- A deliberate one-device check, independent of live rosters and other devices.
begin;
set local lock_timeout='5s';
create table public.admin_device_tests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.league_rating_admins(user_id) on delete cascade,
  endpoint text unique not null references public.admin_push_devices(endpoint) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  due_at timestamptz not null default (clock_timestamp()+interval '20 seconds'),
  token uuid unique, queued_at timestamptz, claimed_at timestamptz,
  receipt uuid unique, accepted boolean, shown boolean
);
alter table public.admin_device_tests enable row level security;
revoke all on public.admin_device_tests from public,anon,authenticated;

create function public.admin_device_test_status(p_endpoint text) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',t.id,'due_at',t.due_at,'state',
    case when t.shown then 'shown' when t.shown is false then 'blocked'
         when t.accepted is false then 'failed'
         when statement_timestamp()>t.due_at+interval '2 minutes' then 'expired'
         when t.accepted then 'accepted' when t.queued_at is not null then 'sending'
         else 'scheduled' end)
  from public.admin_device_tests t join public.admin_push_devices d using(endpoint,owner_id)
  where t.owner_id=auth.uid() and t.endpoint=p_endpoint
$$;
create function public.admin_device_test(p_endpoint text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  manager uuid:=auth.uid();
begin
  perform 1 from public.admin_push_devices where owner_id=manager and endpoint=p_endpoint for update;
  if not found then raise exception 'המכשיר לא רשום להתראות' using errcode='42501'; end if;
  -- Deduplicate double taps and interrupted requests, including across tabs.
  delete from public.admin_device_tests where endpoint=p_endpoint and
    (owner_id<>manager or shown is not null or accepted is false or due_at<now()-interval '2 minutes');
  insert into public.admin_device_tests(owner_id,endpoint) values(manager,p_endpoint)
    on conflict(endpoint) do nothing;
  return public.admin_device_test_status(p_endpoint);
end $$;
revoke all on function public.admin_device_test(text),public.admin_device_test_status(text) from public,anon,authenticated;
grant execute on function public.admin_device_test(text),public.admin_device_test_status(text) to authenticated;

create function public.league_dispatch_device_tests() returns void
language plpgsql security definer set search_path='' as $$
declare
  queued uuid;
  ticket uuid;
begin
  delete from public.admin_device_tests where created_at<now()-interval '1 day';
  for queued in select id from public.admin_device_tests where queued_at is null
    and due_at<=statement_timestamp() and due_at>statement_timestamp()-interval '2 minutes'
    for update skip locked
  loop
    begin
      update public.admin_device_tests set token=gen_random_uuid(),queued_at=clock_timestamp()
        where id=queued returning token into ticket;
      perform net.http_post(url:='https://xbrrxdxxfsmxllgtnoep.supabase.co/functions/v1/league-admin-push',
        body:=jsonb_build_object('probe',ticket),headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=20000);
    exception when others then
      raise warning 'Device test delayed (SQLSTATE %)',sqlstate;
    end;
  end loop;
end $$;
revoke all on function public.league_dispatch_device_tests() from public,anon,authenticated;

-- One claim can reach just the browser that requested the check. Only the
-- private inbox needs a game, used to format a draft with no real recipient.
create function public.admin_device_test_claim(p_token uuid)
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
    where d.owner_id=item.owner_id and d.endpoint=item.endpoint;
  select g.id into fixture from public.games g where public.league_bench_live(g)
    order by g.game_date,g.start_time limit 1;
  if subscription is null or fixture is null then
    update public.admin_device_tests t set accepted=false where t.id=item.id;
    return;
  end if;
  id:=item.id; kind:='promotion_test'; receipt:=item.receipt;
  insert into public.admin_alerts(id,owner_id,kind,game_id) values(item.id,item.owner_id,'promotion_test',fixture);
  return next;
end $$;

create function public.admin_device_test_result(p_receipt uuid,p_accepted boolean) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  update public.admin_device_tests set accepted=p_accepted
    where receipt=p_receipt and accepted is null and p_accepted is not null
      and claimed_at>statement_timestamp()-interval '3 minutes';
  return found;
end $$;
create function public.admin_device_test_receipt(p_receipt uuid,p_shown boolean) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  update public.admin_device_tests set shown=p_shown
    where receipt=p_receipt and shown is null and p_shown is not null
      and claimed_at>statement_timestamp()-interval '3 minutes';
  return found;
end $$;
revoke all on function public.admin_device_test_claim(uuid),public.admin_device_test_result(uuid,boolean),
  public.admin_device_test_receipt(uuid,boolean) from public,anon,authenticated;
grant execute on function public.admin_device_test_claim(uuid),public.admin_device_test_result(uuid,boolean),
  public.admin_device_test_receipt(uuid,boolean) to service_role;
select cron.schedule('yarka-push-device-tests','* * * * *','select public.league_dispatch_device_tests()');
notify pgrst,'reload schema';
commit;
