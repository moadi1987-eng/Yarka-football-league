-- Notify the site owner about new field requests and only the submitting
-- manager about a decision. Never infer a recipient from a phone or URL.
begin;
set local lock_timeout='5s';

-- Existing requests have no verified author. Do not assign them to whoever
-- happens to apply this migration or notify a replacement manager.
alter table public.club_field_requests
  add column requested_by uuid references auth.users(id) on delete set null;
alter table public.club_field_requests alter column requested_by set default auth.uid();
revoke select on public.club_field_requests from authenticated;
grant select(id,club_id,created_at,game_date,weekday,start_time,end_time,opening_time,title,field,status,decided_at)
  on public.club_field_requests to authenticated;

alter table public.admin_alerts
  add column field_request_id uuid references public.club_field_requests(id) on delete cascade,
  drop constraint admin_alerts_kind_check,
  add constraint admin_alerts_kind_check check (
    (field_request_id is not null and kind in ('field_request','field_approved','field_rejected')
      and num_nonnulls(member_id,booking_id,game_id,player_id,activity_player_id,promotion_id)=0)
    or (field_request_id is null and (
      (activity_player_id is null and promotion_id is null and (
        kind in ('member','booking','player','signup','opening')
        or (kind in ('opening_test','promotion_test','confirmation_due','attendance_due') and game_id is not null and player_id is null and member_id is null and booking_id is null)
        or (kind='promotion' and game_id is not null and player_id is not null and member_id is null and booking_id is null)
      )) or (
        activity_player_id is not null and game_id is not null and player_id is null
        and member_id is null and booking_id is null
        and kind in ('signup','bench_signup','withdrawal','bench_withdrawal','replacement')
        and (kind='replacement')=(promotion_id is not null)
      )
    ))
  );
create unique index field_alert_once on public.admin_alerts(field_request_id,owner_id,kind)
  where field_request_id is not null;

