-- Award team wins to every present teammate, without fabricating a submission
-- or approving any of the player's individual statistics.
begin;
set local lock_timeout='5s';

-- Each qualifying result comes from an eligible approved report in this game.
-- Missing personal stats stay null. An approved zero is a real team result.
-- Legacy approved reports without a team still count only for their author.
create view public.league_match_credits with (security_invoker=true) as
  select a.game_id,a.player_id,r.goals,r.assists,r.saves,
         coalesce(t.approved_wins,r.wins) as wins
  from public.league_attendance a
  join public.players p on p.id=a.player_id and p.status='approved'
  left join public.league_eligible_reports r
    on r.game_id=a.game_id and r.player_id=a.player_id and r.approved
  left join public.league_team_results t on t.game_id=a.game_id and t.team_no=a.team_no
  where a.status='present' and (t.approved_wins is not null or r.approved);
revoke all on public.league_match_credits from public,anon,authenticated;

-- Exactly one bonus per match, including when a report is approved later.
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
    select c.player_id,
           avg(least(0.10,(coalesce(c.goals,0)+coalesce(c.assists,0))*0.02
                       +coalesce(c.saves,0)*0.005+c.wins*0.01)) as bonus
    from public.league_match_credits c
    where (select public.league_manager()) is true
    group by c.player_id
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
