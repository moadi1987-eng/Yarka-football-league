-- Keep actual attendance private and independent of the public signup queue.
begin;
set local lock_timeout = '5s';

create table public.league_attendance (
  game_id uuid not null,
  player_id uuid not null,
  status text not null check (status in ('present','absent')),
  primary key (game_id,player_id),
  foreign key (game_id,player_id) references public.game_signups(game_id,player_id) on delete cascade
);
create table public.league_withdrawals (
  game_id uuid references public.games(id) on delete cascade,
  player_id uuid references public.players(id) on delete cascade,
  place integer not null check (place >= 0),
  primary key (game_id,player_id)
);
alter table public.league_attendance enable row level security;
alter table public.league_withdrawals enable row level security;
revoke all on public.league_attendance, public.league_withdrawals from public, anon, authenticated;

-- Share the same queue and eligibility rules for the admin list, writes and history.
-- A substitute can turn up, but an unused bench spot never counts as a no-show.
create function public.league_attendance_roster(p_game uuid)
returns table(player_id uuid, full_name text, queue_no bigint, place integer, started boolean, attendance text)
language sql stable set search_path = '' as $$
  with ranked as (
    select s.player_id, p.full_name::text, s.queue_no,
      greatest(0, row_number() over(order by s.queue_no) - least(18, g.max_players))::int as place,
      g.game_date + g.start_time::time <= (statement_timestamp() at time zone 'Asia/Jerusalem') as started
    from public.games g
    join public.game_signups s on s.game_id = g.id
    join public.players p on p.id = s.player_id and p.status = 'approved'
    where g.id = p_game and not g.cancelled and not g.series_paused
  )
  select r.player_id, r.full_name, r.queue_no, r.place, r.started,
    case when r.started and (r.place = 0 or a.status = 'present') then a.status end
  from ranked r
  left join public.league_attendance a on a.game_id = p_game and a.player_id = r.player_id
$$;
revoke all on function public.league_attendance_roster(uuid) from public, anon, authenticated;

-- The existing response RPC deletes a signup for both "leave" and "no".
-- Capture its place before removal, including direct roster edits. A late edit
-- is a correction after registration has closed. Rejoining supersedes withdrawal.
create function public.league_track_withdrawal()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    delete from public.league_withdrawals where game_id = new.game_id and player_id = new.player_id;
    return new;
  end if;
  insert into public.league_withdrawals(game_id,player_id,place)
    select old.game_id, old.player_id, r.place
    from public.league_attendance_roster(old.game_id) r
    where r.player_id = old.player_id and not r.started
  on conflict (game_id,player_id) do update set place = excluded.place;
  return old;
end;
$$;
revoke all on function public.league_track_withdrawal() from public, anon, authenticated;
create trigger league_signup_withdraw before delete on public.game_signups
  for each row execute function public.league_track_withdrawal();
create trigger league_signup_rejoin after insert on public.game_signups
  for each row execute function public.league_track_withdrawal();

create function public.admin_game_attendance(p_game uuid)
returns table(id uuid, full_name text, bench boolean, attendance text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.league_rating_admins where user_id = auth.uid()) then
    raise exception 'למנהלים בלבד' using errcode = '42501';
  end if;
  return query
    select r.player_id, r.full_name, r.place > 0, r.attendance
    from public.league_attendance_roster(p_game) r order by r.queue_no;
end;
$$;

create function public.admin_set_attendance(p_game uuid, p_player uuid, p_status text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  participant record;
begin
  if not exists (select 1 from public.league_rating_admins where user_id = auth.uid()) then
    raise exception 'למנהלים בלבד' using errcode = '42501';
  end if;
  if p_status is not null and p_status not in ('present','absent') then
    raise exception 'סימון הנוכחות אינו תקין' using errcode = '22023';
  end if;
  perform 1 from public.games where id = p_game for update;
  select * into participant from public.league_attendance_roster(p_game) where player_id = p_player;
  if not found then
    raise exception 'השחקן אינו רשום למשחק פעיל' using errcode = '22023';
  end if;
  if not participant.started then
    raise exception 'אפשר לסמן נוכחות רק לאחר תחילת המשחק' using errcode = '22023';
  end if;
  if participant.place > 0 and p_status = 'absent' then
    raise exception 'לא ניתן לסמן היעדרות לשחקן בהמתנה' using errcode = '22023';
  end if;
  if p_status is null then
    delete from public.league_attendance where game_id = p_game and player_id = p_player;
  else
    insert into public.league_attendance(game_id,player_id,status) values(p_game,p_player,p_status)
    on conflict (game_id,player_id) do update set status = excluded.status;
  end if;
  return json_build_object('ok',true);
end;
$$;
revoke all on function public.admin_game_attendance(uuid), public.admin_set_attendance(uuid,uuid,text)
  from public, anon, authenticated;
grant execute on function public.admin_game_attendance(uuid), public.admin_set_attendance(uuid,uuid,text)
  to authenticated;

-- Only the profile wrapper may expose this history. A withdrawal takes precedence
-- over a simultaneous decline, so every player has at most one result per game.
create function public.league_player_history(p_player uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with games_for_player as (
    select game_id from public.game_signups where player_id = p_player
    union select game_id from public.league_withdrawals where player_id = p_player
    union select game_id from public.league_declines where player_id = p_player
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'game_id', g.id, 'game_date', g.game_date, 'start_time', g.start_time,
    'end_time', g.end_time, 'field', g.field,
    'team', (select t ->> 'name'
      from jsonb_array_elements(case when jsonb_typeof(g.teams) = 'array' then g.teams else '[]'::jsonb end) t
      where t -> 'players' @> jsonb_build_array(jsonb_build_object('id',p_player)) limit 1),
    'place', coalesce(r.place, w.place, 0),
    'state', case
      when r.attendance is not null then r.attendance
      when r.place > 0 then 'waiting'
      when r.place = 0 then 'registered'
      when w.player_id is not null then 'cancelled'
      else 'declined' end,
    'started', g.game_date + g.start_time::time <= (statement_timestamp() at time zone 'Asia/Jerusalem')
  ) order by g.game_date desc, g.start_time::time desc, g.id), '[]'::jsonb)
  from games_for_player f
  join public.games g on g.id = f.game_id and not g.cancelled and not g.series_paused
  left join lateral public.league_attendance_roster(g.id) r on r.player_id = p_player
  left join public.league_withdrawals w on w.game_id = g.id and w.player_id = p_player
  left join public.league_declines d on d.game_id = g.id and d.player_id = p_player
  where r.player_id is not null or w.player_id is not null or d.player_id is not null
$$;
revoke all on function public.league_player_history(uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
