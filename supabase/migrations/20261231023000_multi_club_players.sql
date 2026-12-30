-- Each club owns a separate player and booking profile for a given number.
-- No backfill, shared player IDs, device grants or copied approvals.
begin;
set local lock_timeout='5s';

alter table public.players drop constraint players_phone_key,
  add constraint players_club_phone_key unique(club_id,phone);
alter table public.members drop constraint members_phone_key,
  add constraint members_club_phone_key unique(club_id,phone);
drop index public.club_single_player;
drop index public.club_single_member;
create unique index club_single_player on public.players(club_id,public.yfl_norm_phone(phone));
create unique index club_single_member on public.members(club_id,public.yfl_norm_phone(phone));

CREATE OR REPLACE FUNCTION public.club_phone_scope()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare tel text := public.yfl_norm_phone(new.phone);
begin
 if tel is null or tel !~ '^[0-9]{9,15}$' then raise exception 'מספר טלפון לא תקין'; end if;
 if tg_op='UPDATE' and old.club_id is distinct from new.club_id then
   raise exception 'לא ניתן להעביר רשומה לקבוצה אחרת';
 end if;
 perform pg_advisory_xact_lock(hashtextextended(tel,new.club_id));
 new.phone:=tel;
 return new;
end $function$;

-- Keep the original non-bypass owner and permissions of the registration RPCs.
-- A court-booking approval never substitutes for a new club's player approval.
CREATE OR REPLACE FUNCTION public.league_register(p_full_name text, p_phone text, p_age integer, p_strong_foot text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 v public.players%rowtype;
 tel text:=public.yfl_norm_phone(p_phone);
 new_name text:=btrim(coalesce(p_full_name,''));
 d date:=(now() at time zone 'Asia/Jerusalem')::date;
 cid bigint:=public.club_id();
begin
 if public.club_access() is not true then raise insufficient_privilege; end if;
 if tel is null or tel !~ '^[0-9]{9,15}$' then raise exception 'בדקו את מספר הטלפון'; end if;
 perform pg_advisory_xact_lock(hashtextextended(tel,cid));
 select * into v from public.players where club_id=cid and phone=tel for update;
 if v.status='blocked' then return public.player_lookup(tel); end if;
 if v.id is null and length(new_name) not between 2 and 60 then raise exception 'בדקו את השם המלא'; end if;
 if v.age_years is null and v.birth_year is null and (p_age is null or p_age not between 1 and 120)
    then raise exception 'הזינו גיל תקין בשנים'; end if;
 if v.strong_foot is null and (p_strong_foot is null or p_strong_foot not in ('right','left','both'))
    then raise exception 'בחרו רגל חזקה'; end if;

 if v.id is null then
   insert into public.players(club_id,full_name,phone,age_years,age_recorded_on,strong_foot,status,approved_at)
   values(cid,new_name,tel,p_age,d,p_strong_foot,'pending',null)
   on conflict(club_id,phone) do nothing;
 elsif (v.age_years is null and v.birth_year is null) or v.strong_foot is null then
   -- Fill missing data once. A repeated signup must never overwrite a profile or approval.
   update public.players set
     age_years=case when age_years is null and birth_year is null then p_age else age_years end,
     age_recorded_on=case when age_years is null and birth_year is null then d else age_recorded_on end,
     strong_foot=coalesce(strong_foot,p_strong_foot)
   where club_id=cid and id=v.id;
 end if;
 return public.player_lookup(tel);
end $function$;

-- Retain compatibility with older internal functions without regranting access.
CREATE OR REPLACE FUNCTION public.league_register(p_full_name text, p_phone text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v public.players%rowtype; tel text:=public.yfl_norm_phone(p_phone); cid bigint:=public.club_id();
begin
 if public.club_access() is not true then raise insufficient_privilege; end if;
 if coalesce(length(trim(p_full_name)),0) not between 2 and 60 or coalesce(length(tel),0) not between 9 and 15
 then raise exception 'בדקו את השם ומספר הטלפון'; end if;
 perform pg_advisory_xact_lock(hashtextextended(tel,cid));
 insert into public.players(club_id,full_name,phone,pos,status,approved_at)
 values(cid,trim(p_full_name),tel,null,'pending',null)
 on conflict(club_id,phone) do nothing;
 select * into v from public.players where club_id=cid and phone=tel;
 return json_build_object('id',v.id,'full_name',v.full_name,'status',v.status);
end $function$;

CREATE OR REPLACE FUNCTION public.player_register(p_full_name text, p_phone text, p_pos text, p_birth_year integer, p_strong_foot text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_phone  text := public.yfl_norm_phone(p_phone);
  v_name   text := btrim(coalesce(p_full_name, ''));
  cid bigint := public.club_id();
  v        public.players%rowtype;
begin
  if public.club_access() is not true then raise insufficient_privilege; end if;
  if length(v_name) < 2 or length(v_name) > 60 then
    raise exception 'שם לא תקין';
  end if;
  if length(v_phone) < 9 or length(v_phone) > 15 then
    raise exception 'מספר טלפון לא תקין';
  end if;
  if p_pos is null or p_pos not in ('GK', 'DEF', 'MID', 'ATT') then
    raise exception 'עמדה לא תקינה';
  end if;
  if p_strong_foot is not null and p_strong_foot not in ('right', 'left', 'both') then
    raise exception 'רגל חזקה לא תקינה';
  end if;
  if p_birth_year is not null and (p_birth_year < 1930 or p_birth_year > extract(year from now())::int) then
    raise exception 'שנת לידה לא תקינה';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_phone,cid));
  select * into v from public.players where club_id=cid and phone=v_phone;
  if not found then
    insert into public.players (club_id,full_name,phone,pos,birth_year,strong_foot,status,approved_at)
    values (cid,v_name,v_phone,p_pos,p_birth_year,p_strong_foot,'pending',null)
    returning * into v;
  end if;

  return json_build_object('id', v.id, 'full_name', v.full_name, 'status', v.status,
                           'pos', v.pos, 'strong_foot', v.strong_foot);
end;
$function$;

-- Only the very first enrollment in THIS club binds a device. The phone lock
-- also covers the existence check and concurrent non-device registrations.
CREATE OR REPLACE FUNCTION public.league_register_device(p_full_name text, p_phone text, p_age integer, p_strong_foot text, p_device uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare tel text:=public.yfl_norm_phone(p_phone); cid bigint:=public.club_id();
  existed boolean; result jsonb; pid uuid;
begin
 if public.club_access() is not true then raise insufficient_privilege;end if;
 if tel is null or tel !~ '^[0-9]{9,15}$' or p_device is null then raise invalid_parameter_value;end if;
 perform pg_advisory_xact_lock(hashtextextended(tel,cid));
 select exists(select from public.players where club_id=cid and phone=tel) into existed;
 result:=public.league_register(p_full_name,p_phone,p_age,p_strong_foot)::jsonb;
 pid:=(result->>'id')::uuid;
 if not existed and pid is not null and exists(select from public.players where id=pid and club_id=cid
   and phone=tel and status in ('pending','approved')) then
   insert into public.club_manager_accounts(club_id,player_id,device_hash)
     values(cid,pid,sha256(uuid_send(p_device)));
   return result||jsonb_build_object('device_bound',true);
 end if;
 return result;
end $function$;

-- Resolve a public game link even when the initial session manages a different
-- club. The destination still checks club_access before mounting any data.
CREATE OR REPLACE FUNCTION public.club_context(p_game uuid DEFAULT NULL::uuid, p_alert uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 cid bigint:=public.club_id();
 target bigint;
 c public.clubs%rowtype;
 is_owner boolean:=public.site_owner();
begin
 if p_alert is not null and auth.uid() is not null then
   select a.club_id into target from public.admin_alerts a where a.id=p_alert
    and a.owner_id=auth.uid() and public.club_admin(a.club_id);
 elsif p_game is not null then
   select g.club_id into target from public.games g join public.clubs k on k.id=g.club_id
     where g.id=p_game and (not k.frozen or public.club_admin(k.id));
 end if;
 if target is not null and target<>cid then return jsonb_build_object('redirect',target);end if;
 if public.club_access() is not true then
   if auth.uid() is not null then
     select min(id) into target from public.clubs where public.club_admin(id);
   end if;
   return jsonb_build_object('denied',true,'home',target);
 end if;
 select * into strict c from public.clubs where id=cid;
 return jsonb_build_object('id',cid,'name',c.name,'color',c.color,'logo',c.logo,'frozen',c.frozen,
  'owner',is_owner,'manager',public.league_manager());
end $function$;

commit;
