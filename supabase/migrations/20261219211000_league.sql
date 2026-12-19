-- All court dates are local civil dates in Israel. Store the actual opening instant.
begin;
set local lock_timeout = '5s';
create table public.league_series (
 id uuid primary key default gen_random_uuid(),
 weekday int not null check(weekday between 0 and 6),
 start_time text not null, end_time text not null, opening_time text not null default '12:00',
 title text not null, field text, active boolean not null default true,
 check(start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and start_time < end_time),
 check(opening_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
 unique(weekday,start_time)
);
alter table public.league_series enable row level security;
revoke all on public.league_series from public, anon, authenticated;
grant select on public.league_series to authenticated;
create policy league_admin_list on public.league_series for select to authenticated using(true);

alter table public.games
 add column series_id uuid references public.league_series(id),
 add column occurrence date,
 add column end_time text,
 add column cancelled boolean not null default false,
 add column series_paused boolean not null default false,
 add column opens_at timestamptz,
 add column opening_custom boolean not null default false,
 add constraint unique_occurrence unique(series_id,occurrence);
alter table public.game_signups add column queue_no bigint generated always as identity;
create index game_signup_queue on public.game_signups(game_id,queue_no);
alter table public.registrations
 add column match_date date,
 add column game_id uuid unique references public.games(id) on delete set null;
create function public.league_day(d date) returns text language sql immutable strict set search_path=public,pg_temp as $$
 select (array['ראשון','שני','שלישי','רביעי','חמישי','שישי','שבת'])[1+extract(dow from d)::int]
$$;
create function public.league_date(d date, label text) returns date language sql immutable strict set search_path=public,pg_temp as $$
 select d+((array_position(array['ראשון','שני','שלישי','רביעי','חמישי','שישי','שבת'],label)-1-extract(dow from d)::int+7)%7)
$$;
update public.registrations set match_date=public.league_date((created_at at time zone 'Asia/Jerusalem')::date,
  case when status='approved' then scheduled_day else preferred_day end);
create function public.league_prepare_booking() returns trigger language plpgsql set search_path=public,pg_temp as $$
declare label text;
begin
 label:=case when new.status='approved' then new.scheduled_day else new.preferred_day end;
 if new.match_date is null then
   new.match_date:=public.league_date((now() at time zone 'Asia/Jerusalem')::date,label);
 end if;
 if new.status='approved' then
   if new.match_date is null or new.scheduled_time is null or new.scheduled_end_time is null
      or new.scheduled_end_time::time <= new.scheduled_time::time then raise exception 'בדוק את התאריך ואת שעות השריון'; end if;
   new.scheduled_day:=public.league_day(new.match_date);
 end if;
 return new;
end $$;
create trigger league_booking_dates before insert or update of status,match_date,scheduled_time,scheduled_end_time on public.registrations
 for each row execute function public.league_prepare_booking();
-- An exclusive end lets one reservation start exactly when the previous one ends.
alter table public.registrations add constraint league_court_slot exclude using gist
 (tsrange(
   match_date+make_time(split_part(scheduled_time,':',1)::int,split_part(scheduled_time,':',2)::int,0),
   match_date+make_time(split_part(scheduled_end_time,':',1)::int,split_part(scheduled_end_time,':',2)::int,0),'[)') with &&)
 where(status='approved');

create function public.league_game_booking() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare label text:=public.league_day(new.game_date);
begin
 if new.series_id is null and new.end_time is null then return new; end if;
 if (new.series_id is null or new.game_date<>new.occurrence) and not new.cancelled and
    (new.game_date > (now() at time zone 'Asia/Jerusalem')::date+34 or
     (new.game_date+new.start_time::time) <= (now() at time zone 'Asia/Jerusalem'))
    and (tg_op='INSERT' or old.game_date<>new.game_date or old.start_time<>new.start_time) then
   raise exception 'יש לבחור מועד עתידי בחמשת השבועות הקרובים';
 end if;
 if new.cancelled or new.series_paused then
   update public.registrations set status='archived' where game_id=new.id;
   return new;
 end if;
 insert into public.registrations(game_id,match_date,team_name,scheduled_day,scheduled_time,scheduled_end_time,scheduled_field,
    preferred_day,preferred_time,preferred_end_time,preferred_field,status,approved_at)
 values(new.id,new.game_date,coalesce(nullif(trim(new.title),''),'משחק קטרגל'),label,new.start_time,new.end_time,new.field,label,new.start_time,new.end_time,new.field,'approved',now())
 on conflict(game_id) do update set match_date=excluded.match_date,team_name=excluded.team_name,
    scheduled_day=excluded.scheduled_day,scheduled_time=excluded.scheduled_time,scheduled_end_time=excluded.scheduled_end_time,
    scheduled_field=excluded.scheduled_field,status='approved';
 return new;
end $$;

-- Adopt only the two exact reservations specified for the initial rollout.
insert into public.league_series(weekday,start_time,end_time,title,field)
select x.dow,x.t0,x.t1,coalesce(nullif(b.team_name,''),'ליגת המגרש'),b.scheduled_field
from (values(3,'רביעי','20:00','22:00'),(6,'שבת','08:00','10:00')) x(dow,label,t0,t1)
left join lateral (select team_name,scheduled_field from public.registrations
 where status='approved' and scheduled_day=x.label and scheduled_time=x.t0 and scheduled_end_time=x.t1
 order by match_date desc limit 1) b on true;
with adopted as (
 insert into public.games(series_id,occurrence,game_date,title,field,start_time,end_time,max_players,opens_at)
 select s.id,r.match_date,r.match_date,s.title,s.field,s.start_time,s.end_time,18,
   ((r.match_date-1)+s.opening_time::time) at time zone 'Asia/Jerusalem'
 from public.registrations r join public.league_series s on extract(dow from r.match_date)=s.weekday
 and r.scheduled_time=s.start_time and r.scheduled_end_time=s.end_time
 where r.status='approved' and r.match_date>=(now() at time zone 'Asia/Jerusalem')::date
 returning id,game_date,start_time
)
update public.registrations r set game_id=a.id from adopted a where r.status='approved' and r.match_date=a.game_date and r.scheduled_time=a.start_time;
create trigger league_game_booking after insert or update of game_date,start_time,end_time,title,field,cancelled,series_paused
 on public.games for each row execute function public.league_game_booking();

create function public.league_fill() returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare d date:=(now() at time zone 'Asia/Jerusalem')::date; item record;
begin
 perform pg_advisory_xact_lock(47710831);
 for item in select s.*, d+i as dt from public.league_series s cross join generate_series(0,41) i
   where s.active and s.weekday=extract(dow from d+i)
   and d+i+s.start_time::time > (now() at time zone 'Asia/Jerusalem') and not exists
   (select 1 from public.games g where g.series_id=s.id and g.occurrence=d+i)
 loop
   begin
    insert into public.games(series_id,occurrence,title,game_date,start_time,end_time,field,max_players,opens_at)
    values(item.id,item.dt,item.title,item.dt,item.start_time,item.end_time,item.field,18,
      ((item.dt-1)+item.opening_time::time) at time zone 'Asia/Jerusalem')
    on conflict(series_id,occurrence) do nothing;
   exception when exclusion_violation then
    -- Preserve a previously approved one-off. Try this occurrence again on the next run.
    raise warning 'Existing reservation on %',item.dt;
   end;
 end loop;
 update public.registrations set status='archived' where status in ('approved','rejected')
   and match_date < d-extract(dow from d)::int;
end $$;
revoke all on function public.league_fill() from public,anon,authenticated;
create function public.league_add_series(p_weekday int,p_start text,p_end text,p_opening text,p_title text,p_field text)
 returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare sid uuid;
begin
 perform pg_advisory_xact_lock(47710831);
 if exists(select 1 from public.league_series where weekday=p_weekday and start_time<p_end and end_time>p_start) or
    exists(select 1 from public.registrations where status='approved' and extract(dow from match_date)=p_weekday
     and match_date>=(now() at time zone 'Asia/Jerusalem')::date and scheduled_time<p_end and scheduled_end_time>p_start)
 then raise exception 'השעה תפוסה באחד התאריכים. בחרו מועד אחר'; end if;
 insert into public.league_series(weekday,start_time,end_time,opening_time,title,field)
 values(p_weekday,p_start,p_end,p_opening,coalesce(nullif(trim(p_title),''),'ליגת המגרש'),nullif(trim(p_field),'')) returning id into sid;
 perform public.league_fill();
 return sid;
end $$;
create function public.league_series_active(p_id uuid,p_active boolean) returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 perform pg_advisory_xact_lock(47710831);
 update league_series set active=p_active where id=p_id;
 update games set series_paused=not p_active where series_id=p_id and not cancelled
   and (game_date+start_time::time)>(now() at time zone 'Asia/Jerusalem');
 if p_active then perform public.league_fill(); end if;
end $$;
create function public.league_series_opening(p_id uuid,p_time text) returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 perform pg_advisory_xact_lock(47710831);
 update league_series set opening_time=p_time where id=p_id;
 update games set opens_at=((game_date-1)+p_time::time) at time zone 'Asia/Jerusalem'
   where series_id=p_id and not opening_custom and not cancelled and (game_date+start_time::time)>(now() at time zone 'Asia/Jerusalem');
end $$;
revoke all on function public.league_add_series(int,text,text,text,text,text), public.league_series_active(uuid,boolean), public.league_series_opening(uuid,text) from public,anon;
grant execute on function public.league_add_series(int,text,text,text,text,text), public.league_series_active(uuid,boolean), public.league_series_opening(uuid,text) to authenticated;

-- The first 18 confirmations are the playing roster. A later confirmation is a substitute.
create table public.league_declines(
 game_id uuid references public.games on delete cascade,
 player_id uuid references public.players on delete cascade,
 primary key(game_id,player_id)
);
alter table public.league_declines enable row level security;
revoke all on public.league_declines from public,anon,authenticated;
grant select on public.league_declines to authenticated;
create policy league_declines_admin on public.league_declines for select to authenticated using (true);

create function public.league_roster(p_game uuid,p_limit int) returns uuid[] language sql stable set search_path=public,pg_temp as $$
 select coalesce(array_agg(q.player_id order by q.player_id),'{}'::uuid[]) from
  (select s.player_id from game_signups s join players p on p.id=s.player_id
    where s.game_id=p_game and p.status='approved' order by s.queue_no limit least(18,p_limit)) q
$$;
create function public.league_lineup_ok(p_teams jsonb,p_game uuid,p_max int) returns boolean language plpgsql stable set search_path=public,pg_temp as $$
declare min_size integer; max_size integer; ids uuid[];
begin
 if p_teams is null then return true; end if;
 if jsonb_typeof(p_teams)<>'array' or jsonb_array_length(p_teams)<>3 then return false; end if;
 select min(jsonb_array_length(t->'players')),max(jsonb_array_length(t->'players')) into min_size,max_size from jsonb_array_elements(p_teams) t;
 select array_agg((pl->>'id')::uuid order by (pl->>'id')::uuid) into ids
   from jsonb_array_elements(p_teams) t, lateral jsonb_array_elements(t->'players') pl;
 return coalesce(min_size>=1 and max_size<=6 and max_size-min_size<=1 and
    ids=public.league_roster(p_game,p_max),false);
end $$;
revoke all on function public.league_roster(uuid,int), public.league_lineup_ok(jsonb,uuid,int) from public,anon,authenticated;
create function public.league_validate_teams() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not public.league_lineup_ok(new.teams,new.id,new.max_players) then
   raise exception 'הסגל השתנה. רענן וחלק מחדש לפני הפרסום';
 end if;
 return new;
end $$;
create trigger league_validate_teams before update of teams on public.games for each row execute function public.league_validate_teams();

create function public.league_refresh_teams() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare gid uuid;
begin
 if tg_table_name='players' then
  if new.status is distinct from old.status then
   update games g set teams=null where g.teams is not null and g.id in
     (select game_id from game_signups where player_id=new.id) and not public.league_lineup_ok(g.teams,g.id,g.max_players);
  end if;
  return new;
 end if;
 if tg_op='INSERT' then
   gid:=new.game_id;
   delete from league_declines where game_id=gid and player_id=new.player_id;
 else gid:=old.game_id;
 end if;
 update games g set teams=null where g.id=gid and g.teams is not null and not public.league_lineup_ok(g.teams,g.id,g.max_players);
 return null;
end $$;
create trigger league_refresh_teams after insert or delete on public.game_signups for each row execute function public.league_refresh_teams();
create trigger league_player_status after update of status on public.players for each row execute function public.league_refresh_teams();

create function public.league_respond(p_phone text,p_game uuid,p_response text) returns json language plpgsql security definer set search_path=public,pg_temp as $$
declare pid uuid; g games%rowtype; pos integer;
begin
 select id into pid from players where phone=public.yfl_norm_phone(p_phone) and status='approved';
 if pid is null then raise exception 'נדרש אישור שחקן'; end if;
 select * into g from games where id=p_game for update;
 if not found or g.cancelled or g.series_paused then raise exception 'המשחק אינו זמין'; end if;
 if g.status<>'open' or (g.game_date+g.start_time::time)<= (clock_timestamp() at time zone 'Asia/Jerusalem') then
    raise exception 'הרישום למשחק סגור';
 end if;
 if g.opens_at is not null and clock_timestamp()<g.opens_at then raise exception 'ההרשמה טרם נפתחה'; end if;
 if p_response='yes' then
    insert into game_signups(game_id,player_id) values(g.id,pid) on conflict do nothing;
    select count(*) into pos from game_signups s join players p on s.player_id=p.id
       where s.game_id=g.id and p.status='approved' and s.queue_no<=(select queue_no from game_signups where game_id=g.id and player_id=pid);
 elsif p_response in ('no','clear') then
    delete from game_signups where game_id=g.id and player_id=pid;
    if p_response='no' then
      insert into league_declines values (g.id,pid) on conflict do nothing;
    else
      delete from league_declines where game_id=g.id and player_id=pid;
    end if;
 else raise exception 'תגובה לא תקינה'; end if;
 return json_build_object('ok',true,'position',pos,'bench',greatest(0,pos-least(18,g.max_players)));
end $$;
revoke all on function public.league_respond(text,uuid,text) from public,anon,authenticated;
create or replace function public.game_join(p_phone text,p_game uuid) returns json language sql security definer set search_path=public,pg_temp as $$
 select public.league_respond(p_phone,p_game,'yes')
$$;
create or replace function public.game_leave(p_phone text,p_game uuid) returns json language sql security definer set search_path=public,pg_temp as $$
 select public.league_respond(p_phone,p_game,'clear')
$$;
create function public.league_decline(p_phone text,p_game uuid) returns json language sql security definer set search_path=public,pg_temp as $$
 select public.league_respond(p_phone,p_game,'no')
$$;
create function public.league_my_declines(p_phone text) returns table(game_id uuid) language sql stable security definer set search_path=public,pg_temp as $$
 select d.game_id from league_declines d join players p on p.id=d.player_id where p.phone=public.yfl_norm_phone(p_phone) and p.status='approved'
$$;
grant execute on function public.game_join(text,uuid), public.game_leave(text,uuid), public.league_decline(text,uuid),public.league_my_declines(text) to anon,authenticated;

-- Futsal players rotate positions. Leave old profile data intact.
alter table public.players alter column pos drop not null;
create function public.league_register(p_full_name text,p_phone text) returns json language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.players%rowtype; tel text:=public.yfl_norm_phone(p_phone); approved boolean;
begin
 if coalesce(length(trim(p_full_name)),0) not between 2 and 60 or coalesce(length(tel),0) not between 9 and 15
 then raise exception 'בדקו את השם ומספר הטלפון'; end if;
 select exists(select 1 from members where phone=tel and status='approved') into approved;
 insert into players(full_name,phone,pos,status,approved_at)
 values(trim(p_full_name),tel,null,case when approved then 'approved' else 'pending' end,case when approved then now() end)
 on conflict(phone) do nothing;
 select * into v from players where phone=tel;
 return json_build_object('id',v.id,'full_name',v.full_name,'status',v.status);
end $$;
grant execute on function public.league_register(text,text) to anon,authenticated;

-- Individual votes stay private. Only the administrator needs the means for balancing.
create or replace function public.players_public()
 returns table(id uuid,full_name text,pos text,strong_foot text,rating numeric,ratings_count integer)
 language sql stable security definer set search_path=public,pg_temp as $$
 select p.id,p.full_name,p.pos,p.strong_foot,
   case when auth.uid() is not null then round(avg(r.score),2) end,
   case when auth.uid() is not null then count(r.score)::int else 0 end
 from players p left join player_ratings r on r.target_id=p.id
   and exists(select 1 from players rp where rp.id=r.rater_id and rp.status='approved')
 where p.status='approved' group by p.id order by p.full_name
$$;
select public.league_fill();
select cron.schedule('yarka-weekly-reservations','10 1 * * *','select public.league_fill()');
notify pgrst, 'reload schema';
commit;
