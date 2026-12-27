-- One read for the private manager queue, or the focused game's milestones.
begin;
set local lock_timeout='5s';

create function public.admin_match_tasks(p_game uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  stamp constant timestamptz := statement_timestamp();
  today constant date := (stamp at time zone 'Asia/Jerusalem')::date;
  result jsonb;
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  with fixtures as (
    select g.*, public.league_report_window(g) as period
    from public.games g
    where not g.cancelled and not g.series_paused
      and (case when p_game is not null then g.id=p_game else
        g.game_date between today-30 and today+35
        or exists(select 1 from public.league_eligible_reports m where m.game_id=g.id and not m.approved)
      end)
  ), matches as (
    select g.id,g.game_date,g.start_time,g.field,
      (g.opens_at is null or g.opens_at<=stamp or stamp>=lower(g.period)) as opened,
      (g.status='closed' or stamp>=lower(g.period)) as closed,
      stamp>=lower(g.period) as started,
      stamp>=upper(g.period)-interval '24 hours' as ended,
      stamp>=upper(g.period) as expired, upper(g.period) as deadline,
      (g.teams is not null and public.league_lineup_ok(g.teams,g.id,g.max_players) is true) as drawn,
      case when g.max_players=24 then 4 else 3 end as sides,
      public.league_match_capacity(g.max_players) as capacity,
      s.*, w.*
    from fixtures g
    cross join lateral (
      select count(*) filter(where r.place=0) as roster,
        count(*) filter(where r.place=0 and r.attendance is null) as unmarked,
        count(*) filter(where r.place=0 and r.attendance is null
          and q.id is not null and q.confirmed_at is null) as confirmations
      from public.league_attendance_roster(g.id) r
      left join public.league_promotions q on q.game_id=g.id and q.player_id=r.player_id
    ) s
    cross join lateral (
      select count(*) as present, count(*) filter(where a.team_no is null) as unassigned,
        count(m.player_id) as reported, count(*) filter(where m.approved=false) as pending
      from public.league_attendance a
      join public.players p on p.id=a.player_id and p.status='approved'
      left join public.league_match_reports m on m.game_id=a.game_id and m.player_id=a.player_id
      where a.game_id=g.id and a.status='present' and stamp>=lower(g.period)
    ) w
  )
  select jsonb_build_object('now',stamp,'matches',coalesce(jsonb_agg(to_jsonb(m)
    order by m.game_date desc,m.start_time desc,m.id),'[]'::jsonb)) into result from matches m;
  if p_game is null then
    result := result || jsonb_build_object('requests',(
      select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) from (
        select kind,count(*) as total,min(id::text) as target from (
          select 'member' as kind,id from public.members where status='pending'
          union all select 'booking',id from public.registrations where status='pending'
          union all select 'player',id from public.players where status='pending'
        ) pending group by kind
      ) r
    ));
  end if;
  return result;
end $$;

-- The client submits the exact unmarked roster it saw. A stale list never
-- confirms a new arrival or overrides another manager's correction.
create function public.admin_mark_roster_present(p_game uuid,p_expected uuid[])
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  unmarked uuid[];
  changed int;
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  perform 1 from public.games g where g.id=p_game and not g.cancelled and not g.series_paused
    and lower(public.league_report_window(g))<=statement_timestamp() for update;
  if not found then
    raise exception 'המשחק אינו זמין לסימון נוכחות' using errcode='22023';
  end if;
  select array_agg(r.player_id order by r.queue_no) into unmarked
    from public.league_attendance_roster(p_game) r
    where r.started and r.place=0 and r.attendance is null;
  if unmarked is null or unmarked is distinct from p_expected then
    raise exception 'הסגל או הנוכחות השתנו. בדקו את הרשימה המעודכנת' using errcode='40001';
  end if;
  insert into public.league_attendance(game_id,player_id,status)
    select p_game,id,'present' from unnest(unmarked) as u(id)
    on conflict (game_id,player_id) do nothing;
  get diagnostics changed = row_count;
  if changed<>cardinality(unmarked) then
    raise exception 'הנוכחות השתנתה. יש לרענן את הרשימה' using errcode='40001';
  end if;
  return jsonb_build_object('marked',changed);
end $$;

revoke all on function public.admin_match_tasks(uuid),public.admin_mark_roster_present(uuid,uuid[])
  from public,anon,authenticated;
grant execute on function public.admin_match_tasks(uuid),public.admin_mark_roster_present(uuid,uuid[])
  to authenticated;
notify pgrst,'reload schema';
commit;
