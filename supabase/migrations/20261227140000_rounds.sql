-- Compact manager-only scorebook. A tie's winner records the shootout
-- decision separately from the goals scored during normal play.
begin;
set local lock_timeout='5s';

create table public.league_rounds (
  game_id uuid primary key references public.games(id) on delete cascade,
  revision integer not null check(revision>0),
  team_count integer not null check(team_count in (3,4)),
  queue integer[] not null check(cardinality(queue)=team_count),
  rounds jsonb not null default '[]' check(jsonb_typeof(rounds)='array'),
  prior_queues jsonb not null default '[]' check(jsonb_typeof(prior_queues)='array'),
  finalized boolean not null default false,
  check(jsonb_array_length(rounds)=jsonb_array_length(prior_queues)),
  check(not finalized or jsonb_array_length(rounds)>0)
);
alter table public.league_rounds enable row level security;
revoke all on public.league_rounds from public,anon,authenticated;

-- Match the published opening draw. Only a complete pair is authoritative.
create function public.league_opening_queue(p_teams jsonb,p_count integer)
returns integer[] language sql immutable set search_path='' as $$
  with sides as (
    select n,coalesce(p_teams->(n-1)->'opens_match'='true'::jsonb,false) as first_up
    from generate_series(1,p_count) n
  )
  select case when count(*) filter(where first_up)=2
    then array_agg(n order by first_up desc,n) else array_agg(n order by n) end
  from sides
$$;

-- The game row serializes changes to the draw, the number of teams and scores.
-- Preserve a custom queue across unrelated lineup edits. An actual opening
-- change before the first result invalidates old clients, even at revision 0.
create function public.league_sync_round_queue()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  old_count integer:=case when old.max_players=24 then 4 else 3 end;
  new_count integer:=case when new.max_players=24 then 4 else 3 end;
  new_queue integer[]:=public.league_opening_queue(new.teams,new_count);
begin
  if new_queue=public.league_opening_queue(old.teams,old_count) then return null; end if;
  insert into public.league_rounds as scores(game_id,revision,team_count,queue)
  values(new.id,1,new_count,new_queue)
  on conflict (game_id) do update
    set revision=scores.revision+1,team_count=excluded.team_count,queue=excluded.queue
    where scores.rounds='[]'::jsonb;
  if not found and old_count<>new_count then
    raise exception 'כבר הוזנו תוצאות. אי אפשר לשנות את מספר הקבוצות לפני ביטול התוצאות.' using errcode='22023';
  end if;
  return null;
end $$;
create trigger league_sync_round_queue after update of teams,max_players on public.games
  for each row when (new.teams is distinct from old.teams or new.max_players is distinct from old.max_players)
  execute function public.league_sync_round_queue();

