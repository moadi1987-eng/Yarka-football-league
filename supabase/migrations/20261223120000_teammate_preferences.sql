-- Optional, unranked choices. Never join these to player directories or ratings.
begin;
set local lock_timeout='5s';

create table public.league_teammate_choices (
  player_id uuid not null references public.players(id) on delete cascade,
  teammate_id uuid not null references public.players(id) on delete cascade,
  slot smallint not null check(slot between 1 and 3),
  primary key (player_id,teammate_id),
  unique (player_id,slot),
  check(player_id<>teammate_id)
);
alter table public.league_teammate_choices enable row level security;
revoke all on public.league_teammate_choices from public,anon,authenticated;

create function public.league_teammate_preferences(p_player uuid,p_access text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform public.league_check_player(p_player,p_access,false);
  return (
    select jsonb_build_object(
      'choices',coalesce(jsonb_agg(jsonb_build_object('id',p.id,'full_name',p.full_name)
        order by p.full_name,p.id),'[]'::jsonb),
      'selected',coalesce(jsonb_agg(p.id order by c.slot) filter(where c.slot is not null),'[]'::jsonb)
    )
    from public.players p left join public.league_teammate_choices c
      on c.teammate_id=p.id and c.player_id=p_player
    where p.status='approved' and p.id<>p_player
  );
end $$;

create function public.league_save_teammate_preferences(
  p_player uuid,p_access text,p_selected uuid[],p_previous uuid[])
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  existing uuid[];
begin
  perform 1 from public.players where id=p_player for update;
  perform public.league_check_player(p_player,p_access,false);
  if p_selected is null or p_previous is null or cardinality(p_selected)>3 or cardinality(p_previous)>3
     or array_ndims(p_selected)>1 or array_ndims(p_previous)>1
     or cardinality(p_selected)<>(select count(*) from public.players
       where id=any(p_selected) and id<>p_player and status='approved') then
    raise exception 'אפשר לבחור עד שלושה שחקנים מאושרים שונים' using errcode='22023';
  end if;
  select coalesce(array_agg(c.teammate_id order by c.teammate_id),'{}'::uuid[]) into existing
    from public.league_teammate_choices c join public.players p on p.id=c.teammate_id
    where c.player_id=p_player and p.status='approved';
  if existing is distinct from array(select x from unnest(p_previous) x order by x) then
    raise exception 'הבחירה השתנתה. יש לרענן לפני השמירה' using errcode='40001';
  end if;
  delete from public.league_teammate_choices where player_id=p_player;
  insert into public.league_teammate_choices(player_id,teammate_id,slot)
    select p_player,member_id,n from unnest(p_selected) with ordinality t(member_id,n);
  return public.league_teammate_preferences(p_player,p_access);
end $$;

-- The client has already filtered the candidates for balance. Only return a
-- zero-based choice of candidate, without individual preferences or scores.
create function public.admin_select_balanced_lineup(p_game uuid,p_lineups jsonb)
returns integer language plpgsql stable security definer set search_path='' as $$
declare
  capacity integer;
  team_count integer;
  active uuid[];
  candidate jsonb;
  assigned uuid[];
  winner integer;
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  select g.max_players into capacity from public.games g
    where g.id=p_game and not g.cancelled and not g.series_paused and g.teams is null;
  if not found or jsonb_typeof(p_lineups) is distinct from 'array' then
    raise exception 'המשחק או החלוקה אינם זמינים' using errcode='22023';
  end if;
  team_count:=case when capacity=24 then 4 else 3 end;
  active:=public.league_roster(p_game,capacity);
  if jsonb_array_length(p_lineups) not between 1 and 64 or cardinality(active)<team_count then
    raise exception 'מספר חלוקות או שחקנים לא תקין' using errcode='22023';
  end if;
  for candidate in select value from jsonb_array_elements(p_lineups) loop
    if jsonb_typeof(candidate)<>'array' or jsonb_array_length(candidate)<>team_count
       or exists(select from jsonb_array_elements(candidate) t
          where jsonb_typeof(t)<>'array' or jsonb_array_length(t) not between
            cardinality(active)/team_count and (cardinality(active)+team_count-1)/team_count) then
      raise exception 'גודל הקבוצות אינו תקין' using errcode='22023';
    end if;
    select array_agg(member_id::uuid order by member_id::uuid) into assigned
      from jsonb_array_elements(candidate) team,
           lateral jsonb_array_elements_text(team) members(member_id);
    if assigned is distinct from active then
      raise exception 'הסגל השתנה' using errcode='22023';
    end if;
  end loop;

  -- Count each fulfilled choice once. Ties keep the original randomized order.
  with seats as (
    select draw,side,member_id::uuid as player_id
    from jsonb_array_elements(p_lineups) with ordinality d(lineup,draw)
    cross join lateral jsonb_array_elements(lineup) with ordinality s(team,side)
    cross join lateral jsonb_array_elements_text(team) m(member_id)
  )
  select (a.draw-1)::integer into winner
    from seats a
    left join public.league_teammate_choices c on c.player_id=a.player_id
    left join seats b on b.draw=a.draw and b.side=a.side and b.player_id=c.teammate_id
    group by a.draw order by count(b.player_id) desc,a.draw limit 1;
  return winner;
exception when invalid_text_representation then
  raise exception 'מזהה שחקן לא תקין' using errcode='22023';
end $$;

revoke all on function public.league_teammate_preferences(uuid,text),
  public.league_save_teammate_preferences(uuid,text,uuid[],uuid[]),
  public.admin_select_balanced_lineup(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.league_teammate_preferences(uuid,text),
  public.league_save_teammate_preferences(uuid,text,uuid[],uuid[]) to anon,authenticated;
grant execute on function public.admin_select_balanced_lineup(uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
