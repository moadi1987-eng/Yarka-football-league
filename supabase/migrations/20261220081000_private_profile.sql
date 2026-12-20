-- One private card per player, separate from the public lineup.
begin;
set local lock_timeout='5s';
alter table public.players add column preferred_role text
 check(preferred_role in ('all','goalkeeper','defender','midfielder','forward')),
 add column profile_requested_at timestamptz;

create table public.league_player_private(
 player_id uuid primary key references public.players(id) on delete cascade,
 avatar text,
 challenge bytea, expires_at timestamptz, attempts smallint not null default 0
);
create table public.league_player_devices(
 session_hash bytea primary key, player_id uuid not null references public.players(id) on delete cascade,
 expires_at timestamptz not null default (now()+interval '365 days')
);
create index league_devices_by_player on public.league_player_devices(player_id);
alter table public.league_player_private enable row level security;
alter table public.league_player_devices enable row level security;
revoke all on public.league_player_private,public.league_player_devices from public,anon,authenticated;

create function public.league_manager() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from public.league_rating_admins where user_id=auth.uid())
$$;
revoke execute on function public.league_manager() from public,anon;
grant execute on function public.league_manager() to authenticated;
-- A signed-in account alone cannot access or modify the directory.
create policy profile_manager_only on public.players as restrictive for all to authenticated
 using ((select public.league_manager())) with check ((select public.league_manager()));

create function public.league_check_player(p_player uuid,p_access text,p_admin boolean) returns void
 language plpgsql stable security definer set search_path='' as $$
begin
 if p_admin is true then
   if public.league_manager() then return; end if;
 elsif exists(select from public.league_player_devices d join public.players p on p.id=d.player_id
   where d.player_id=p_player and p.status='approved' and d.expires_at>now()
     and d.session_hash=sha256(convert_to(p_access,'UTF8'))) then return;
 end if;
 raise exception 'נדרש קוד כניסה' using errcode='42501';
end $$;
revoke all on function public.league_check_player(uuid,text,boolean) from public,anon,authenticated;

create function public.league_request_code(p_phone text) returns void
 language sql security definer set search_path='' as $$
 update public.players set profile_requested_at=now()
 where phone=public.yfl_norm_phone(p_phone) and status='approved'
   and (profile_requested_at is null or profile_requested_at<now()-interval '1 hour')
$$;

create function public.admin_profile_code(p_player uuid) returns jsonb
 language plpgsql security definer set search_path='' as $$
declare recipient public.players%rowtype; passcode text;
begin
 perform public.league_check_player(p_player,null,true);
 select * into strict recipient from public.players where id=p_player and status='approved' for update;
 passcode:=lpad(((('x'||left(gen_random_uuid()::text,8))::bit(32)::bigint%100000000))::text,8,'0');
 insert into public.league_player_private(player_id,challenge,expires_at,attempts)
 values(p_player,sha256(convert_to(p_player::text||passcode,'UTF8')),now()+interval '24 hours',0)
 on conflict(player_id) do update set challenge=excluded.challenge,expires_at=excluded.expires_at,attempts=0;
 update public.players set profile_requested_at=null where id=p_player and profile_requested_at is not null;
 return jsonb_build_object('phone',recipient.phone,'full_name',recipient.full_name,'code',passcode);
end $$;
revoke execute on function public.admin_profile_code(uuid) from public,anon;
grant execute on function public.admin_profile_code(uuid) to authenticated;

create function public.league_redeem_code(p_phone text,p_code text) returns text
 language plpgsql security definer set search_path='' as $$
declare pid uuid; valid_hash bytea; token text;
begin
 select id into pid from public.players where phone=public.yfl_norm_phone(p_phone) and status='approved' for update;
 if pid is null or p_code is null or p_code !~ '^[0-9]{8}$' then return null; end if;
 update public.league_player_private set attempts=attempts+1
  where player_id=pid and challenge is not null and expires_at>clock_timestamp() and attempts<5
  returning challenge into valid_hash;
 if not found or valid_hash<>sha256(convert_to(pid::text||p_code,'UTF8')) then return null; end if;
 update public.league_player_private set challenge=null,expires_at=null where player_id=pid;
 delete from public.league_player_devices where player_id=pid and expires_at<=now();
 token:=gen_random_uuid()::text;
 insert into public.league_player_devices(session_hash,player_id) values(sha256(convert_to(token,'UTF8')),pid);
 return token;
end $$;

create function public.league_forget_device(p_access text) returns void
 language sql security definer set search_path='' as $$
 delete from public.league_player_devices where session_hash=sha256(convert_to(p_access,'UTF8'))
$$;
create function public.league_reset_player_devices() returns trigger
 language plpgsql security definer set search_path='' as $$
begin
 if new.phone is distinct from old.phone or new.status is distinct from old.status then
   delete from public.league_player_devices where player_id=new.id;
   update public.league_player_private set challenge=null,expires_at=null where player_id=new.id;
   new.profile_requested_at:=null;
 end if;
 return new;
end $$;
revoke execute on function public.league_reset_player_devices() from public,anon,authenticated;
create trigger league_reset_devices before update of phone,status on public.players
 for each row execute function public.league_reset_player_devices();

create function public.league_profile(p_player uuid,p_access text,p_admin boolean) returns jsonb
 language plpgsql stable security definer set search_path='' as $$
