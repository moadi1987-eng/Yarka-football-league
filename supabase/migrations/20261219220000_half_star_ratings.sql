-- Half-star scores and a separate authenticated manager vote for each player.
begin;
set local lock_timeout='5s';

-- Numeric without a scale prevents 3.49 from being rounded to a valid 3.5 on input.
drop function public.player_rate(text,uuid,integer);
drop function public.player_my_ratings(text);
alter table public.player_ratings alter column score type numeric using score::numeric;
alter table public.player_ratings add constraint player_ratings_half_step
 check (score is not null and score between 1 and 5 and mod(score,0.5)=0);

-- Only enroll the site's one existing, confirmed administrator. Future signups
-- do not inherit manager votes, and a remembered player phone grants no privileges.
create table public.league_rating_admins (
 user_id uuid primary key references auth.users(id) on delete cascade
);
create table public.admin_player_ratings (
 admin_id uuid not null references public.league_rating_admins(user_id) on delete cascade,
 target_id uuid not null references public.players(id) on delete cascade,
 score numeric not null check(score between 1 and 5 and mod(score,0.5)=0),
 updated_at timestamptz not null default now(),
 primary key(admin_id,target_id)
);
alter table public.league_rating_admins enable row level security;
alter table public.admin_player_ratings enable row level security;
revoke all on public.league_rating_admins, public.admin_player_ratings from public, anon, authenticated;
do $$
declare n integer;
begin
 insert into public.league_rating_admins(user_id)
 select id from auth.users where email_confirmed_at is not null and deleted_at is null and is_anonymous is not true;
 get diagnostics n=row_count;
 if n<>1 then raise exception 'Expected exactly one confirmed league administrator'; end if;
end $$;

create function public.player_rate(p_phone text,p_target uuid,p_score numeric) returns json
 language plpgsql security definer set search_path=public,pg_temp as $$
declare v_rater uuid;
begin
 if p_score is null or p_score not between 1 and 5 or mod(p_score,0.5)<>0 then
    raise exception 'יש לבחור דירוג מ־1 עד 5 בקפיצות של חצי כוכב';
 end if;
 select id into v_rater from public.players where phone=public.yfl_norm_phone(p_phone) and status='approved';
 if v_rater is null then raise exception 'רק שחקן מאושר יכול לדרג'; end if;
 if v_rater=p_target then raise exception 'אי אפשר לדרג את עצמך'; end if;
 if not exists(select 1 from public.players where id=p_target and status='approved') then raise exception 'השחקן לא נמצא'; end if;
 insert into public.player_ratings(rater_id,target_id,score) values (v_rater,p_target,p_score)
 on conflict(rater_id,target_id) do update set score=excluded.score,updated_at=now();
 return json_build_object('ok',true);
end $$;
create function public.player_my_ratings(p_phone text) returns table(target_id uuid,score numeric)
 language sql stable security definer set search_path=public,pg_temp as $$
 select r.target_id,r.score from public.player_ratings r join public.players p on p.id=r.rater_id
 where p.phone=public.yfl_norm_phone(p_phone) and p.status='approved'
$$;

create function public.admin_rate_player(p_target uuid,p_score numeric) returns json
 language plpgsql security definer set search_path=public,pg_temp as $$
declare manager uuid:=auth.uid();
begin
 if not exists(select 1 from public.league_rating_admins where user_id=manager) then
   raise exception 'רק מנהל יכול לשמור דירוג מנהל';
 end if;
 if p_score is null or p_score not between 1 and 5 or mod(p_score,0.5)<>0 then
   raise exception 'יש לבחור דירוג מ־1 עד 5 בקפיצות של חצי כוכב';
 end if;
 if not exists(select 1 from public.players where id=p_target and status='approved') then raise exception 'השחקן לא נמצא'; end if;
 insert into public.admin_player_ratings(admin_id,target_id,score) values(manager,p_target,p_score)
 on conflict(admin_id,target_id) do update set score=excluded.score,updated_at=now();
 return json_build_object('ok',true);
end $$;
create function public.admin_my_ratings() returns table(target_id uuid,score numeric)
 language sql stable security definer set search_path=public,pg_temp as $$
 select r.target_id,r.score from public.admin_player_ratings r where r.admin_id=auth.uid()
$$;

-- Preserve the public function signature. Only the administrator receives the
-- weighted means. Count actual votes, and round only in the UI, never in the draw.
create or replace function public.players_public()
 returns table(id uuid,full_name text,pos text,strong_foot text,rating numeric,ratings_count integer)
 language sql stable security definer set search_path=public,pg_temp as $$
 with votes as (
   select r.target_id,r.score,1 as weight from public.player_ratings r
     join public.players voter on voter.id=r.rater_id and voter.status='approved'
   union all
   select r.target_id,r.score,2 as weight from public.admin_player_ratings r
 ), totals as (
   select v.target_id,sum(v.score*v.weight)/sum(v.weight) as mean,count(*)::int as n
   from votes v where exists(select 1 from public.league_rating_admins a where a.user_id=auth.uid())
   group by v.target_id
 )
 select p.id,p.full_name,null::text,null::text,t.mean,coalesce(t.n,0)
 from public.players p left join totals t on t.target_id=p.id
 where p.status='approved' order by p.full_name
$$;
revoke execute on function public.admin_rate_player(uuid,numeric),public.admin_my_ratings() from public,anon;
grant execute on function public.admin_rate_player(uuid,numeric),public.admin_my_ratings() to authenticated;
revoke execute on function public.player_rate(text,uuid,numeric),public.player_my_ratings(text) from public;
grant execute on function public.player_rate(text,uuid,numeric),public.player_my_ratings(text) to anon,authenticated;
notify pgrst,'reload schema';
commit;
