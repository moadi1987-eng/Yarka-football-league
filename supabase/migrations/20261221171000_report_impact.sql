-- Keep shared peer scores separate from the private weighted draw.
begin;
set local lock_timeout='5s';

create function public.admin_team_peer_averages()
returns table(player_id uuid,peer_average numeric)
language plpgsql stable security definer set search_path='' as $$
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  -- IDs distinguish duplicate names. Round only after averaging the teammates.
  return query
    select p.id,avg(r.score) filter(where voter.id is not null)
    from public.players p
    left join public.player_ratings r on r.target_id=p.id and r.rater_id<>p.id
    left join public.players voter on voter.id=r.rater_id and voter.status='approved'
    where p.status='approved' group by p.id;
end $$;

create function public.admin_pending_match_reports()
returns table(player_id uuid, full_name text, game_id uuid, game_date date, start_time text,
              goals integer, assists integer, saves integer, wins integer, revision integer)
language plpgsql stable security definer set search_path='' as $$
begin
  if public.league_manager() is not true then
    raise exception 'למנהלים בלבד' using errcode='42501';
  end if;
  return query
    select r.player_id,p.full_name::text,r.game_id,g.game_date,g.start_time::text,
           r.goals,r.assists,r.saves,r.wins,r.revision
    from public.league_eligible_reports r
    join public.players p on p.id=r.player_id
    join public.games g on g.id=r.game_id
    where not r.approved
    order by g.game_date desc, g.start_time desc, r.updated_at, r.player_id;
end $$;

revoke all on function public.admin_team_peer_averages(), public.admin_pending_match_reports()
  from public,anon,authenticated;
grant execute on function public.admin_team_peer_averages(), public.admin_pending_match_reports()
  to authenticated;

-- Keep existing voting weights and the public API. A report never creates a
-- rating, changes a vote count, or creates an advantage just for playing often.
create or replace function public.players_public()
returns table(id uuid,full_name text,pos text,strong_foot text,rating numeric,ratings_count integer)
language sql stable security definer set search_path='' as $$
  with votes as (
    select r.target_id,r.score,1 as weight from public.player_ratings r
      join public.players voter on voter.id=r.rater_id and voter.status='approved'
    union all
    select r.target_id,r.score,2 as weight from public.admin_player_ratings r
  ), totals as (
    select v.target_id,sum(v.score*v.weight)/sum(v.weight) as mean,count(*)::int as n
    from votes v where (select public.league_manager()) is true
    group by v.target_id
  ), performance as (
    select r.player_id,avg(least(0.10,(r.goals+r.assists)*0.02+r.saves*0.005+r.wins*0.01)) as bonus
    from public.league_eligible_reports r
    where r.approved and (select public.league_manager()) is true
    group by r.player_id
  )
  select p.id,p.full_name,null::text,null::text,
         case when t.mean is not null then least(5,t.mean+coalesce(b.bonus,0)) end,coalesce(t.n,0)
  from public.players p
  left join totals t on t.target_id=p.id
  left join performance b on b.player_id=p.id
  where p.status='approved' order by p.full_name
$$;

notify pgrst,'reload schema';
commit;
