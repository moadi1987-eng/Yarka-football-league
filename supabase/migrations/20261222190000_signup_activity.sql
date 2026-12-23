-- A signup is transient. Keep the manager's activity linked to the game and
-- player independently, so cancelling does not erase either event.
begin;
set local lock_timeout='5s';

alter table public.admin_alerts
  add column activity_player_id uuid references public.players(id) on delete cascade,
  add column promotion_id uuid references public.league_promotions(id) on delete set null,
  drop constraint admin_alerts_kind_check,
  add constraint admin_alerts_kind_check check (
    (activity_player_id is null and promotion_id is null and (
      kind in ('member','booking','player','signup','opening')
      or (kind in ('opening_test','promotion_test') and game_id is not null and player_id is null and member_id is null and booking_id is null)
      or (kind='promotion' and game_id is not null and player_id is not null and member_id is null and booking_id is null)
    )) or (
      activity_player_id is not null and game_id is not null and player_id is null
      and member_id is null and booking_id is null
      and kind in ('signup','bench_signup','withdrawal','bench_withdrawal','replacement')
      and (kind='replacement')=(promotion_id is not null)
    )
  );
create index admin_activity_promotion on public.admin_alerts(promotion_id) where promotion_id is not null;

-- pg_net only delivers after commit. Retrying the same single-use ticket
-- cannot produce an additional push once the worker has claimed it.
create function public.league_dispatch_activity(p_game uuid default null) returns void
language plpgsql security definer set search_path='' as $$
declare ticket uuid;
begin
  if p_game is null then
    delete from public.admin_alerts where created_at<statement_timestamp()-interval '30 days';
    delete from public.admin_push_tokens t using public.admin_alerts a
      where a.id=t.alert_id and a.activity_player_id is not null
        and (a.read_at is not null or t.created_at<=statement_timestamp()-interval '10 minutes');
  end if;
  for ticket in
    select t.token from public.admin_push_tokens t
    join public.admin_alerts a on a.id=t.alert_id
    join public.games g on g.id=a.game_id
    where a.activity_player_id is not null and a.read_at is null
      and (p_game is null or a.game_id=p_game) and public.league_bench_live(g)
      and t.created_at>statement_timestamp()-interval '10 minutes'
      and (t.opening_attempt_at is null or t.opening_attempt_at<=statement_timestamp()-interval '2 minutes')
    order by t.created_at limit 200 for update of t skip locked
  loop
    begin
      update public.admin_push_tokens set opening_attempt_at=clock_timestamp() where token=ticket;
      perform net.http_post(url:='https://xbrrxdxxfsmxllgtnoep.supabase.co/functions/v1/league-admin-push',
        body:=jsonb_build_object('token',ticket),headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=20000);
    exception when others then
      raise warning 'Manager activity dispatch delayed (SQLSTATE %)',sqlstate;
    end;
  end loop;
end $$;

-- Read the private bench snapshot AFTER it is populated on entry and BEFORE
-- the signup's cascading delete on exit. Repeated yes/no clicks change no row.
create function public.league_signup_activity() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  fixture uuid:=case when tg_op='INSERT' then new.game_id else old.game_id end;
  actor uuid:=case when tg_op='INSERT' then new.player_id else old.player_id end;
  activity text:=case when tg_op='INSERT' then 'signup' else 'withdrawal' end;
begin
  perform 1 from public.games g join public.players p on p.id=actor
    where g.id=fixture and p.status='approved' and public.league_bench_live(g)
    for no key update of g;
  if not found then return old; end if;
  if exists(select 1 from public.league_bench_queue b where b.game_id=fixture and b.player_id=actor) then
    activity:='bench_'||activity;
  end if;
  with alerts as (
    insert into public.admin_alerts(owner_id,game_id,activity_player_id,kind)
      select user_id,fixture,actor,activity from public.league_rating_admins
      returning id,owner_id
  )
  insert into public.admin_push_tokens(alert_id)
    select a.id from alerts a where exists(select 1 from public.admin_push_devices d where d.owner_id=a.owner_id);
  perform public.league_dispatch_activity(fixture);
  return old;
exception when others then
  -- Never prevent a player from joining or leaving if notifications fail.
  raise warning 'Manager signup activity unavailable (SQLSTATE %)',sqlstate;
  return old;
end $$;

-- A single withdrawal can create one matching promotion during the same
-- statement. Reuse that manager's existing inbox item and ticket. Promotions
-- from a capacity increase or player status change keep their own alerts.
create function public.league_combine_replacement() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' then
    -- A declined or withdrawn offer loses its action, not the cancellation.
    new.kind:='withdrawal';
    return new;
  end if;
  update public.admin_alerts set kind='replacement',promotion_id=match.offer
    from (
      select a.id,q.id as offer from public.league_promotions q join public.admin_alerts a
        on a.game_id=q.game_id and a.activity_player_id=q.replaced_id
      where q.game_id=new.game_id and q.player_id=new.player_id and a.owner_id=new.owner_id
        and a.kind='withdrawal' and a.created_at>=statement_timestamp()
        and not exists(select 1 from public.game_signups s where s.game_id=q.game_id and s.player_id=q.replaced_id)
      order by a.created_at desc limit 1
    ) as match where admin_alerts.id=match.id;
  if found then return null; end if;
  return new;
end $$;
revoke all on function public.league_dispatch_activity(uuid),public.league_signup_activity(),
  public.league_combine_replacement() from public,anon,authenticated;

drop trigger league_signup_alert on public.game_signups;
-- PostgreSQL runs AFTER INSERT triggers in name order, after league_track_bench.
create trigger league_track_signup_activity after insert on public.game_signups
  for each row execute function public.league_signup_activity();
create trigger league_track_withdrawal before delete on public.game_signups
  for each row execute function public.league_signup_activity();
create trigger league_combine_replacement before insert on public.admin_alerts
  for each row when (new.kind='promotion') execute function public.league_combine_replacement();
create trigger league_retire_replacement before update of promotion_id on public.admin_alerts
  for each row when (old.promotion_id is not null and new.promotion_id is null)
  execute function public.league_combine_replacement();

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

select cron.schedule('yarka-admin-signup-activity','* * * * *','select public.league_dispatch_activity()');
notify pgrst,'reload schema';
commit;
