-- Run against the current schema in a single transaction. No real player changes.
begin;
set local lock_timeout='4s';
insert into public.clubs(id,name) values(920111,'QA A'),(920112,'QA B');
select set_config('app.owner',(select user_id::text from public.club_owners),true);
select set_config('request.headers','{"x-client-info":"supabase-js/2.121.0, yarka-club/920111"}',true);
set local role anon;
select set_config('app.a',public.league_register_device('Player A','0500000091',31,'left',gen_random_uuid())->>'id',true);
select set_config('app.peer_a',public.league_register('Peer A','0500000092',35,'right')->>'id',true);

select set_config('request.headers','{"x-client-info":"yarka-club/920112"}',true);
do $$ declare result jsonb; begin
 if public.player_lookup('0500000091') is not null then raise exception 'Foreign player lookup'; end if;
 result:=public.league_register_device('Player B','+972500000091',29,'both',gen_random_uuid());
 if (result->>'device_bound')::boolean is not true or result->>'status' is distinct from 'pending'
 or result->>'id' is not distinct from current_setting('app.a') then raise exception 'Missing independent registration'; end if;
 perform set_config('app.b',result->>'id',true);
 result:=public.league_register_device('Duplicate','0500000091',44,'left',gen_random_uuid());
 if result?'device_bound' or result->>'id' is distinct from current_setting('app.b')
 or result->>'full_name' is distinct from 'Player B' then raise exception 'Duplicate or device reassignment'; end if;
end $$;
reset role;
insert into public.members(club_id,full_name,phone,status) values
 (920111,'Member A','0500000092','approved'),(920112,'Member B','+972500000092','approved');
set local role anon;
select set_config('app.peer_b',public.league_register('Peer B','0500000092',28,'right')->>'id',true);
do $$ begin
 if public.player_lookup('0500000092')->>'status' is distinct from 'pending' then
   raise exception 'Court member bypassed club approval'; end if;
end $$;

-- Synthetic club managers with separate sessions. Both use the same phone as one another.
reset role;
select set_config('request.jwt.claim.sub',current_setting('app.owner'),true);
do $$
declare i int; cid bigint; uid uuid; sid uuid; pid uuid; gid uuid; slot text;
 day date:=(now() at time zone 'Asia/Jerusalem')::date;
begin
 for i in 1..2 loop
   cid:=920110+i; uid:=gen_random_uuid(); sid:=gen_random_uuid();
   perform set_config('request.headers',json_build_object('x-client-info','yarka-club/'||cid)::text,true);
   insert into auth.users(id,email,email_confirmed_at,is_anonymous) values(uid,uid||'@qa.invalid',now(),false);
   insert into auth.sessions(id,user_id,created_at,updated_at) values(sid,uid,now(),now());
   insert into public.players(full_name,phone,status,club_id) values('QA Manager','0500000093','approved',cid) returning id into pid;
   insert into public.club_managers(club_id,user_id,session_id,player_id) values(cid,uid,sid,pid);
   perform set_config('app.jwt'||i,json_build_object('sub',uid,'session_id',sid)::text,true);
   slot:=(11+i)||':10';
   insert into public.games(game_date,start_time,end_time,title,status,field,opens_at,opening_custom,club_id)
    values(day+5,slot,(11+i)||':50','QA','open','QA',now()-interval '1 day',true,cid) returning id into gid;
   perform set_config('app.g'||i,gid::text,true);
 end loop;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claims',current_setting('app.jwt1'),true);
do $$ begin
 if public.league_manager() or public.club_access() then raise exception 'Manager A entered B as admin'; end if;
 update public.players set status='approved' where id=current_setting('app.b')::uuid;
 if found then raise exception 'Manager A approved in B'; end if;
end $$;
select set_config('request.headers','{"x-client-info":"yarka-club/920111"}',true);
do $$ begin
 if public.league_manager() is not true then raise exception 'Manager A denied'; end if;
 update public.players set status='approved',approved_at=now() where id in(current_setting('app.a')::uuid,current_setting('app.peer_a')::uuid);
 if not found then raise exception 'A approval missing'; end if;
 if public.club_context(current_setting('app.g2')::uuid)->>'redirect' is distinct from '920112'
 then raise exception 'Public match did not resolve'; end if;
