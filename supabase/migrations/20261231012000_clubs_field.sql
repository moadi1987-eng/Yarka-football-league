-- The court is shared. Keep league_court_slot global so two approvals can
-- never reserve overlapping times, even if their clubs differ.
begin;
set local lock_timeout='5s';
select pg_advisory_xact_lock(47710831);

create function public.club_busy_slots()
returns table(match_date date,scheduled_day text,scheduled_time text,scheduled_end_time text)
language sql stable security definer set search_path=public,pg_temp as $$
  with today as (select (now() at time zone 'Asia/Jerusalem')::date d)
  select r.match_date, public.league_day(r.match_date),
    to_char(r.scheduled_time::time,'HH24:MI'), to_char(r.scheduled_end_time::time,'HH24:MI')
  from public.registrations r cross join today
  where public.club_access() and r.club_id<>public.club_id() and r.status='approved'
    and r.match_date between d-extract(dow from d)::int and d+41
  order by r.match_date,r.scheduled_time
$$;
revoke all on function public.club_busy_slots() from public;
grant execute on function public.club_busy_slots() to anon,authenticated;

-- A manager can edit registration opening, title, roster, teams and status,
-- but moving or releasing a slot is always a site-owner action. Cron can
-- only insert occurrences of approved series through the private fill RPC.
create function public.club_guard_game_slot() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if tg_op='DELETE' then
    if public.site_owner() is not true or old.club_id is distinct from public.club_id() then
      raise exception 'רק מנהל האתר יכול לשחרר מועד';
    end if;
    return old;
  end if;
  if tg_op='UPDATE' then
    if (new.id,new.club_id,new.series_id,new.occurrence) is distinct from
       (old.id,old.club_id,old.series_id,old.occurrence) then
      raise exception 'לא ניתן לשנות שיוך של משחק';
    end if;
    if (new.game_date,new.start_time,new.end_time,new.field,new.cancelled,new.series_paused)
       is not distinct from
       (old.game_date,old.start_time,old.end_time,old.field,old.cancelled,old.series_paused) then
      return new;
    end if;
  end if;
  if tg_op<>'INSERT' or new.series_id is null or auth.uid() is not null then
    if public.site_owner() is not true or new.club_id is distinct from public.club_id() then
      raise exception 'רק מנהל האתר יכול לשנות שריון מגרש';
    end if;
  end if;
  if new.series_id is not null and not exists (
    select 1 from public.league_series s where s.id=new.series_id and s.club_id=new.club_id
  ) then raise exception 'המשחק הקבוע לא נמצא בקבוצה'; end if;
  if not new.cancelled and not new.series_paused then
    if not exists(select 1 from public.clubs where id=new.club_id and not frozen) then
      raise exception 'הקבוצה מוקפאת';
    end if;
    if new.end_time is null or new.end_time::time<=new.start_time::time then
      raise exception 'יש לבדוק את שעות המשחק';
    end if;
    if (new.series_id is null or new.game_date<>new.occurrence) and
       (tg_op='INSERT' or old.game_date<>new.game_date or old.start_time<>new.start_time or old.cancelled) and
       (new.game_date>(now() at time zone 'Asia/Jerusalem')::date+34 or
        new.game_date+new.start_time::time<=now() at time zone 'Asia/Jerusalem') then
      raise exception 'יש לבחור מועד עתידי בחמשת השבועות הקרובים';
    end if;
  end if;
  return new;
end $$;
create trigger club_guard_game_slot before insert or delete or update of id,club_id,series_id,occurrence,
  game_date,start_time,end_time,field,cancelled,series_paused on public.games
  for each row execute function public.club_guard_game_slot();

create function public.club_guard_booking_link() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if tg_op='UPDATE' and new.club_id<>old.club_id then raise exception 'לא ניתן להעביר שריון לקבוצה אחרת'; end if;
  if new.game_id is not null and not exists(
    select 1 from public.games where id=new.game_id and club_id=new.club_id
  ) then raise exception 'המשחק לא נמצא בקבוצה'; end if;
  return new;
