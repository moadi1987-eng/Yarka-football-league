-- The game_signups queue remains authoritative. A private snapshot distinguishes
-- a promotion (was waiting) from someone registering directly into a free spot.
begin;
set local lock_timeout='5s';

create table public.league_bench_queue (
  game_id uuid, player_id uuid,
  primary key (game_id,player_id),
  foreign key (game_id,player_id) references public.game_signups(game_id,player_id) on delete cascade
);
create table public.league_promotions (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null, player_id uuid not null,
  replaced_id uuid references public.players(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  confirmed_at timestamptz,
  unique (game_id,player_id),
  foreign key (game_id,player_id) references public.game_signups(game_id,player_id) on delete cascade
);
create table public.league_bench_devices (
  game_id uuid not null, player_id uuid not null,
  endpoint text not null, subscription jsonb not null,
  token uuid unique, queued_at timestamptz,
  primary key (game_id,endpoint),
  foreign key (game_id,player_id) references public.game_signups(game_id,player_id) on delete cascade,
  check ((token is null) = (queued_at is null))
);
create index league_bench_devices_endpoint on public.league_bench_devices(endpoint);
alter table public.league_bench_queue enable row level security;
alter table public.league_promotions enable row level security;
alter table public.league_bench_devices enable row level security;
revoke all on public.league_bench_queue, public.league_promotions, public.league_bench_devices
  from public,anon,authenticated;

alter table public.admin_alerts
  drop constraint admin_alerts_kind_check,
  add constraint admin_alerts_kind_check check (
    kind in ('member','booking','player','signup','opening')
    or (kind='opening_test' and game_id is not null and player_id is null and member_id is null and booking_id is null)
    or (kind='promotion' and game_id is not null and player_id is not null and member_id is null and booking_id is null)
  );
create unique index admin_active_promotion on public.admin_alerts(game_id,player_id,owner_id) where kind='promotion';

-- Closing public registration doesn't revoke a place offered to an existing substitute.
create function public.league_bench_live(g public.games) returns boolean
language sql stable set search_path='' as $$
  select not g.cancelled and not g.series_paused and
    g.game_date + coalesce(nullif(g.end_time,'')::time,time '24:00') >
      (statement_timestamp() at time zone 'Asia/Jerusalem')
$$;

create function public.league_bench_player(p_phone text) returns uuid
language sql stable set search_path='' as $$
  select p.id from public.players p where p.status='approved' and p.phone=public.yfl_norm_phone(p_phone)
    and nullif(trim(p_phone),'') is not null
$$;
revoke all on function public.league_bench_live(public.games),public.league_bench_player(text)
  from public,anon,authenticated;

create function public.league_my_promotion(p_game uuid,p_phone text) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',q.id,'confirmed',q.confirmed_at is not null)
    from public.league_promotions q join public.games g on g.id=q.game_id
    where q.game_id=p_game and q.player_id=public.league_bench_player(p_phone)
      and public.league_bench_live(g)
$$;

create function public.admin_game_promotions(p_game uuid)
returns table(id uuid,player_id uuid,full_name text,phone text,confirmed boolean)
language plpgsql stable security definer set search_path='' as $$
begin
  if not exists(select 1 from public.league_rating_admins where user_id=auth.uid()) then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  return query
    select q.id,q.player_id,p.full_name::text,p.phone::text,q.confirmed_at is not null
      from public.league_promotions q join public.games g on g.id=q.game_id
      join public.players p on p.id=q.player_id and p.status='approved'
      where q.game_id=p_game and public.league_bench_live(g)
      order by (q.confirmed_at is not null),q.created_at,q.id;
end $$;
revoke all on function public.admin_game_promotions(uuid) from public,anon,authenticated;
grant execute on function public.admin_game_promotions(uuid) to authenticated;

create function public.league_answer_promotion(p_game uuid,p_phone text,p_promotion uuid,p_accept boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  offered public.league_promotions%rowtype;
  pid uuid;
begin
  -- Same game lock as game_join/leave. The offer ID is single-use even across
  -- withdrawal and rejoining the very same match.
  perform 1 from public.games g where g.id=p_game and public.league_bench_live(g) for no key update;
  if not found or p_accept is null then raise exception 'ההצעה לא זמינה' using errcode='22023'; end if;
  pid:=public.league_bench_player(p_phone);
  select * into offered from public.league_promotions
    where id=p_promotion and game_id=p_game and player_id=pid for update;
  if not found or (offered.confirmed_at is not null and not p_accept) then
    raise exception 'ההצעה לא זמינה' using errcode='22023';
  end if;
  if offered.confirmed_at is not null then return true; end if;
  if p_accept then
    update public.league_promotions set confirmed_at=clock_timestamp() where id=p_promotion;
    delete from public.league_bench_devices where game_id=p_game and player_id=pid;
    delete from public.admin_push_tokens t using public.admin_alerts a
      where t.alert_id=a.id and a.kind='promotion' and a.game_id=p_game and a.player_id=pid;
  else
    -- A manager may already have checked in a player while the old form was open.
    if exists(select 1 from public.league_attendance where game_id=p_game and player_id=pid and status='present') then
      raise exception 'כבר סומנה נוכחות. יש לפנות למנהל' using errcode='22023';
    end if;
    delete from public.game_signups where game_id=p_game and player_id=pid;
    if not found then raise exception 'ההצעה לא זמינה' using errcode='22023'; end if;
    insert into public.league_declines(game_id,player_id) values(p_game,pid) on conflict do nothing;
  end if;
  return true;
end $$;

create function public.league_bench_enabled(p_game uuid,p_phone text,p_endpoint text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.league_bench_devices where game_id=p_game and endpoint=p_endpoint
    and player_id=public.league_bench_player(p_phone))
$$;
create function public.league_bench_cancel(p_game uuid,p_phone text,p_endpoint text) returns boolean
language sql security definer set search_path='' as $$
  delete from public.league_bench_devices where game_id=p_game and endpoint=p_endpoint
    and player_id=public.league_bench_player(p_phone);
  select true
$$;
create function public.league_bench_subscribe(p_game uuid,p_phone text,p_subscription jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare
  dest text:=p_subscription->>'endpoint';
  secret text:=p_subscription#>>'{keys,auth}';
  key_data text:=p_subscription#>>'{keys,p256dh}';
  pid uuid;
begin
  if dest is null or octet_length(dest)>2048 or
     dest !~ '^https://(fcm[.]googleapis[.]com|([a-z0-9-]+[.])*updates[.]push[.]services[.]mozilla[.]com|([a-z0-9-]+[.])*push[.]apple[.]com|([a-z0-9-]+[.])+notify[.]windows[.]com)/[^[:space:]#]+$' or
     jsonb_typeof(p_subscription#>'{keys,auth}') is distinct from 'string' or
     jsonb_typeof(p_subscription#>'{keys,p256dh}') is distinct from 'string' or
     secret !~ '^[A-Za-z0-9_-]{22}$' or key_data !~ '^[A-Za-z0-9_-]{87}$' then
    raise exception 'פרטי המכשיר לא תקינים' using errcode='22023';
  end if;
  perform 1 from public.games g where g.id=p_game and public.league_bench_live(g) for no key update;
  if not found then raise exception 'המשחק לא זמין' using errcode='22023'; end if;
  pid:=public.league_bench_player(p_phone);
  if not exists(select 1 from public.league_bench_queue where game_id=p_game and player_id=pid) then
    raise exception 'אין הרשמה לספסל במשחק הזה' using errcode='22023';
  end if;
  insert into public.league_bench_devices(game_id,player_id,endpoint,subscription)
    values(p_game,pid,dest,jsonb_build_object('endpoint',dest,'keys',jsonb_build_object('auth',secret,'p256dh',key_data)))
    on conflict(game_id,endpoint) do update set player_id=excluded.player_id,
      subscription=excluded.subscription,token=null,queued_at=null;
  return true;
end $$;
revoke all on function public.league_my_promotion(uuid,text),public.league_answer_promotion(uuid,text,uuid,boolean),
  public.league_bench_enabled(uuid,text,text),public.league_bench_cancel(uuid,text,text),
  public.league_bench_subscribe(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.league_my_promotion(uuid,text),public.league_answer_promotion(uuid,text,uuid,boolean),
  public.league_bench_enabled(uuid,text,text),public.league_bench_cancel(uuid,text,text),
  public.league_bench_subscribe(uuid,text,jsonb) to anon,authenticated;

create or replace function public.league_reminders_active(p_endpoint text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.league_game_reminders where endpoint=p_endpoint)
    or exists(select 1 from public.league_bench_devices where endpoint=p_endpoint)
$$;
create or replace function public.admin_push_expire(p_endpoint text) returns void
language sql security definer set search_path='' as $$
  delete from public.admin_push_devices where endpoint=p_endpoint;
  delete from public.league_game_reminders where endpoint=p_endpoint;
  delete from public.league_bench_devices where endpoint=p_endpoint
$$;

-- The manager's alert can show who left without duplicating names or sending
-- phone numbers to the push provider. Buttons always fetch the current roster.
create or replace function public.admin_recent_alerts(p_id uuid default null)
returns table(id uuid,kind text,target_id uuid,name text,status text,game_date date,start_time text,created_at timestamptz,read_at timestamptz)
language sql stable security definer set search_path='' as $$
  select a.id,a.kind,coalesce(a.game_id,a.player_id,a.member_id,a.booking_id),
    case when a.kind='opening' then nullif(trim(g.title),'')
         when a.kind='promotion' and prev.full_name is not null then p.full_name||' במקום '||prev.full_name
         else coalesce(p.full_name,m.full_name,r.team_name) end,
    case when a.kind='promotion' then case when q.confirmed_at is null then 'pending' else 'confirmed' end
         else coalesce(p.status,m.status,r.status) end,
    g.game_date,g.start_time,a.created_at,a.read_at
  from public.admin_alerts a
  left join public.players p on p.id=a.player_id
  left join public.members m on m.id=a.member_id
  left join public.registrations r on r.id=a.booking_id
  left join public.games g on g.id=a.game_id
  left join public.league_promotions q on a.kind='promotion' and q.game_id=a.game_id and q.player_id=a.player_id
  left join public.players prev on prev.id=q.replaced_id
  where a.owner_id=auth.uid() and (p_id is null or a.id=p_id)
    and (a.kind<>'promotion' or (q.id is not null and public.league_bench_live(g)))
  order by a.created_at desc,a.id desc limit 60
$$;

-- Consuming a ticket must recheck that the player is still pending, including
-- when the player has already responded on another device.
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

-- Try immediately on promotion, then retry only *unclaimed* tickets if the
-- worker was unavailable. pg_net starts sending only after the commit.
create function public.league_dispatch_bench(p_game uuid default null) returns void
language plpgsql security definer set search_path='' as $$
declare
  pending record;
  ticket uuid;
begin
  if p_game is null then
    delete from public.league_bench_devices b using public.games g where g.id=b.game_id and
      (g.cancelled or (not g.series_paused and not public.league_bench_live(g))
       or g.game_date<(statement_timestamp() at time zone 'Asia/Jerusalem')::date
       or exists(select 1 from public.league_promotions q
       where q.game_id=b.game_id and q.player_id=b.player_id and
          (q.confirmed_at is not null or q.created_at<=statement_timestamp()-interval '10 minutes')));
    delete from public.admin_push_tokens t using public.admin_alerts a
      where a.id=t.alert_id and a.kind='promotion' and (a.read_at is not null or t.created_at<=statement_timestamp()-interval '10 minutes');
  end if;
  for pending in
    select b.game_id,b.endpoint from public.league_bench_devices b
    join public.league_promotions q on q.game_id=b.game_id and q.player_id=b.player_id
    join public.games g on g.id=b.game_id
    where (p_game is null or b.game_id=p_game) and public.league_bench_live(g)
      and q.confirmed_at is null and q.created_at>statement_timestamp()-interval '10 minutes'
      and (b.queued_at is null or b.queued_at<=statement_timestamp()-interval '2 minutes')
    limit 200 for update of b skip locked
  loop
    begin
      update public.league_bench_devices set token=gen_random_uuid(),queued_at=clock_timestamp()
        where game_id=pending.game_id and endpoint=pending.endpoint returning token into ticket;
      perform net.http_post(url:='https://xbrrxdxxfsmxllgtnoep.supabase.co/functions/v1/league-admin-push',
        body:=jsonb_build_object('token',ticket),headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=20000);
    exception when others then
      raise warning 'Bench notification unavailable (SQLSTATE %)',sqlstate;
    end;
  end loop;

  for ticket in
    select t.token from public.admin_push_tokens t
    join public.admin_alerts a on a.id=t.alert_id
    join public.league_promotions q on q.game_id=a.game_id and q.player_id=a.player_id
    join public.games g on g.id=q.game_id
    where a.kind='promotion' and a.read_at is null and q.confirmed_at is null
      and (p_game is null or g.id=p_game) and public.league_bench_live(g)
      and t.created_at>statement_timestamp()-interval '10 minutes'
      and (t.opening_attempt_at is null or t.opening_attempt_at<=statement_timestamp()-interval '2 minutes')
    for update of t skip locked
  loop
    begin
      update public.admin_push_tokens set opening_attempt_at=clock_timestamp() where token=ticket;
      perform net.http_post(url:='https://xbrrxdxxfsmxllgtnoep.supabase.co/functions/v1/league-admin-push',
        body:=jsonb_build_object('token',ticket),headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=20000);
    exception when others then
      raise warning 'Manager promotion notification unavailable (SQLSTATE %)',sqlstate;
    end;
  end loop;
end $$;
revoke all on function public.league_dispatch_bench(uuid) from public,anon,authenticated;

create function public.league_sync_bench(p_game uuid,p_out uuid default null) returns void
language plpgsql security definer set search_path='' as $$
declare
  fixture public.games%rowtype;
  active_ids uuid[];
  newly_active uuid[];
begin
  select * into fixture from public.games where id=p_game for no key update;
  if not found then return; end if;
  -- A temporary pause hides offers without discarding a player's opt-in.
  if fixture.series_paused and not fixture.cancelled then return; end if;
  if not public.league_bench_live(fixture) then
    delete from public.league_bench_queue where game_id=p_game;
    delete from public.league_bench_devices where game_id=p_game;
    delete from public.admin_alerts where kind='promotion' and game_id=p_game;
    delete from public.league_promotions where game_id=p_game;
    return;
  end if;
  active_ids:=public.league_roster(p_game,fixture.max_players);
  -- A blocked player, or one moved back to the bench, loses the old offer.
  delete from public.league_promotions where game_id=p_game and not(player_id=any(active_ids));
  delete from public.admin_alerts where kind='promotion' and game_id=p_game and not(player_id=any(active_ids));
  delete from public.league_bench_devices b where b.game_id=p_game and
    (not exists(select 1 from public.players p where p.id=b.player_id and p.status='approved')
     or (b.token is not null and not(b.player_id=any(active_ids))));

  with promoted as (
    insert into public.league_promotions(game_id,player_id,replaced_id)
      select w.game_id,w.player_id,case when count(*) over ()=1 then p.id end from public.league_bench_queue w
      left join public.players p on p.id=p_out
      where w.game_id=p_game and w.player_id=any(active_ids)
      on conflict do nothing returning player_id
  ) select array_agg(player_id) into newly_active from promoted;

  delete from public.league_bench_queue w where w.game_id=p_game and
    (w.player_id=any(active_ids) or not exists(select 1 from public.players p where p.id=w.player_id and p.status='approved'));
  insert into public.league_bench_queue(game_id,player_id)
    select p_game,s.player_id from public.game_signups s join public.players p on p.id=s.player_id
      where s.game_id=p_game and p.status='approved' and not(s.player_id=any(active_ids))
    on conflict do nothing;
  if newly_active is null then return; end if;

  with alerts as (
    insert into public.admin_alerts(owner_id,kind,game_id,player_id)
      select a.user_id,'promotion',p_game,e.pid from public.league_rating_admins a cross join unnest(newly_active) e(pid)
      on conflict do nothing returning id,owner_id
  )
  insert into public.admin_push_tokens(alert_id)
    select a.id from alerts a where exists(select 1 from public.admin_push_devices d where d.owner_id=a.owner_id);
  begin
    perform public.league_dispatch_bench(p_game);
  exception when others then
    -- The next scheduled run will retry, independently of the roster write.
    raise warning 'Bench dispatch delayed (SQLSTATE %)',sqlstate;
  end;
end $$;

create function public.league_track_bench() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  game uuid;
begin
  if tg_table_name='game_signups' then
    if tg_op='DELETE' then perform public.league_sync_bench(old.game_id,old.player_id);
    else perform public.league_sync_bench(new.game_id); end if;
  elsif tg_table_name='games' then
    perform public.league_sync_bench(new.id);
  elsif old.status is distinct from new.status then
    for game in select s.game_id from public.game_signups s join public.games g on g.id=s.game_id
      where s.player_id=new.id and public.league_bench_live(g) order by s.game_id
    loop
      perform public.league_sync_bench(game,new.id);
    end loop;
  end if;
  return null;
end $$;
revoke all on function public.league_sync_bench(uuid,uuid),public.league_track_bench() from public,anon,authenticated;

create trigger league_track_bench after insert or delete on public.game_signups
  for each row execute function public.league_track_bench();
create trigger league_track_bench_status after update of status on public.players
  for each row execute function public.league_track_bench();
create trigger league_track_bench_game after update of cancelled,series_paused,max_players,game_date,end_time on public.games
  for each row execute function public.league_track_bench();

-- Existing players waiting before deployment can opt in immediately. The first
-- snapshot cannot create any promotion, alert or push retroactively.
select public.league_sync_bench(g.id) from public.games g
  where public.league_bench_live(g) and exists(select 1 from public.game_signups s where s.game_id=g.id)
  order by g.id;
select cron.schedule('yarka-bench-promotions','* * * * *','select public.league_dispatch_bench()');
notify pgrst,'reload schema';
commit;
