-- Managers receive one private reminder per match and task. The ordinary
-- signup, bench promotion and registration opening notifications stay separate.
begin;
set local lock_timeout='5s';

alter table public.admin_alerts
  drop constraint admin_alerts_kind_check,
  add constraint admin_alerts_kind_check check (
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
  );
create unique index league_checkin_alert_per_owner on public.admin_alerts(game_id,owner_id,kind)
  where kind in ('confirmation_due','attendance_due');

-- A promoted player who is already present should no longer be asked to
-- accept or release the same place. An unused bench place has no promotion.
create function public.league_resolve_checkin()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.league_promotions set confirmed_at=clock_timestamp()
    where game_id=new.game_id and player_id=new.player_id and confirmed_at is null;
  return null;
end $$;
revoke all on function public.league_resolve_checkin() from public,anon,authenticated;
create trigger league_resolve_checkin after insert or update of status on public.league_attendance
  for each row when (new.status='present') execute function public.league_resolve_checkin();

-- A normal signup is already a commitment. Only a promoted substitute must
-- confirm again. Actual attendance, including a saved report, resolves either
-- task. Never ask the manager to mark waiting substitutes absent.
create function public.league_checkin_due(g public.games,p_kind text)
returns boolean language sql stable strict set search_path='' as $$
  select not g.cancelled and not g.series_paused
    and statement_timestamp()<upper(public.league_report_window(g))-interval '24 hours'
    and case p_kind
      when 'confirmation_due' then (g.status='closed' or statement_timestamp()>=lower(public.league_report_window(g)))
        and exists (
          select 1 from public.league_attendance_roster(g.id) r
          join public.league_promotions q on q.game_id=g.id and q.player_id=r.player_id
          where r.place=0 and r.attendance is null and q.confirmed_at is null
        )
      when 'attendance_due' then statement_timestamp()>=lower(public.league_report_window(g))+interval '15 minutes'
        and exists (
          select 1 from public.league_attendance_roster(g.id) r
          where r.place=0 and r.attendance is null
        )
      else false end
$$;

create function public.league_dispatch_checkins(p_game uuid default null)
returns void language plpgsql security definer set search_path='' as $$
declare
  ticket uuid;
  fixture public.games%rowtype;
  event_kind text;
  elapsed interval;
begin
  -- Manual closure is handled immediately. The clock-driven pass only
  -- considers the few minutes following each boundary, never old fixtures.
  for fixture in
    select g.* from public.games g
    where not g.cancelled and not g.series_paused and
      ((p_game is not null and g.id=p_game) or
       (p_game is null and g.game_date between (statement_timestamp() at time zone 'Asia/Jerusalem')::date-1
         and (statement_timestamp() at time zone 'Asia/Jerusalem')::date
        and statement_timestamp()-lower(public.league_report_window(g))
          between interval '0 minutes' and interval '20 minutes'))
    for no key update of g skip locked
  loop
    elapsed:=statement_timestamp()-lower(public.league_report_window(fixture));
    if (p_game is not null and elapsed<interval '0 minutes')
        or elapsed between interval '0 minutes' and interval '5 minutes' then
      event_kind:='confirmation_due';
    elsif p_game is null and elapsed>=interval '15 minutes' then
      event_kind:='attendance_due';
    else
      continue;
    end if;
    if not public.league_checkin_due(fixture,event_kind) then continue; end if;
    with created as (
      insert into public.admin_alerts(owner_id,game_id,kind)
        select user_id,fixture.id,event_kind from public.league_rating_admins
        on conflict do nothing returning id,owner_id
    )
    insert into public.admin_push_tokens(alert_id)
      select a.id from created a
      where exists(select 1 from public.admin_push_devices d where d.owner_id=a.owner_id);
  end loop;

  -- Dispatch tokens are single-use. A lost network request can be retried
  -- without creating another inbox row or another notification on the device.
  if p_game is null then
    delete from public.admin_push_tokens t using public.admin_alerts a,public.games g
      where t.alert_id=a.id and a.game_id=g.id and a.kind in ('confirmation_due','attendance_due')
        and (a.read_at is not null or t.created_at<=statement_timestamp()-interval '10 minutes'
          or not public.league_checkin_due(g,a.kind));
  end if;
  for ticket in
    select t.token from public.admin_push_tokens t
    join public.admin_alerts a on a.id=t.alert_id
    join public.games g on g.id=a.game_id
    where a.kind in ('confirmation_due','attendance_due') and a.read_at is null
      and (p_game is null or g.id=p_game) and public.league_checkin_due(g,a.kind)
      and t.created_at>statement_timestamp()-interval '10 minutes'
      and (t.opening_attempt_at is null or t.opening_attempt_at<=statement_timestamp()-interval '2 minutes')
    order by t.created_at limit 200 for update of t skip locked
  loop
    begin
      update public.admin_push_tokens set opening_attempt_at=clock_timestamp() where token=ticket;
      perform net.http_post(url:='https://xbrrxdxxfsmxllgtnoep.supabase.co/functions/v1/league-admin-push',
        body:=jsonb_build_object('token',ticket),headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=20000);
    exception when others then
      raise warning 'Manager check-in dispatch delayed (SQLSTATE %)',sqlstate;
    end;
  end loop;
end $$;

create function public.league_checkin_on_close()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform public.league_dispatch_checkins(new.id);
  return null;
exception when others then
  raise warning 'Manager check-in reminder unavailable (SQLSTATE %)',sqlstate;
  return null;
end $$;
revoke all on function public.league_checkin_due(public.games,text),
  public.league_dispatch_checkins(uuid),public.league_checkin_on_close() from public,anon,authenticated;
create trigger league_checkin_on_close after update of status on public.games
  for each row when (new.status='closed' and old.status is distinct from new.status)
  execute function public.league_checkin_on_close();

-- Retain the existing owner and single-use token checks. Recheck outstanding
-- tasks at query time and again when the delivery worker claims its ticket.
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
  left join public.players p on p.id=coalesce(a.activity_player_id,a.player_id)
  left join public.members m on m.id=a.member_id
  left join public.registrations r on r.id=a.booking_id
  left join public.games g on g.id=a.game_id
  left join public.league_promotions q on q.id=a.promotion_id or
    (a.kind='promotion' and q.game_id=a.game_id and q.player_id=a.player_id)
  left join public.players sub on sub.id=q.player_id
  left join public.players prev on prev.id=q.replaced_id
  where a.owner_id=auth.uid() and (p_id is null or a.id=p_id)
    and (a.kind not in ('confirmation_due','attendance_due') or public.league_checkin_due(g,a.kind))
    and (a.kind<>'promotion' or (q.id is not null and public.league_bench_live(g)))
  order by a.created_at desc,a.id desc limit 60
$$;

-- A game can be paused, cancelled or finished between enqueue and delivery.
-- Keep the activity in the inbox and suppress the obsolete device alert.
create or replace function public.admin_push_claim(p_token uuid)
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
      returning b.game_id,b.subscription
  )
  select a.id,a.kind,d.subscription from claimed c
    join public.admin_alerts a on a.id=c.alert_id
    join public.admin_push_devices d on d.owner_id=a.owner_id where a.read_at is null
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

select cron.schedule('yarka-manager-checkins','* * * * *','select public.league_dispatch_checkins()');
notify pgrst,'reload schema';
commit;
