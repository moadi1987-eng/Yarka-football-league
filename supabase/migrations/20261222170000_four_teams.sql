-- A manager opts one game into four teams by setting max_players to 24.
-- Smaller matches and existing weekly reservations keep their original limits.
begin;
set local lock_timeout='5s';

create function public.league_match_capacity(p_max integer)
returns integer language sql immutable set search_path='' as $$
  select case when p_max=24 then 24 when p_max between 1 and 17 then p_max else 18 end
$$;
revoke all on function public.league_match_capacity(integer) from public,anon,authenticated;

-- The bench trigger also uses this roster when the manager changes max_players.
-- Choose by arrival order, then sort IDs for exact set comparison on publication.
create or replace function public.league_roster(p_game uuid,p_limit int)
returns uuid[] language sql stable set search_path='' as $$
  select coalesce(array_agg(q.player_id order by q.player_id),'{}'::uuid[]) from (
    select s.player_id from public.game_signups s
    join public.players p on p.id=s.player_id and p.status='approved'
    where s.game_id=p_game order by s.queue_no limit public.league_match_capacity(p_limit)
  ) q
$$;

create or replace function public.league_lineup_ok(p_teams jsonb,p_game uuid,p_max int)
returns boolean language plpgsql stable set search_path='' as $$
declare
  team_count integer:=case when p_max=24 then 4 else 3 end;
  min_size integer;
  max_size integer;
  ids uuid[];
begin
  if p_teams is null then return true; end if;
  if jsonb_typeof(p_teams)<>'array' or jsonb_array_length(p_teams)<>team_count then return false; end if;
  if exists(select 1 from jsonb_array_elements(p_teams) t
            where jsonb_typeof(t->'players') is distinct from 'array') then return false; end if;
  select min(jsonb_array_length(t->'players')),max(jsonb_array_length(t->'players'))
    into min_size,max_size from jsonb_array_elements(p_teams) t;
  if min_size<1 or max_size>6 or max_size-min_size>1 then return false; end if;
  select array_agg((pl->>'id')::uuid order by (pl->>'id')::uuid) into ids
    from jsonb_array_elements(p_teams) t, lateral jsonb_array_elements(t->'players') pl;
  return ids=public.league_roster(p_game,p_max);
exception when invalid_text_representation then
  return false;
end $$;

-- Recheck the lock in the same write, even if another device just published a draw.
create or replace function public.league_validate_teams() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and new.max_players is distinct from old.max_players and old.teams is not null then
    raise exception 'יש לבטל את החלוקה הנעולה לפני שינוי מספר הקבוצות' using errcode='22023';
  end if;
  if not public.league_lineup_ok(new.teams,new.id,new.max_players) then
    raise exception 'הסגל השתנה. רענן וחלק מחדש לפני הפרסום';
  end if;
  return new;
end $$;
drop trigger league_validate_teams on public.games;
create trigger league_validate_teams before insert or update of teams,max_players on public.games
  for each row execute function public.league_validate_teams();

create or replace function public.league_respond(p_phone text,p_game uuid,p_response text)
returns json language plpgsql security definer set search_path='' as $$
declare
  pid uuid;
  g public.games%rowtype;
  pos integer;
begin
  select id into pid from public.players where phone=public.yfl_norm_phone(p_phone) and status='approved';
  if pid is null then raise exception 'נדרש אישור שחקן'; end if;
  select * into g from public.games where id=p_game for update;
  if not found or g.cancelled or g.series_paused then raise exception 'המשחק אינו זמין'; end if;
  if g.status<>'open' or (g.game_date+g.start_time::time)<=(clock_timestamp() at time zone 'Asia/Jerusalem') then
    raise exception 'הרישום למשחק סגור';
  end if;
  if g.opens_at is not null and clock_timestamp()<g.opens_at then raise exception 'ההרשמה טרם נפתחה'; end if;
  if p_response='yes' then
    insert into public.game_signups(game_id,player_id) values(g.id,pid) on conflict do nothing;
    select count(*) into pos from public.game_signups s
      join public.players p on p.id=s.player_id and p.status='approved'
      where s.game_id=g.id and s.queue_no<=(
        select queue_no from public.game_signups where game_id=g.id and player_id=pid);
  elsif p_response in ('no','clear') then
    delete from public.game_signups where game_id=g.id and player_id=pid;
    if p_response='no' then
      insert into public.league_declines(game_id,player_id) values(g.id,pid) on conflict do nothing;
    else
      delete from public.league_declines where game_id=g.id and player_id=pid;
    end if;
  else raise exception 'תגובה לא תקינה'; end if;
  return json_build_object('ok',true,'position',pos,'bench',greatest(0,pos-public.league_match_capacity(g.max_players)));
end $$;

-- Profiles, match reports and attendance all derive eligibility from this queue.
create or replace function public.league_attendance_roster(p_game uuid)
returns table(player_id uuid, full_name text, queue_no bigint, place integer, started boolean, attendance text)
language sql stable set search_path='' as $$
  with ranked as (
    select s.player_id,p.full_name::text,s.queue_no,
      greatest(0,row_number() over(order by s.queue_no)-public.league_match_capacity(g.max_players))::int as place,
      g.game_date+g.start_time::time <= (statement_timestamp() at time zone 'Asia/Jerusalem') as started
    from public.games g
    join public.game_signups s on s.game_id=g.id
    join public.players p on p.id=s.player_id and p.status='approved'
    where g.id=p_game and not g.cancelled and not g.series_paused
  )
  select r.player_id,r.full_name,r.queue_no,r.place,r.started,
    case when r.started and (r.place=0 or a.status='present') then a.status end
  from ranked r
  left join public.league_attendance a on a.game_id=p_game and a.player_id=r.player_id
$$;

create or replace function public.league_next_match()
returns table(id uuid, game_date date, start_time text, end_time text, field text,
              max_players integer, status text, opens_at timestamptz, signup_count integer, server_now timestamptz)
language sql stable security definer set search_path='' as $$
  select g.id,g.game_date,g.start_time,g.end_time,g.field,public.league_match_capacity(g.max_players),
         g.status,g.opens_at,
         (select count(*)::integer from public.game_signups s
          join public.players p on p.id=s.player_id and p.status='approved'
          where s.game_id=g.id),
         statement_timestamp()
  from public.games g
  where not g.cancelled and not g.series_paused
    and g.game_date+g.start_time::time > (statement_timestamp() at time zone 'Asia/Jerusalem')
  order by g.game_date,g.start_time,g.id
  limit 1
$$;
notify pgrst,'reload schema';
commit;