end $$;
create trigger club_guard_booking_link before insert or update of club_id,game_id on public.registrations
  for each row execute function public.club_guard_booking_link();
revoke all on function public.club_guard_game_slot(),public.club_guard_booking_link() from public,anon,authenticated;

create or replace function public.league_game_booking() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare label text:=public.league_day(new.game_date);
  name text:=coalesce(nullif(trim(new.title),''),'משחק קטרגל');
begin
  if new.cancelled or new.series_paused then
    update public.registrations set status='archived' where game_id=new.id and club_id=new.club_id;
    return new;
  end if;
  if tg_op='UPDATE' and (new.game_date,new.start_time,new.end_time,new.field,new.cancelled,new.series_paused)
     is not distinct from (old.game_date,old.start_time,old.end_time,old.field,old.cancelled,old.series_paused) then
    -- A title-only edit must never recreate a reservation or unarchive an old one.
    update public.registrations set team_name=name where game_id=new.id and club_id=new.club_id;
    return new;
  end if;
  insert into public.registrations(club_id,game_id,match_date,team_name,scheduled_day,scheduled_time,
    scheduled_end_time,scheduled_field,preferred_day,preferred_time,preferred_end_time,preferred_field,status,approved_at)
  values(new.club_id,new.id,new.game_date,name,label,new.start_time,new.end_time,new.field,
    label,new.start_time,new.end_time,new.field,'approved',now())
  on conflict(game_id) do update set match_date=excluded.match_date,team_name=excluded.team_name,
    scheduled_day=excluded.scheduled_day,scheduled_time=excluded.scheduled_time,scheduled_end_time=excluded.scheduled_end_time,
    scheduled_field=excluded.scheduled_field,status='approved'
    where public.registrations.club_id=excluded.club_id;
  if not found then raise exception 'שריון לא תואם למשחק'; end if;
  return new;
end $$;
revoke all on function public.league_game_booking() from public,anon,authenticated;

-- Pausing releases the weekly slot, even when another club wants the exact
-- same starting time. Reactivation must recheck all active series.
alter table public.league_series drop constraint league_series_weekday_start_time_key;
create unique index league_series_active_slot on public.league_series(weekday,start_time) where active;

create function public.club_fill_series(p_series uuid) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare d date:=(now() at time zone 'Asia/Jerusalem')::date; item record;
begin
  perform pg_advisory_xact_lock(47710831);
  for item in select s.*,d+i as dt from public.league_series s
    join public.clubs c on c.id=s.club_id and not c.frozen cross join generate_series(0,41) i
    where s.active and (p_series is null or s.id=p_series) and s.weekday=extract(dow from d+i)
      and d+i+s.start_time::time>(now() at time zone 'Asia/Jerusalem')
      and not exists(select 1 from public.games g where g.series_id=s.id and g.occurrence=d+i)
  loop
    begin
      insert into public.games(club_id,series_id,occurrence,title,game_date,start_time,end_time,field,max_players,opens_at)
      values(item.club_id,item.id,item.dt,item.title,item.dt,item.start_time,item.end_time,item.field,18,
        ((item.dt-1)+item.opening_time::time) at time zone 'Asia/Jerusalem')
      on conflict(series_id,occurrence) do nothing;
    exception when exclusion_violation then
      -- Owner approvals are atomic. Only the background run can skip a
      -- previously approved one-off and retry it on the following day.
      if p_series is not null then raise exception 'המועד תפוס באחד התאריכים'; end if;
      raise warning 'Existing court reservation on %',item.dt;
    end;
  end loop;
end $$;

create or replace function public.league_fill() returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare d date:=(now() at time zone 'Asia/Jerusalem')::date;
begin
  perform public.club_fill_series(null);
  update public.registrations set status='archived'
    where status in ('approved','rejected') and match_date<d-extract(dow from d)::int;
