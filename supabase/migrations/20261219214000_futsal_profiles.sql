-- Keep a reported age with its reference date. No exact date of birth is needed.
begin;
set local lock_timeout = '5s';
alter table public.players
 add column age_years smallint check (age_years between 1 and 120),
 add column age_recorded_on date,
 add constraint players_age_reference check ((age_years is null) = (age_recorded_on is null));

-- Phone identification only needs completion flags. Ages stay in the private player table.
create or replace function public.player_lookup(p_phone text) returns json
 language sql stable security definer set search_path=public,pg_temp as $$
 select json_build_object('id',p.id,'full_name',p.full_name,'status',p.status,
   'needs_age',p.age_years is null and p.birth_year is null,'needs_foot',p.strong_foot is null)
 from public.players p where p.phone=public.yfl_norm_phone(p_phone)
$$;

create function public.league_register(p_full_name text,p_phone text,p_age integer,p_strong_foot text)
 returns json language plpgsql security definer set search_path=public,pg_temp as $$
declare
 v public.players%rowtype;
 tel text:=public.yfl_norm_phone(p_phone);
 new_name text:=btrim(coalesce(p_full_name,''));
 d date:=(now() at time zone 'Asia/Jerusalem')::date;
 approved boolean;
begin
 if tel is null or tel !~ '^[0-9]{9,15}$' then raise exception 'בדקו את מספר הטלפון'; end if;
 select * into v from public.players where phone=tel for update;
 if v.status='blocked' then return public.player_lookup(tel); end if;
 if v.id is null and length(new_name) not between 2 and 60 then raise exception 'בדקו את השם המלא'; end if;
 if v.age_years is null and v.birth_year is null and (p_age is null or p_age not between 1 and 120)
    then raise exception 'הזינו גיל תקין בשנים'; end if;
 if v.strong_foot is null and (p_strong_foot is null or p_strong_foot not in ('right','left','both'))
    then raise exception 'בחרו רגל חזקה'; end if;

 if v.id is null then
   select exists(select 1 from public.members where phone=tel and status='approved') into approved;
   insert into public.players(full_name,phone,age_years,age_recorded_on,strong_foot,status,approved_at)
   values(new_name,tel,p_age,d,p_strong_foot,case when approved then 'approved' else 'pending' end,case when approved then now() end)
   on conflict(phone) do nothing;
 elsif (v.age_years is null and v.birth_year is null) or v.strong_foot is null then
   -- Fill missing data once. A repeated signup must never overwrite a profile or approval.
   update public.players set
     age_years=case when age_years is null and birth_year is null then p_age else age_years end,
     age_recorded_on=case when age_years is null and birth_year is null then d else age_recorded_on end,
     strong_foot=coalesce(strong_foot,p_strong_foot)
   where id=v.id;
 end if;
 return public.player_lookup(tel);
end $$;

-- Remove public access to the superseded forms that let players omit required details.
revoke execute on function public.league_register(text,text), public.player_register(text,text,text,integer,text)
 from public,anon,authenticated;
revoke execute on function public.league_register(text,text,integer,text) from public;
grant execute on function public.league_register(text,text,integer,text), public.player_lookup(text) to anon,authenticated;

-- Keep the existing payload shape for clients. Only names and IDs are needed by guests.
create or replace function public.players_public()
 returns table(id uuid,full_name text,pos text,strong_foot text,rating numeric,ratings_count integer)
 language sql stable security definer set search_path=public,pg_temp as $$
 select p.id,p.full_name,null::text,null::text,
   case when auth.uid() is not null then round(avg(r.score),2) end,
   case when auth.uid() is not null then count(r.score)::int else 0 end
 from players p left join player_ratings r on r.target_id=p.id
   and exists(select 1 from players rp where rp.id=r.rater_id and rp.status='approved')
 where p.status='approved' group by p.id order by p.full_name
$$;
notify pgrst, 'reload schema';
commit;
