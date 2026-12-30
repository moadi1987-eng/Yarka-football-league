-- Integration test for a populated legacy league. Append inside the migration
-- rehearsal transaction. This script always rolls back, including the migrations.
-- Abort if executed outside that transaction.
do $$ begin
 if (select xmin::text from public.clubs where id=1) is distinct from (pg_current_xact_id()::text::xid)::text then
   raise exception 'Use a fresh migration rehearsal transaction';
 end if;
end $$;
select set_config('app.test_owner',(select user_id::text from public.club_owners),true);
select set_config('app.test_manager',gen_random_uuid()::text,true);
select set_config('app.original',(select id::text from public.players where status='approved' limit 1),true);
select set_config('app.game',(select id::text from public.games limit 1),true);
insert into auth.users(id,email,email_confirmed_at,is_anonymous) values(current_setting('app.test_manager')::uuid,'qa-club@example.invalid',now(),false);
select set_config('request.jwt.claim.sub',current_setting('app.test_owner'),true);
set local role authenticated;
select public.admin_save_club(null,'בדיקה','#112233','⚽',null);
select public.admin_assign_club_manager(2,'qa-club@example.invalid');
select set_config('request.headers','{"x-client-info":"yarka-club/2"}',true);
insert into public.games (game_date,start_time,end_time,title,status,field,opens_at,opening_custom)
values ((now() at time zone 'Asia/Jerusalem')::date+6, '13:00','14:00','בדיקה','open','בדיקה',now()-interval '1 day',true);
select set_config('app.test_slot',(select id::text from public.games limit 1),true);
select set_config('request.jwt.claim.sub','',true);
set local role anon;
select public.league_register('שחקן בדיקה','0500000091',33,'right');
select public.league_register('שחקן נוסף','0500000092',36,'left');
set local role authenticated;
select set_config('request.jwt.claim.sub',current_setting('app.test_manager'),true);
update public.players set status='approved',approved_at=now();
select set_config('app.test_player',(select id::text from public.players where phone='0500000091'),true);
select public.admin_rate_player(current_setting('app.test_player')::uuid,3.5);
select set_config('request.jwt.claim.sub','',true);
set local role anon;
select public.game_join('0500000091',current_setting('app.test_slot')::uuid);
select public.game_join('0500000092',current_setting('app.test_slot')::uuid);
select public.player_rate('0500000092',current_setting('app.test_player')::uuid,4.0);
select public.league_profile(current_setting('app.test_player')::uuid,'0500000091',false);
set local role authenticated;
select set_config('request.jwt.claim.sub',current_setting('app.test_manager'),true);
do $$
declare other uuid:=current_setting('app.original')::uuid;
 gid uuid:=current_setting('app.game')::uuid;
begin
 if public.site_owner() or public.league_manager() is not true
 or (select count(*) from public.players_public())<>2 or (select count(*) from public.admin_rating_progress())<>2
 or (select count(*) from public.games)<>1 or (select count(*) from public.game_signups)<>2
 or (select count(*) from public.admin_game_attendance(current_setting('app.test_slot')::uuid))<>2
 or jsonb_array_length(public.admin_clubs()->'clubs')<>1 then raise exception 'Scope mismatch'; end if;
 perform public.admin_match_tasks(null);

 perform public.admin_team_peer_averages();
 perform public.admin_match_win_review();
 perform public.admin_pending_match_reports();
 perform public.admin_peer_rating_table();
 perform public.admin_recent_alerts(null);
 perform public.admin_my_ratings();
 update public.players set full_name='test' where id=other;
 if found then raise exception 'Foreign update'; end if;
 begin
   insert into public.game_signups(game_id,player_id) values(current_setting('app.test_slot')::uuid,other);
   raise exception 'Foreign lineup';
 exception when foreign_key_violation or insufficient_privilege then null; end;
 begin
   perform public.admin_freeze_club(1,true);
   raise exception 'Foreign freeze';
 exception when insufficient_privilege then null; end;
 begin
   insert into public.games(game_date,start_time,end_time) values(current_date+8,'13:00','14:00');
   raise exception 'Unapproved pitch';
 exception when insufficient_privilege then null; when raise_exception then
   if sqlerrm='Unapproved pitch' then raise; end if;
 end;
 begin
   perform public.league_profile(other,null,true);
   raise exception 'Access to other profiles';
 exception when insufficient_privilege or no_data_found then null;end;
 update public.games set status='closed' where id=gid;
 if found then raise exception 'Foreign game';end if;
 perform set_config('request.headers','{"x-client-info":"yarka-club/1"}',true);
 if public.league_manager() or public.club_access() or exists(select from public.players)
 or exists(select from public.players_public()) or exists(select from public.games)
 or (public.club_context()->>'home')::bigint<>2 then raise exception 'Wrong club allowed';end if;
 perform set_config('request.headers','{"x-client-info":"yarka-club/2"}',true);
end $$;
select set_config('request.jwt.claim.sub','',true);
set local role anon;
do $$
begin
 if exists(select from public.players_public() where rating is not null or ratings_count<>0)
 or (select count(*) from public.players_public())<>2 then raise exception 'Privacy';end if;
 if (public.club_context(current_setting('app.game')::uuid)->>'redirect')::integer is distinct from 1 then
   raise exception 'Old link resolution';
 end if;
 perform set_config('request.headers','{"x-client-info":"yarka-club/1"}',true);
 if public.player_lookup('0500000091') is not null then raise exception 'Foreign player lookup'; end if;
 begin
   perform public.league_register('כפילות','+972500000091',33,'right');
   raise exception 'Duplicate phone';
 exception when unique_violation then null; end;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub',current_setting('app.test_owner'),true);
do $$ begin
 if not public.site_owner() or jsonb_array_length(public.admin_clubs()->'clubs')<>2
 or exists(select from public.players where club_id<>1) then raise exception 'Site ownership'; end if;
 perform public.admin_match_digest(g.id) from public.games g where g.game_date<current_date and not g.cancelled and not g.series_paused and g.teams is not null limit 1;
 perform public.admin_freeze_club(2,true);
 perform set_config('request.headers','{"x-client-info":"yarka-club/2"}',true);
 if (select count(*) from public.players)<>2 then raise exception 'Owner lost access'; end if;
 perform set_config('request.jwt.claim.sub',current_setting('app.test_manager'),true);
 if public.league_manager() or exists(select from public.games) then raise exception 'Frozen manager'; end if;
 perform set_config('request.jwt.claim.sub','',true);
 if public.club_access() or exists(select from public.players_public()) then raise exception 'Frozen guests'; end if;
end $$;
reset role;
select 'passed' as isolation;
rollback;