end $$;
revoke all on function public.club_fill_series(uuid),public.league_fill() from public,anon,authenticated;

create or replace function public.league_add_series(p_weekday int,p_start text,p_end text,p_opening text,p_title text,p_field text)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare sid uuid; cid bigint:=public.club_id();
begin
  if public.site_owner() is not true then raise exception 'רק מנהל האתר יכול לשריין מגרש'; end if;
  perform pg_advisory_xact_lock(47710831);
  if not exists(select 1 from public.clubs where id=cid and not frozen) then raise exception 'הקבוצה מוקפאת'; end if;
  if exists(select 1 from public.league_series where active and weekday=p_weekday and start_time<p_end and end_time>p_start)
    or exists(select 1 from public.registrations where status='approved' and extract(dow from match_date)=p_weekday
      and match_date>=(now() at time zone 'Asia/Jerusalem')::date
      and scheduled_time::time<p_end::time and scheduled_end_time::time>p_start::time)
  then raise exception 'השעה תפוסה באחד התאריכים. בחרו מועד אחר'; end if;
  insert into public.league_series(club_id,weekday,start_time,end_time,opening_time,title,field)
    values(cid,p_weekday,p_start,p_end,p_opening,coalesce(nullif(trim(p_title),''),'ירכא ליג'),nullif(trim(p_field),''))
    returning id into sid;
  perform public.club_fill_series(sid);
  return sid;
end $$;

create or replace function public.league_series_active(p_id uuid,p_active boolean)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare cid bigint:=public.club_id(); item public.league_series%rowtype;
begin
  if public.site_owner() is not true then raise exception 'רק מנהל האתר יכול לשנות שריון קבוע'; end if;
  perform pg_advisory_xact_lock(47710831);
  select * into item from public.league_series where id=p_id and club_id=cid for update;
  if not found then raise exception 'המשחק הקבוע לא נמצא'; end if;
  if p_active then
    if not exists(select 1 from public.clubs where id=cid and not frozen) then raise exception 'הקבוצה מוקפאת'; end if;
    if exists(select 1 from public.league_series where id<>p_id and active and weekday=item.weekday
      and start_time<item.end_time and end_time>item.start_time)
    then raise exception 'המועד הקבוע תפוס'; end if;
  end if;
  update public.league_series set active=p_active where id=p_id and club_id=cid;
  update public.games set series_paused=not p_active where series_id=p_id and club_id=cid and not cancelled
    and (game_date+start_time::time)>(now() at time zone 'Asia/Jerusalem');
  if p_active then perform public.club_fill_series(p_id); end if;
exception when exclusion_violation then raise exception 'המועד תפוס באחד התאריכים';
end $$;

