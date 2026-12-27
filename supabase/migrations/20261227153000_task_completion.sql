-- Finishing an inbox row acknowledges its current contents for this manager.
-- No approval, match milestone, lineup, attendance or notification is changed.
begin;
set local lock_timeout='5s';

create table public.league_task_completions (
  manager_id uuid not null references public.league_rating_admins(user_id) on delete cascade,
  game_id uuid references public.games(id) on delete cascade,
  kind text not null,
  version text not null,
  completed_at timestamptz not null default statement_timestamp(),
  unique nulls not distinct(manager_id,game_id,kind),
  check (case when game_id is null then kind in ('member','booking','player')
              else kind in ('confirmations','lineup','unmarked','unassigned','pending','results_pending') end)
);
alter table public.league_task_completions enable row level security;
revoke all on public.league_task_completions from public,anon,authenticated;

-- Keep the existing manager gate, date ranges, progress and request counts.
alter function public.admin_match_tasks(uuid) rename to league_task_feed;
revoke all on function public.league_task_feed(uuid) from public,anon,authenticated;

create function public.admin_match_tasks(p_game uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  feed jsonb:=public.league_task_feed(p_game);
  tasks jsonb;
begin
  if p_game is not null then return feed; end if;

  -- Compare identities as well as quantities. A replacement or an edited
  -- report must reappear even when the number of pending items is unchanged.
  with requests as (
    select 'member' as kind,id,xmin::text as rev from public.members where status='pending'
    union all select 'booking',id,xmin::text from public.registrations where status='pending'
    union all select 'player',id,xmin::text from public.players where status='pending'
  ), games as (
    select * from jsonb_to_recordset(feed->'matches') as g(
      id uuid,game_date date,start_time text,field text,started boolean,ended boolean,
      drawn boolean,closed boolean,roster int,capacity int,sides int,results_pending boolean)
  ), items as (
    select null::uuid as game_id,kind,jsonb_build_array(id,rev) as item from requests
    union all
    select g.id,work.kind,work.item
    from games g join public.games f on f.id=g.id
    cross join lateral public.league_attendance_roster(g.id) r
    left join public.league_promotions q on q.game_id=g.id and q.player_id=r.player_id
    cross join lateral (values
      ('confirmations',not g.started and r.place=0 and r.attendance is null and q.id is not null and q.confirmed_at is null,
        jsonb_build_array(r.player_id,q.id,q.xmin::text)),
      ('lineup',not g.started and not g.drawn and g.roster>=g.sides and (g.closed or g.roster>=g.capacity) and r.place=0,
        jsonb_build_array(r.player_id,r.queue_no,g.capacity,f.xmin::text)),
      ('unmarked',g.started and r.place=0 and r.attendance is null,jsonb_build_array(r.player_id,r.queue_no))
    ) as work(kind,active,item)
    where work.active
    union all
    -- Include everyone who actually played, even outside the starting roster.
    select g.id,work.kind,work.item
    from games g
    join public.league_attendance a on a.game_id=g.id and a.status='present'
    join public.players p on p.id=a.player_id and p.status='approved'
    left join public.league_match_reports m on m.game_id=a.game_id and m.player_id=a.player_id
    cross join lateral (values
      ('unassigned',a.team_no is null,jsonb_build_array(a.player_id,a.xmin::text)),
      ('pending',not m.approved,jsonb_build_array(a.player_id,m.revision,m.xmin::text))
    ) as work(kind,active,item)
    where g.started and work.active
    union all
    select g.id,'results_pending',to_jsonb(s.revision)
    from games g join public.league_rounds s on s.game_id=g.id
    where g.started and g.ended and g.results_pending
  ), versions as (
    select i.game_id,i.kind,md5(jsonb_build_array(i.game_id,i.kind,g.game_date,g.start_time,g.field,
      jsonb_agg(i.item order by i.item))::text) as version
    from items i left join games g on g.id=i.game_id
    group by i.game_id,i.kind,g.game_date,g.start_time,g.field
  )
  select coalesce(jsonb_agg(to_jsonb(v) || jsonb_build_object('done',c.version is not null)
    order by v.game_id,v.kind),'[]'::jsonb)
  into tasks from versions v left join public.league_task_completions c
    on c.manager_id=auth.uid() and c.game_id is not distinct from v.game_id
    and c.kind=v.kind and c.version=v.version;
  return feed || jsonb_build_object('tasks',tasks);
end $$;

create function public.admin_set_task_done(p_game uuid,p_kind text,p_version text,p_done boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  if p_done is null then raise exception 'פעולה חסרה' using errcode='22023'; end if;

  -- Serialize simultaneous requests from two devices for this account only.
  perform 1 from public.league_rating_admins where user_id=actor for no key update;
  if not exists (
    select from jsonb_array_elements(public.admin_match_tasks(null)->'tasks') t
    where (t->>'game_id')::uuid is not distinct from p_game
      and t->>'kind'=p_kind and t->>'version'=p_version
  ) then
    raise exception 'המשימה השתנתה. רעננו את הרשימה ונסו שוב.' using errcode='40001';
  end if;
  if p_done then
    insert into public.league_task_completions as c(manager_id,game_id,kind,version)
    values(actor,p_game,p_kind,p_version)
    on conflict(manager_id,game_id,kind) do update
      set version=excluded.version,completed_at=excluded.completed_at
      where c.version<>excluded.version;
  else
    delete from public.league_task_completions
    where manager_id=actor and game_id is not distinct from p_game and kind=p_kind and version=p_version;
  end if;
  return true;
end $$;

revoke all on function public.admin_match_tasks(uuid),public.admin_set_task_done(uuid,text,text,boolean)
  from public,anon,authenticated;
grant execute on function public.admin_match_tasks(uuid),public.admin_set_task_done(uuid,text,text,boolean)
  to authenticated;
notify pgrst,'reload schema';
commit;
