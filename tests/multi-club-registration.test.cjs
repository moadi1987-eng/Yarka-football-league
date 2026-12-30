const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const phone = '0501234567', formatted = '+972 50-123-4567';
const migration = name => fs.readFileSync('supabase/migrations/' + name + '.sql','utf8');

async function setup(db) {
  // Minimal legacy tables. Apply the real club, phone and child row policies below.
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key);
    create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select jsonb_build_object('session_id',current_setting('request.jwt.claim.sid',true)) $$;
    insert into auth.users values ('${id(90)}'),('${id(91)}'),('${id(92)}');
    insert into auth.sessions values ('${id(81)}','${id(91)}',null),('${id(82)}','${id(92)}',null);
    create table league_rating_admins(user_id uuid primary key);
    insert into league_rating_admins values ('${id(90)}');
    create function yfl_norm_phone(text) returns text immutable language sql as $$
      select regexp_replace(regexp_replace($1,'[^0-9]','','g'),'^972','0') $$;
    create table players(id uuid primary key default gen_random_uuid(),full_name text,phone text unique not null,
      pos text,birth_year int,strong_foot text,status text default 'pending',approved_at timestamptz);
    create table members(id uuid primary key default gen_random_uuid(),full_name text,phone text unique not null,
      email text,status text default 'pending',approved_at timestamptz);
    create table games(id uuid primary key);
    create table game_signups(game_id uuid references games,player_id uuid references players,
      queue_no bigint generated always as identity,primary key(game_id,player_id));
    create table registrations(id uuid primary key,member_id uuid references members,game_id uuid,status text,
      team_name text,captain_name text,email text,phone text,match_date date,preferred_day text,preferred_time text,
      preferred_end_time text,preferred_field text,scheduled_day text,scheduled_time text,scheduled_end_time text,
      scheduled_field text,players int,notes text,created_at timestamptz,approved_at timestamptz);
    create table app_settings(key text primary key,value jsonb not null,updated_at timestamptz default now());
    create table league_series(id uuid primary key);
    create table league_task_completions(manager_id uuid,game_id uuid references games,kind text,
      unique(manager_id,game_id,kind));
    create table admin_alerts(id uuid,owner_id uuid,club_id bigint);
    create table admin_player_ratings(target_id uuid,score numeric);
    create table player_ratings(target_id uuid,rater_id uuid,score numeric);
    create table league_player_private(player_id uuid);
    create table league_teammate_choices(player_id uuid,teammate_id uuid);
    create table league_match_reports(game_id uuid,player_id uuid,goals integer);
    create table league_attendance(game_id uuid,player_id uuid);
    create table league_promotions(game_id uuid,player_id uuid);
    create table league_declines(game_id uuid);
    create table league_rounds(game_id uuid);
    create table league_withdrawals(game_id uuid);
    create table league_lineup_history(game_id uuid);
    create table league_lineup_versions(game_id uuid);
    create function player_register(text,text,text,integer,text) returns json language sql as $$select null::json$$;
    create function league_register(text,text) returns json language sql as $$select null::json$$;
  `);
  const profiles = migration('20261219214000_futsal_profiles');
  await db.exec(profiles.slice(0,profiles.indexOf('-- Keep the existing payload')) + 'commit;');
  await db.exec(`
    insert into players(id,full_name,phone,age_years,age_recorded_on,strong_foot,status,approved_at)
      values ('${id(1)}','Original','${phone}',40,current_date,'right','approved',now());
    insert into members(full_name,phone,status,approved_at) values ('First member','${phone}','approved',now());
    insert into games values ('${id(11)}');
    insert into game_signups values ('${id(11)}','${id(1)}');
    insert into admin_player_ratings values ('${id(1)}',4.5);
    insert into league_match_reports values ('${id(11)}','${id(1)}',3);
  `);
  const clubs = migration('20261231010000_clubs');
  await db.exec(clubs.slice(0,clubs.indexOf('grant select on public.league_match_credits')) + `
    alter function league_register(text,text) owner to league_api;
    alter function league_register(text,text,integer,text) owner to league_api;
    alter function player_register(text,text,text,integer,text) owner to league_api;
    alter function player_lookup(text) owner to league_api;
    revoke create on schema public from league_api;
    commit;`);
  const links = migration('20261231014000_clubs_links');
  await db.exec(links.slice(0,links.indexOf('-- Include the new administrative data')) + 'commit;');
  await db.exec(migration('20261231015000_clubs_client_info'));
  await db.exec('create table club_manager_invites(club_id bigint,email text not null)');
  const devices = migration('20261231021000_manager_devices');
  await db.exec(devices.slice(devices.indexOf('create table public.club_manager_accounts'),
    devices.indexOf('create function public.admin_appoint_registered_player')));
  await db.exec(`
    insert into clubs(name) values ('Second');
    insert into games(id,club_id) values ('${id(12)}',2);
    insert into players(id,club_id,full_name,phone,status) values
      ('${id(21)}',1,'Manager 1','0500000001','approved'),('${id(22)}',2,'Manager 2','0500000002','approved');
    insert into club_managers(club_id,user_id,player_id,session_id) values
      (1,'${id(91)}','${id(21)}','${id(81)}'),(2,'${id(92)}','${id(22)}','${id(82)}');
  `);
  await db.exec(migration('20261231023000_multi_club_players'));
  await db.exec(migration('20261231024000_owner_system_settings'));
}

test('club settings, player records and approvals stay scoped to the selected club and role',async t => {
  const db = new PGlite();
  t.after(()=>db.close());
  await setup(db);
  const rows = async (sql,args=[]) => (await db.query(sql,args)).rows;
  const call = async (expr,args=[]) => (await rows('select '+expr+' as result',args))[0].result;
  // Account 0 is the site owner. Accounts 1 and 2 manage one club each.
  const as = (club,role='anon',account=null) => db.exec(`
    reset role;
    set request.headers='{"x-client-info":"supabase-js, yarka-club/${club}"}';
    set request.jwt.claim.sub='${account!==null?id(90+account):''}';
    set request.jwt.claim.sid='${account?id(80+account):''}';
    set role ${role}`);
  const lookup = () => call('player_lookup($1)',[formatted]);
  const register = (key,tel=phone,name='New profile') =>
    call("league_register_device($1,$2,30,'left',$3)",[name,tel,key]);
  const check = async (name,fn) => t.test(name,async () => {
    await db.exec('begin');
    try { await fn(); } finally { await db.exec('rollback'); }
  });
  const rejected = async (fn,code) => {
    await db.exec('savepoint expected_error');
    await assert.rejects(fn,code ? {code} : undefined);
    await db.exec('rollback to expected_error');
  };

  await check('only the owner can write system settings, scoped to the selected club',async () => {
    const read = () => rows('select key,value from app_settings order by key');
    const booking = () => rows('select * from public.club_booking_options() order by key');
    const save = value => rows(`insert into app_settings(key,value,updated_at) values('field_name',$1,now())
      on conflict(club_id,key) do update set value=excluded.value,updated_at=excluded.updated_at
      returning club_id`,[JSON.stringify(value)]);
    for (const club of [1,2]) {
      await as(club,'authenticated',0);
      await rows(`insert into app_settings(key,value) values
        ('field_name','null'),('teams','["First","Second"]'),('open_registration','true'),('private_key','123')`);
      assert.deepEqual(await save('Field '+club),[{club_id:club}]);
      await rejected(()=>rows("insert into app_settings(club_id,key,value) values($1,'foreign','[]')",[3-club]),'42501');
      await rejected(()=>rows('update app_settings set club_id=$1',[3-club]),'42501');
    }
    for (const club of [1,2]) {
      const visible=[{key:'field_name',value:'Field '+club},{key:'open_registration',value:true},
        {key:'teams',value:['First','Second']}];
      await as(club);
      assert.deepEqual(await read(),[]);
      assert.deepEqual(await booking(),visible);
      await rejected(()=>save('Anonymous'),'42501');
      await as(club,'league_api');
      assert.deepEqual(await read(),visible);
      await rejected(()=>save('RPC'),'42501');
      await as(club,'authenticated',3-club);
      assert.deepEqual(await booking(),[]);
      await as(club,'authenticated',club);
      assert.equal(await call('league_manager()'),true);
      assert.deepEqual(await read(),[]);
      assert.deepEqual(await booking(),visible);
      await rejected(()=>rows("insert into app_settings(key,value) values('new_key','true')"),'42501');
      await rejected(()=>save('Manager'),'42501');
      assert.deepEqual(await rows("update app_settings set value='false' returning club_id"),[]);
      assert.deepEqual(await rows('update app_settings set club_id=$1 returning club_id',[3-club]),[]);
      assert.deepEqual(await rows('delete from app_settings returning club_id'),[]);
      assert.deepEqual(await booking(),visible);
      await as(club,'authenticated',0);
      assert.deepEqual(await read(),[visible[0],visible[1],{key:'private_key',value:123},visible[2]]);
      assert.deepEqual(await rows("update app_settings set value='null' where key='teams' returning club_id"),[{club_id:club}]);
      assert.deepEqual(await rows("delete from app_settings where key='teams' returning club_id"),[{club_id:club}]);
      assert.deepEqual(await booking(),visible.slice(0,2));
    }
    await as(2,'postgres');
    await db.exec('update clubs set frozen=true where id=2');
    await as(2);
    assert.deepEqual(await booking(),[]);
    await as(2,'authenticated',2);
    assert.deepEqual(await booking(),[]);
  });

  await check('legacy profiles stay intact and even a local approved court member needs player approval',async () => {
    await as(2);
    assert.equal(await lookup(),null);
    assert.equal(await call('club_member_lookup($1)',[phone]),null);
    await rows("insert into members(full_name,phone,status) values('New member',$1,'pending')",[formatted]);
    await rejected(()=>rows("insert into members(phone,status) values($1,'pending')",[phone]),'23505');
    await as(2,'authenticated',2);
    await rows("update members set status='approved',approved_at=now() where phone=$1",[phone]);
    await as(2);
    assert.equal((await call('club_member_lookup($1)',[phone])).status,'approved');
    const joined = await register(id(31),formatted);
    assert.notEqual(joined.id,id(1));
    assert.equal(joined.status,'pending');
    assert.equal(joined.device_bound,true);
    const retry = await register(id(32),phone,'Changed name');
    assert.equal(retry.id,joined.id);
    assert.equal(retry.status,'pending');
    assert.ok(!retry.device_bound);
    await as(1);
    assert.equal((await lookup()).id,id(1));
    assert.equal((await call('club_member_lookup($1)',[formatted])).full_name,'First member');
    assert.ok(!(await register(id(33))).device_bound);
    await as(1,'postgres');
    assert.deepEqual(await rows(`select club_id,full_name,status,approved_at is null as pending,age_years,strong_foot
      from players where phone=$1 order by club_id`,[phone]),[
      {club_id:1,full_name:'Original',status:'approved',pending:false,age_years:40,strong_foot:'right'},
      {club_id:2,full_name:'New profile',status:'pending',pending:true,age_years:30,strong_foot:'left'}
    ]);
    assert.deepEqual(await rows('select player_id,device_hash=sha256(uuid_send($1)) as original from club_manager_accounts',
      [id(31)]),[{player_id:joined.id,original:true}]);
  });

  await check('only the local manager can approve and block the second enrollment',async () => {
    await as(2);
    const joined = await call("league_register('New profile',$1,28,'both')",[formatted]);
    assert.equal(joined.status,'pending');
    const approve = () => rows("update players set status='approved',approved_at=now() where id=$1 returning id",[joined.id]);
    await as(1,'authenticated',1);
    assert.deepEqual(await approve(),[]);
    await as(2,'authenticated',1);
    assert.deepEqual(await approve(),[]);
    await as(2,'authenticated',2);
    assert.deepEqual(await approve(),[{id:joined.id}]);
    await as(2);
    assert.equal((await lookup()).status,'approved');
    assert.ok(!(await register(id(32))).device_bound);
    await as(2,'authenticated',2);
    await rows("update players set status='blocked' where id=$1",[joined.id]);
    await as(2);
    assert.equal((await register(id(32))).status,'blocked');
    await as(1);
    assert.equal((await lookup()).status,'approved');
  });

  await check('legacy registration functions stay private and fill only missing fields in the selected club',async () => {
    const legacy = () => call("league_register('Early profile',$1)",[formatted]);
    const older = () => call("player_register('Old form',$1,'GK',1988,'left')",[phone]);
    await as(2);
    await rejected(legacy,'42501');
    await rejected(older,'42501');
    await as(2,'league_api');
    const partial = await legacy();
    assert.notEqual(partial.id,id(1));
    assert.equal(partial.status,'pending');
    assert.equal((await older()).id,partial.id);
    await as(2);
    const complete = await register(id(32));
    assert.equal(complete.id,partial.id);
    assert.equal(complete.full_name,'Early profile');
    assert.equal(complete.needs_age,false);
    assert.equal(complete.needs_foot,false);
    assert.ok(!complete.device_bound);
    await as(1);
    assert.equal((await lookup()).full_name,'Original');
  });

  await check('a public game link redirects a manager without transferring management rights',async () => {
    const gameLink = () => call('club_context($1)',[id(12)]);
    await as(1,'authenticated',1);
    assert.deepEqual(await gameLink(),{redirect:2});
    await as(2,'authenticated',1);
    assert.deepEqual(await gameLink(),{denied:true,home:1});
    await rejected(()=>register(id(32)),'42501');
    await as(2);
    const target = await gameLink();
    assert.equal(target.id,2);
    assert.equal(target.manager,false);
    await as(1,'postgres');
    await db.exec('update clubs set frozen=true where id=2');
    await as(1,'authenticated',1);
    assert.equal((await gameLink()).id,1);
  });

  await check('ratings, signups and reports stay attached to the local player and game IDs',async () => {
    await as(2);
    const joined = await register(id(31));
    await as(2,'authenticated',2);
    await rows("update players set status='approved',approved_at=now() where id=$1",[joined.id]);
    // Use the non-bypass role that owns the player RPCs to exercise the actual child row policies.
    await as(2,'league_api');
    const totals = () => rows(`select (select score::text from admin_player_ratings) as score,
      (select game_id from game_signups) as game, (select goals from league_match_reports) as goals`);
    assert.deepEqual(await totals(),[{score:null,game:null,goals:null}]);
    await rejected(()=>rows('insert into game_signups(game_id,player_id) values($1,$2)',[id(12),id(1)]),'23503');
    await rejected(()=>rows('insert into admin_player_ratings values($1,4)',[id(1)]),'42501');
    await rejected(()=>rows('insert into league_match_reports values($1,$2,5)',[id(11),joined.id]),'42501');
    await rows('insert into game_signups(game_id,player_id) values($1,$2)',[id(12),joined.id]);
    await rows('insert into admin_player_ratings values($1,3.5)',[joined.id]);
    await rows('insert into league_match_reports values($1,$2,1)',[id(12),joined.id]);
    assert.deepEqual(await totals(),[{score:'3.5',game:id(12),goals:1}]);
    await as(1,'league_api');
    assert.deepEqual(await totals(),[{score:'4.5',game:id(11),goals:3}]);
  });

  await check('invalid and frozen contexts cannot register or fall back to club one',async () => {
    await db.exec('update clubs set frozen=true where id=2');
    for (const club of [2,999,'1, yarka-club/2']) {
      await as(club);
      assert.equal(await lookup(),null);
      await rejected(()=>register(id(31)),'42501');
    }
  });
});