create or replace function public.league_series_opening(p_id uuid,p_time text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare cid bigint:=public.club_id();
begin
  if public.club_admin(cid) is not true then raise exception 'אין הרשאה לניהול המשחקים'; end if;
  perform pg_advisory_xact_lock(47710831);
  update public.league_series set opening_time=p_time where id=p_id and club_id=cid;
  if not found then raise exception 'המשחק הקבוע לא נמצא'; end if;
  update public.games set opens_at=((game_date-1)+p_time::time) at time zone 'Asia/Jerusalem'
    where series_id=p_id and club_id=cid and not opening_custom and not cancelled
    and (game_date+start_time::time)>(now() at time zone 'Asia/Jerusalem');
end $$;
revoke all on function public.league_add_series(int,text,text,text,text,text),public.league_series_active(uuid,boolean),
  public.league_series_opening(uuid,text) from public,anon;
grant execute on function public.league_add_series(int,text,text,text,text,text),public.league_series_active(uuid,boolean),
  public.league_series_opening(uuid,text) to authenticated;

-- A request never occupies the shared calendar. Only an owner's decision
-- creates a game or series, in the same transaction as the approval.
create table public.club_field_requests (
  id uuid primary key default gen_random_uuid(),
  club_id bigint not null references public.clubs(id),
  created_at timestamptz not null default now(),
  game_date date,
  weekday int not null check(weekday between 0 and 6),
  start_time text not null check(start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time text not null check(end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and start_time<end_time),
  opening_time text not null check(opening_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  title text check(length(title)<=120), field text check(length(field)<=120),
  status text not null default 'pending' check(status in ('pending','approved','rejected')),
  decided_at timestamptz
);
create index club_request_date on public.club_field_requests(club_id,created_at desc);
create unique index club_one_pending_slot on public.club_field_requests(
  club_id,coalesce(game_date,'infinity'::date),weekday,start_time,end_time
) where status='pending';
alter table public.club_field_requests enable row level security;
revoke all on public.club_field_requests from public,anon,authenticated;
grant select on public.club_field_requests to authenticated;
create policy club_request_managers on public.club_field_requests for select to authenticated
  using (club_id=public.club_id() and public.club_admin(club_id));
create trigger club_audit after insert or update or delete on public.club_field_requests
  for each row execute function public.club_audit_action();

create function public.club_field_request(p_game_date date,p_weekday int,p_start text,p_end text,
  p_opening text,p_title text,p_field text)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare cid bigint:=public.club_id(); rid uuid;
begin
  if public.club_admin(cid) is not true then raise exception 'אין הרשאה לבקש שריון'; end if;
  if not exists(select 1 from public.clubs where id=cid and not frozen) then raise exception 'הקבוצה מוקפאת'; end if;
  if p_game_date is not null and (p_game_date>(now() at time zone 'Asia/Jerusalem')::date+34 or
     p_game_date+p_start::time<=now() at time zone 'Asia/Jerusalem') then
    raise exception 'יש לבחור מועד עתידי בחמשת השבועות הקרובים';
  end if;
  insert into public.club_field_requests(club_id,game_date,weekday,start_time,end_time,opening_time,title,field)
  values(cid,p_game_date,coalesce(extract(dow from p_game_date)::int,p_weekday),p_start,p_end,p_opening,
    nullif(trim(p_title),''),nullif(trim(p_field),'')) returning id into rid;
  return rid;
exception when unique_violation then raise exception 'כבר נשלחה בקשה לאותו מועד';
end $$;

create function public.club_field_decide(p_id uuid,p_approve boolean)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare req public.club_field_requests%rowtype;
begin
  if public.site_owner() is not true then raise exception 'רק מנהל האתר יכול לאשר או לדחות בקשה'; end if;
  if p_approve is null then raise exception 'בחרו אם לאשר או לדחות'; end if;
  select * into req from public.club_field_requests
    where id=p_id and club_id=public.club_id() and status='pending' for update;
  if not found then raise exception 'הבקשה לא נמצאה או שכבר טופלה'; end if;
  if p_approve and req.game_date is null then
    perform public.league_add_series(req.weekday,req.start_time,req.end_time,req.opening_time,req.title,req.field);
  elsif p_approve then
    insert into public.games(club_id,title,game_date,start_time,end_time,field,max_players,status,opens_at,opening_custom)
    values(req.club_id,req.title,req.game_date,req.start_time,req.end_time,req.field,18,'open',
      ((req.game_date-1)+req.opening_time::time) at time zone 'Asia/Jerusalem',true);
  end if;
  update public.club_field_requests set status=case when p_approve then 'approved' else 'rejected' end,decided_at=now()
    where id=req.id and club_id=req.club_id;
exception when exclusion_violation then raise exception 'המועד תפוס. הבקשה עדיין ממתינה להחלטה';
end $$;
revoke all on function public.club_field_request(date,int,text,text,text,text,text),
  public.club_field_decide(uuid,boolean) from public,anon;
grant execute on function public.club_field_request(date,int,text,text,text,text,text),
  public.club_field_decide(uuid,boolean) to authenticated;
commit;