-- Check the request's current status and authority at insertion and again
-- before delivery. The worker runs without a logged-in browser session.
create function public.club_field_alert_allowed(p_request uuid,p_kind text,p_user uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(
    select from public.club_field_requests r
    join public.clubs c on c.id=r.club_id and not c.frozen
    where r.id=p_request and (
      (p_kind='field_request' and r.status='pending'
        and exists(select from public.club_owners o where o.user_id=p_user))
      or
      (p_kind in ('field_approved','field_rejected') and p_kind='field_'||r.status
        and r.requested_by=p_user and exists(
          select from public.club_managers m
          join auth.sessions s on s.id=m.session_id and s.user_id=m.user_id
          join public.players p on p.id=m.player_id and p.club_id=m.club_id and p.status='approved'
          where m.club_id=r.club_id and m.user_id=p_user
            and (s.not_after is null or s.not_after>now())
        ))
    )
  )
$$;
revoke all on function public.club_field_alert_allowed(uuid,text,uuid) from public,anon,authenticated,service_role;

create or replace function public.club_route_alert() returns trigger
language plpgsql security definer set search_path='' as $$
declare source_club bigint;
begin
  if new.field_request_id is not null then
    if not public.club_field_alert_allowed(new.field_request_id,new.kind,new.owner_id) then return null; end if;
    select r.club_id into source_club from public.club_field_requests r where r.id=new.field_request_id;
  elsif new.game_id is not null then
    select g.club_id into source_club from public.games g where g.id=new.game_id;
  elsif new.member_id is not null then
    select m.club_id into source_club from public.members m where m.id=new.member_id;
  elsif new.booking_id is not null then
    if not exists(select from public.club_owners where user_id=new.owner_id) then return null; end if;
    select r.club_id into source_club from public.registrations r where r.id=new.booking_id;
  else
    select p.club_id into source_club from public.players p where p.id=new.player_id;
  end if;
  if not public.club_push_recipient(source_club,new.owner_id) then return null; end if;
  new.club_id:=source_club;
  return new;
end $$;

-- Use the same single-use dispatch tokens as the existing private inbox.
-- A network error may delay a push but must not undo the request or inbox.
create function public.club_dispatch_field_alerts(p_request uuid default null) returns void
language plpgsql security definer set search_path='' as $$
declare ticket uuid;
begin
  if p_request is null then
    delete from public.admin_push_tokens t using public.admin_alerts a
      where t.alert_id=a.id and a.field_request_id is not null and
        (a.read_at is not null or t.created_at<=statement_timestamp()-interval '10 minutes'
         or not public.club_field_alert_allowed(a.field_request_id,a.kind,a.owner_id));
  end if;
  for ticket in
    select t.token from public.admin_push_tokens t
      join public.admin_alerts a on a.id=t.alert_id
    where a.field_request_id is not null and a.read_at is null
      and (p_request is null or a.field_request_id=p_request)
      and t.created_at>statement_timestamp()-interval '10 minutes'
      and (t.opening_attempt_at is null or t.opening_attempt_at<=statement_timestamp()-interval '2 minutes')
      and public.club_field_alert_allowed(a.field_request_id,a.kind,a.owner_id)
    order by t.created_at limit 200 for update of t skip locked
  loop
    begin
      update public.admin_push_tokens set opening_attempt_at=clock_timestamp() where token=ticket;
      perform net.http_post(url:='https://xbrrxdxxfsmxllgtnoep.supabase.co/functions/v1/league-admin-push',
        body:=jsonb_build_object('token',ticket),headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=20000);
    exception when others then
      raise warning 'Field push delayed (SQLSTATE %)',sqlstate;
    end;
  end loop;
end $$;
revoke all on function public.club_dispatch_field_alerts(uuid) from public,anon,authenticated,service_role;

create function public.club_notify_field_request() returns trigger
language plpgsql security definer set search_path='' as $$
declare event_kind text;
begin
  if tg_op='INSERT' then
    if new.status<>'pending' then return null; end if;
    event_kind:='field_request';
  else
    if old.status<>'pending' or new.status not in ('approved','rejected') then return null; end if;
    event_kind:='field_'||new.status;
    -- An old request link can show the result, never a second approval.
    update public.admin_alerts set read_at=clock_timestamp()
      where field_request_id=new.id and kind='field_request' and read_at is null;
    delete from public.admin_push_tokens t using public.admin_alerts a
      where t.alert_id=a.id and a.field_request_id=new.id and a.kind='field_request';
  end if;

  with recipients as (
    select user_id from public.club_owners where event_kind='field_request'
    union all
    select new.requested_by where event_kind<>'field_request' and new.requested_by is not null
  ), alerts as (
    insert into public.admin_alerts(owner_id,kind,field_request_id)
      select user_id,event_kind,new.id from recipients
      on conflict do nothing returning id,owner_id
  )
  insert into public.admin_push_tokens(alert_id)
    select a.id from alerts a where exists(select from public.admin_push_devices d where d.owner_id=a.owner_id);
  begin
    perform public.club_dispatch_field_alerts(new.id);
  exception when others then
    raise warning 'Field push deferred (SQLSTATE %)',sqlstate;
  end;
  return null;
exception when others then
  raise warning 'Field alert unavailable (SQLSTATE %)',sqlstate;
  return null;
end $$;
revoke all on function public.club_notify_field_request() from public,anon,authenticated,service_role;
create trigger club_notify_field_request after insert or update of status on public.club_field_requests
  for each row execute function public.club_notify_field_request();

alter policy own_admin_alerts on public.admin_alerts using (
  owner_id=(select auth.uid()) and club_id=(select public.club_id()) and (select public.league_manager())
    and ((booking_id is null and kind<>'field_request') or (select public.site_owner()))
);

create or replace function public.admin_alerts_read(p_ids uuid[]) returns void
language sql security definer set search_path='' as $$
  update public.admin_alerts set read_at=now()
  where owner_id=auth.uid() and club_id=public.club_id() and public.league_manager()
    and ((booking_id is null and kind<>'field_request') or public.site_owner())
    and read_at is null and id=any(p_ids)
$$;

drop function public.admin_recent_alerts(uuid);
create function public.admin_recent_alerts(p_id uuid default null)
returns table(id uuid,kind text,target_id uuid,name text,status text,game_date date,start_time text,created_at timestamptz,read_at timestamptz,end_time text,weekday integer)
language sql stable security definer set search_path='' as $$
  select a.id,a.kind,coalesce(a.field_request_id,a.game_id,a.player_id,a.member_id,a.booking_id),
    case when f.id is not null then c.name
         when a.kind='opening' then nullif(trim(g.title),'')
         when a.kind='replacement' then p.full_name||' ביטל · '||sub.full_name||' נכנס מהספסל'
         when a.kind='promotion' and prev.full_name is not null then p.full_name||' במקום '||prev.full_name
         else coalesce(p.full_name,m.full_name,r.team_name) end,
    case when f.id is not null then f.status
         when a.kind in ('promotion','replacement') then case when q.confirmed_at is null then 'pending' else 'confirmed' end
         else coalesce(p.status,m.status,r.status) end,
    coalesce(f.game_date,g.game_date),coalesce(f.start_time,g.start_time),a.created_at,a.read_at,f.end_time,f.weekday
  from public.admin_alerts a
  left join public.club_field_requests f on f.id=a.field_request_id and f.club_id=a.club_id
  left join public.clubs c on c.id=f.club_id
  left join public.players p on p.club_id=a.club_id and p.id=coalesce(a.activity_player_id,a.player_id)
  left join public.members m on m.club_id=a.club_id and m.id=a.member_id
  left join public.registrations r on r.club_id=a.club_id and r.id=a.booking_id
  left join public.games g on g.club_id=a.club_id and g.id=a.game_id
  left join public.league_promotions q on q.game_id=a.game_id and (q.id=a.promotion_id or
    (a.kind='promotion' and q.player_id=a.player_id))
  left join public.players sub on sub.club_id=a.club_id and sub.id=q.player_id
  left join public.players prev on prev.club_id=a.club_id and prev.id=q.replaced_id
  where a.owner_id=auth.uid() and a.club_id=public.club_id() and public.league_manager()
    and ((a.booking_id is null and a.kind<>'field_request') or public.site_owner())
    and (a.field_request_id is null or (f.id is not null and (a.kind='field_request' or f.requested_by=auth.uid())))
    and (p_id is null or a.id=p_id)
    and (a.kind not in ('confirmation_due','attendance_due') or public.league_checkin_due(g,a.kind))
    and (a.kind<>'promotion' or (q.id is not null and public.league_bench_live(g)))
  order by a.created_at desc,a.id desc limit 60
$$;

revoke all on function public.admin_recent_alerts(uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_recent_alerts(uuid) to authenticated;

-- Keep the existing report/reminder/manager dispatch checks intact. Only
-- field notifications include these six allowlisted scheduling fields.
alter function public.admin_push_claim(uuid) rename to league_push_claim_with_reports;
revoke all on function public.league_push_claim_with_reports(uuid) from public,anon,authenticated,service_role;
create function public.admin_push_claim(p_token uuid)
returns table(id uuid,kind text,subscription jsonb,field_request jsonb)
language sql security definer set search_path='' as $$
  with deliveries as materialized (
    select * from public.league_push_claim_with_reports(p_token)
  )
  select d.id,d.kind,d.subscription,
    case when f.id is not null then jsonb_build_object(
      'club',c.name,'club_id',c.id,'date',f.game_date,
      'weekday',f.weekday,'start',f.start_time,'end',f.end_time) end
  from deliveries d
  left join public.admin_alerts a on d.kind in ('field_request','field_approved','field_rejected')
    and a.id=d.id and a.kind=d.kind
  left join public.club_field_requests f on f.id=a.field_request_id and f.club_id=a.club_id
  left join public.clubs c on c.id=f.club_id
  where d.kind not in ('field_request','field_approved','field_rejected')
    or public.club_field_alert_allowed(f.id,d.kind,a.owner_id)
$$;
revoke all on function public.admin_push_claim(uuid) from public,anon,authenticated;
grant execute on function public.admin_push_claim(uuid) to service_role;

select cron.schedule('yarka-field-request-alerts','* * * * *','select public.club_dispatch_field_alerts()');
notify pgrst,'reload schema';
commit;