end $$;
set local role anon;
select set_config('request.jwt.claims','{}',true);
select public.game_join('0500000091',current_setting('app.g1')::uuid);
select public.player_rate('0500000091',current_setting('app.peer_a')::uuid,4.5);
select set_config('request.headers','{"x-client-info":"yarka-club/920112"}',true);
do $$ begin
 if public.player_lookup('0500000091')->>'status' is distinct from 'pending' then raise exception 'B auto-approved'; end if;
 begin
  perform public.game_join('0500000091',current_setting('app.g2')::uuid);
  raise exception 'Pending player joined' using errcode='23514';
 exception when raise_exception then null; end;
end $$;
set local role authenticated;
select set_config('request.jwt.claims',current_setting('app.jwt2'),true);
update public.players set status='approved',approved_at=now() where id in(current_setting('app.b')::uuid,current_setting('app.peer_b')::uuid);
set local role anon;
select set_config('request.jwt.claims','{}',true);
do $$ begin
 if exists(select from public.player_my_ratings('0500000091')) then raise exception 'A ratings leaked to B'; end if;
 begin
  perform public.player_rate('0500000091',current_setting('app.peer_a')::uuid,1);
  raise exception 'Foreign rating allowed' using errcode='23514';
 exception when raise_exception then null; end;
 begin
  perform public.game_join('0500000091',current_setting('app.g1')::uuid);
  raise exception 'Foreign signup allowed' using errcode='23514';
 exception when raise_exception then null; end;
 begin
  perform public.league_profile(current_setting('app.a')::uuid,'0500000091',false);
  raise exception 'Foreign profile allowed';
 exception when insufficient_privilege then null; end;
end $$;
select public.game_join('0500000091',current_setting('app.g2')::uuid);
select public.player_rate('0500000091',current_setting('app.peer_b')::uuid,2.5);

-- Give B an approved historical match report. A must have only its own upcoming match.
reset role;
select set_config('request.jwt.claim.sub',current_setting('app.owner'),true);
do $$ declare
 day date:=(now() at time zone 'Asia/Jerusalem')::date-9;
 pid uuid:=current_setting('app.b')::uuid; series uuid; gid uuid;
begin
 insert into public.league_series(weekday,start_time,end_time,title,active)
 values(extract(dow from day)::int,'12:11','12:51','QA history',false) returning id into series;
 insert into public.games(game_date,start_time,end_time,title,status,field,series_id,occurrence)
 values(day,'12:11','12:51','QA history','closed','QA',series,day) returning id into gid;
 insert into public.game_signups(game_id,player_id) values(gid,pid);
 insert into public.league_attendance(game_id,player_id,status,team_no) values(gid,pid,'present',1);
 insert into public.league_match_reports(game_id,player_id,goals,assists,saves,wins,approved)
 values(gid,pid,3,2,1,0,true);
end $$;
set local role anon;
select set_config('request.jwt.claim.sub','',true);
do $$ declare prof jsonb:=public.league_profile(current_setting('app.b')::uuid,'0500000091',false);
begin
 if prof->>'age' is distinct from '29' or jsonb_array_length(prof->'history') is distinct from 2
 or prof#>>'{history,0,game_id}' is distinct from current_setting('app.g2')
 or prof#>>'{history,1,report,goals}' is distinct from '3'
 or (select score from public.player_my_ratings('0500000091')) is distinct from 2.5 then
 raise exception 'Wrong B history or scores'; end if;
end $$;
select set_config('request.headers','{"x-client-info":"yarka-club/920111"}',true);
do $$ declare prof jsonb:=public.league_profile(current_setting('app.a')::uuid,'0500000091',false);
begin
 if prof->>'age' is distinct from '31' or jsonb_array_length(prof->'history') is distinct from 1
 or prof#>>'{history,0,game_id}' is distinct from current_setting('app.g1')
 or (select score from public.player_my_ratings('0500000091')) is distinct from 4.5 then
 raise exception 'Wrong A history or scores'; end if;
end $$;
reset role;
select 'Independent registration, approvals, manager rights, ratings, matches, history and reports OK' as result;
rollback;