declare result jsonb; today date:=(now() at time zone 'Asia/Jerusalem')::date;
begin
 perform public.league_check_player(p_player,p_access,p_admin);
 select jsonb_build_object(
  'id',p.id,'full_name',p.full_name,'phone',p.phone,'status',p.status,'created_at',p.created_at,
  'age',case when p.age_years is not null then p.age_years+greatest(0,extract(year from age(today,p.age_recorded_on))::integer)
         else extract(year from today)::integer-p.birth_year end,
  'strong_foot',p.strong_foot,'role',p.preferred_role,'avatar',d.avatar,
  'history',public.league_player_history(p.id),
  'peer_count',(select count(*) from public.players t where t.status='approved' and t.id<>p.id),
  'rated_count',(select count(*) from public.player_ratings r join public.players t on t.id=r.target_id
    where r.rater_id=p.id and t.status='approved' and r.target_id<>p.id))
 into strict result from public.players p left join public.league_player_private d on d.player_id=p.id where p.id=p_player;
 if p_admin is true then
  result:=result||coalesce((select jsonb_build_object('rating',t.rating,'ratings_count',t.ratings_count)
    from public.players_public() t where t.id=p_player),'{"rating":null,"ratings_count":0}'::jsonb);
 end if;
 return result;
end $$;

create function public.league_save_profile(p_player uuid,p_access text,p_admin boolean,p_patch jsonb)
 returns jsonb language plpgsql security definer set search_path='' as $$
declare new_phone text; picture text; new_age integer;
begin
 perform 1 from public.players where id=p_player for update;
 perform public.league_check_player(p_player,p_access,p_admin);
 if p_patch is null or jsonb_typeof(p_patch)<>'object' or
    (p_patch-array['phone','full_name','age','strong_foot','role','avatar'])<>'{}'::jsonb then
    raise exception 'שדות לא תקינים'; end if;
 if p_patch?'phone' then
   if p_admin is not true then raise exception 'רק מנהל משנה טלפון' using errcode='42501'; end if;
   new_phone:=public.yfl_norm_phone(p_patch->>'phone');
   if new_phone is null or new_phone !~ '^[0-9]{9,15}$' then raise exception 'טלפון לא תקין';end if;
 end if;
 if p_patch?'age' then
   if jsonb_typeof(p_patch->'age')<>'number' or (p_patch->>'age') !~ '^[0-9]{1,3}$' then raise exception 'גיל לא תקין'; end if;
   new_age:=(p_patch->>'age')::int;
   if new_age not between 1 and 120 then raise exception 'גיל לא תקין';end if;
 end if;
 if p_patch?'full_name' and (jsonb_typeof(p_patch->'full_name')<>'string' or
    char_length(btrim(p_patch->>'full_name')) not between 2 and 60 or (p_patch->>'full_name') ~ '[[:cntrl:]]') then raise exception 'שם לא תקין';end if;
 if p_patch?'strong_foot' and coalesce(p_patch->>'strong_foot','') not in ('left','right','both') then raise exception 'רגל לא תקינה';end if;
 if p_patch?'avatar' then
  picture:=p_patch->>'avatar';
  if picture is not null and (length(picture)>90000 or left(picture,27)<>'data:image/jpeg;base64,/9j/' or
     right(encode(decode(substr(picture,24),'base64'),'hex'),4)<>'ffd9') then raise exception 'תמונה לא תקינה';end if;
  insert into public.league_player_private(player_id,avatar) values(p_player,picture)
   on conflict(player_id) do update set avatar=excluded.avatar;
 end if;
 update public.players set full_name=coalesce(btrim(p_patch->>'full_name'),full_name),
   phone=coalesce(new_phone,phone),preferred_role=case when p_patch?'role' then p_patch->>'role' else preferred_role end,
   age_years=coalesce(new_age,age_years),age_recorded_on=case when new_age is not null then (now() at time zone 'Asia/Jerusalem')::date else age_recorded_on end,
   strong_foot=coalesce(p_patch->>'strong_foot',strong_foot)
 where id=p_player;
 return public.league_profile(p_player,p_access,p_admin);
end $$;

-- Do not allow someone who merely knows another player's phone to inspect their votes.
revoke all on function public.player_my_ratings(text),public.player_rate(text,uuid,numeric) from public,anon,authenticated;
create function public.player_my_ratings(p_phone text,p_access text) returns table(target_id uuid,score numeric)
 language plpgsql stable security definer set search_path='' as $$
begin
 perform public.league_check_player((select id from public.players where phone=public.yfl_norm_phone(p_phone)),p_access,false);
 return query select r.target_id,r.score from public.player_my_ratings(p_phone) r;
end $$;
create function public.player_rate(p_phone text,p_target uuid,p_score numeric,p_access text) returns json
 language plpgsql security definer set search_path='' as $$
begin
 perform public.league_check_player((select id from public.players where phone=public.yfl_norm_phone(p_phone) for share),p_access,false);
 return public.player_rate(p_phone,p_target,p_score);
end $$;
revoke all on function public.league_request_code(text),public.league_redeem_code(text,text),public.league_forget_device(text),
 public.league_profile(uuid,text,boolean),public.league_save_profile(uuid,text,boolean,jsonb),
 public.player_my_ratings(text,text),public.player_rate(text,uuid,numeric,text) from public;
grant execute on function public.league_request_code(text),public.league_redeem_code(text,text),public.league_forget_device(text),
 public.league_profile(uuid,text,boolean),public.league_save_profile(uuid,text,boolean,jsonb),
 public.player_my_ratings(text,text),public.player_rate(text,uuid,numeric,text) to anon,authenticated;
notify pgrst,'reload schema';
commit;
