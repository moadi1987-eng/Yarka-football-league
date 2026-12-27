-- Read a single finished match in one consistent snapshot. Only category
-- leaders need names. Attendance gaps stay private in the manager preview.
begin;
set local lock_timeout='5s';

create function public.admin_match_digest(p_game uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  fixture public.games%rowtype;
  result jsonb;
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;

  select * into fixture from public.games g
    where g.id=p_game and not g.cancelled and not g.series_paused
      and statement_timestamp() >= upper(public.league_report_window(g))-interval '24 hours';
  if not found then
    raise exception 'הסיכום זמין רק למשחק שהסתיים' using errcode='22023';
  end if;

  with roster as (
    select r.player_id,r.full_name,r.place,r.attendance,a.team_no,
      m.approved,m.goals,m.assists,m.saves
    from public.league_attendance_roster(p_game) r
    left join public.league_attendance a on a.game_id=p_game and a.player_id=r.player_id
    left join public.league_eligible_reports m on m.game_id=p_game and m.player_id=r.player_id
  ), stats as (
    select r.player_id,r.full_name,s.category,s.value,
      max(s.value) over (partition by s.category) as best
    from roster r
    cross join lateral (values ('goals',r.goals),('assists',r.assists),('saves',r.saves)) s(category,value)
    where r.approved
  ), categories as (
    select category,jsonb_build_object(
      'total',sum(value),'best',max(value),
      'leaders',coalesce(jsonb_agg(full_name order by full_name,player_id)
        filter(where value=best and value>0),'[]'::jsonb)
    ) as summary from stats group by category
  )
  select jsonb_build_object(
    'game_date',fixture.game_date,'start_time',to_char(fixture.start_time::time,'HH24:MI'),
    'present',count(*) filter(where attendance='present'),
    'unmarked',count(*) filter(where place=0 and attendance is null),
    'unassigned',count(*) filter(where attendance='present' and team_no is null),
    'pending',count(*) filter(where approved=false),
    'approved',count(*) filter(where approved),
    'stats',(select jsonb_object_agg(category,summary) from categories),
    -- One approved minimum per actual team. A missing result is not zero.
    'wins',(select jsonb_agg(t.approved_wins order by n)
      from generate_series(1,case when fixture.max_players=24 then 4 else 3 end) as teams(n)
      left join public.league_team_results t on t.game_id=p_game and t.team_no=n)
  ) into result from roster;
  return result;
end $$;
revoke all on function public.admin_match_digest(uuid) from public,anon,authenticated;
grant execute on function public.admin_match_digest(uuid) to authenticated;

notify pgrst,'reload schema';
commit;