create function public.admin_rounds(p_game uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  result jsonb;
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  select jsonb_build_object(
    'revision',coalesce(s.revision,0),'rounds',coalesce(s.rounds,'[]'::jsonb),
    'finalized',coalesce(s.finalized,false),'team_count',f.sides,
    'queue',coalesce(s.queue,public.league_opening_queue(g.teams,f.sides)),
    'started',statement_timestamp()>=lower(f.period),
    'ended',statement_timestamp()>=upper(f.period)-interval '24 hours'
  ) into result
  from public.games g
  cross join lateral (select public.league_report_window(g) as period,
    case when g.max_players=24 then 4 else 3 end as sides) f
  left join public.league_rounds s on s.game_id=g.id
  where g.id=p_game and not g.cancelled and not g.series_paused;
  if not found then
    raise exception 'המשחק אינו זמין' using errcode='22023';
  end if;
  return result;
end $$;

create function public.admin_update_rounds(p_game uuid,p_revision integer,p_action text,p_round jsonb default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  g public.games%rowtype;
  s public.league_rounds%rowtype;
  n integer;
  ga integer;
  gb integer;
  winner integer;
  loser integer;
  replacement integer[];
  fields constant text[]:=array['a','b','ga','gb','winner'];
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  select * into g from public.games
    where id=p_game and not cancelled and not series_paused for update;
  if not found or statement_timestamp()<lower(public.league_report_window(g)) then
    raise exception 'אפשר לעדכן תוצאות רק מתחילת משחק פעיל' using errcode='22023';
  end if;

  select * into s from public.league_rounds where game_id=p_game for update;
  if not found then
    s.game_id:=p_game;
    s.revision:=0;
    s.team_count:=case when g.max_players=24 then 4 else 3 end;
    s.queue:=public.league_opening_queue(g.teams,s.team_count);
    s.rounds:='[]';
    s.prior_queues:='[]';
    s.finalized:=false;
  end if;
  if p_revision is distinct from s.revision then
    raise exception 'התוצאות השתנו. יש לרענן ולבדוק את הרשימה.' using errcode='40001';
  end if;
  if s.finalized and p_action is distinct from 'reopen' then
    raise exception 'יש לפתוח את התוצאות לעריכה לפני ביצוע שינוי' using errcode='22023';
  end if;
  n:=jsonb_array_length(s.rounds);

  case p_action
  when 'add' then
    if jsonb_typeof(p_round) is distinct from 'object' or not (p_round ?& fields)
      or (p_round-fields)<>'{}'::jsonb then
      raise exception 'תוצאה חסרה או לא תקינה' using errcode='22023';
    end if;
    if exists(select from jsonb_each(p_round) where jsonb_typeof(value)<>'number' or value::text !~ '^[0-4]$') then
      raise exception 'יש לבחור קבוצות ותוצאה במספרים שלמים' using errcode='22023';
    end if;
    if (p_round->>'a')::integer<>s.queue[1] or (p_round->>'b')::integer<>s.queue[2] then
      raise exception 'הקבוצות אינן תואמות לתור המשחק' using errcode='22023';
    end if;
    ga:=(p_round->>'ga')::integer;
    gb:=(p_round->>'gb')::integer;
    winner:=(p_round->>'winner')::integer;
    if ga>2 or gb>2 or (ga=2 and gb=2)
      or winner not in (s.queue[1],s.queue[2])
      or (ga>gb and winner<>s.queue[1]) or (ga<gb and winner<>s.queue[2]) then
      raise exception 'יש לבדוק את התוצאה והמנצחת. בתיקו בוחרים מי ניצחה בפנדלים.' using errcode='22023';
    end if;
    s.rounds:=s.rounds||jsonb_build_array(p_round);
    s.prior_queues:=s.prior_queues||jsonb_build_array(s.queue);
    loser:=case when winner=s.queue[1] then s.queue[2] else s.queue[1] end;
    s.queue:=array[winner]||s.queue[3:s.team_count]||array[loser];
  when 'order' then
    if jsonb_typeof(p_round) is distinct from 'object'
      or jsonb_typeof(p_round->'queue') is distinct from 'array' or p_round-'queue'<>'{}'::jsonb then
      raise exception 'סדר קבוצות חסר' using errcode='22023';
    end if;
    if jsonb_array_length(p_round->'queue')<>s.team_count or exists(
      select from jsonb_array_elements(p_round->'queue') where jsonb_typeof(value)<>'number' or value::text !~ '^[1-4]$'
    ) then
      raise exception 'סדר הקבוצות אינו תקין' using errcode='22023';
    end if;
    replacement:=array(select value::integer from jsonb_array_elements_text(p_round->'queue'));
    if not (replacement @> s.queue) or (n>0 and replacement[1]<>s.queue[1]) then
      raise exception 'כל קבוצה מופיעה פעם אחת והמנצחת נשארת ראשונה' using errcode='22023';
    end if;
    s.queue:=replacement;
  when 'undo' then
    if n=0 then raise exception 'אין תוצאה לביטול' using errcode='22023'; end if;
    s.queue:=array(select value::integer from jsonb_array_elements_text(s.prior_queues->(n-1)));
    s.prior_queues:=s.prior_queues-(n-1);
    s.rounds:=s.rounds-(n-1);
  when 'finalize' then
    if n=0 or statement_timestamp()<upper(public.league_report_window(g))-interval '24 hours' then
      raise exception 'אפשר לאשר את התוצאות רק בסיום המשחק ולאחר הזנת תוצאה' using errcode='22023';
    end if;
    s.finalized:=true;
  when 'reopen' then
    if not s.finalized then raise exception 'התוצאות כבר פתוחות' using errcode='22023'; end if;
    s.finalized:=false;
  else
    raise exception 'פעולה לא תקינה' using errcode='22023';
  end case;

  s.revision:=s.revision+1;
  insert into public.league_rounds select s.*
    on conflict (game_id) do update set revision=excluded.revision,queue=excluded.queue,
      rounds=excluded.rounds,prior_queues=excluded.prior_queues,finalized=excluded.finalized;
  return public.admin_rounds(p_game);
end $$;

revoke all on function public.league_opening_queue(jsonb,integer),public.league_sync_round_queue(),
  public.admin_rounds(uuid),public.admin_update_rounds(uuid,integer,text,jsonb)
  from public,anon,authenticated;
grant execute on function public.admin_rounds(uuid),public.admin_update_rounds(uuid,integer,text,jsonb)
  to authenticated;
notify pgrst,'reload schema';
commit;
