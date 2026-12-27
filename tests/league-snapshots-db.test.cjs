const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {PGlite} = require('@electric-sql/pglite');

const sql = name => fs.readFileSync('supabase/migrations/'+name+'.sql','utf8');
const manager = '00000000-0000-4000-8000-000000000099';
// Independent allowlist: a new table in the capture must be reviewed for secrets.
const sources = [
  'app_settings','league_series','games','members','registrations','players',
  'league_player_private','player_ratings','admin_player_ratings','league_teammate_choices',
  'game_signups','league_declines','league_withdrawals','league_promotions','league_attendance',
  'league_match_reports','league_lineup_history','league_lineup_versions'
];

test('private daily league snapshots',async t=>{
  const db = new PGlite();
  t.after(()=>db.close());
  const rows = async stmt => (await db.query(stmt)).rows;
  const value = async expr => (await rows('select ('+expr+') as result'))[0].result;
  const status = () => value('public.admin_snapshot_status()');
  const count = () => value('select count(*)::integer from league_safety.snapshots');
  const denied = {code:'42501'};
  const profile = sql('20261220081000_private_profile');
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
    $$;
    create table public.league_rating_admins(user_id uuid primary key);
    insert into public.league_rating_admins values('${manager}');
    ${profile.slice(profile.indexOf('create function public.league_manager'),profile.indexOf('create policy profile_manager_only'))}
    create schema cron;
    create table cron.jobs(name text,schedule text,command text);
    create function cron.schedule(text,text,text) returns bigint language sql as $$
      insert into cron.jobs values($1,$2,$3); select 1::bigint
    $$;
    create table auth.users(secret text);
    create table public.admin_push_devices(token text);
    insert into auth.users values('excluded-auth');
    insert into public.admin_push_devices values('excluded-push');
    set time zone 'Asia/Jerusalem';
    ${sources.map(name=>`create table public.${name}(
      id bigint generated always as identity primary key,
      data jsonb, recorded_at timestamptz, note text
    );`).join('\n')}
    insert into public.games(data,recorded_at,note) values
      ('[{"opens_match":true,"players":[{"name":"שחקן","id":2}]}]', '2026-06-20 06:23:45.123456+03', null),
      ('[]','2026-12-20 06:23:45+02','second');
    insert into public.players(data,recorded_at,note) values (null,null,'first player');
    insert into public.league_lineup_versions(data) values ('{"versions":[3,2,1]}');
    alter default privileges grant all on functions to anon,authenticated,service_role;
    alter default privileges grant all on tables to anon,authenticated,service_role;
    alter default privileges grant all on sequences to anon,authenticated,service_role;
  `);
  await db.exec(sql('20261227123000_league_snapshots'));

  await t.test('initial capture and one daily job cover only league tables',async()=>{
    assert.equal(await count(),1);
    assert.deepEqual(await rows('select * from cron.jobs'),[
      {name:'yarka-private-snapshot',schedule:'20 1 * * *',command:'select league_safety.capture()'}
    ]);
    const payload = await value('select payload from league_safety.snapshots');
    assert.deepEqual(Object.keys(payload).sort(),[...sources].sort());
    assert.doesNotMatch(JSON.stringify(payload),/excluded-auth|excluded-push|000000000099/);
    assert.deepEqual(payload.league_declines,[]);
    assert.equal(payload.games.length,2);
  });

  await t.test('only managers get freshness and no API role can read, write, capture or stage',async()=>{
    for(const [role,sub] of [['anon',manager],['authenticated',''],['authenticated',manager],['service_role','']]){
      await db.exec(`set request.jwt.claim.sub='${sub}'; set role ${role}`);
      try {
        if(role==='authenticated' && sub===manager){
          const state=await status();
          assert.deepEqual(Object.keys(state).sort(),['fresh','latest']);
          assert.equal(state.fresh,true);
          assert.ok(Number.isFinite(Date.parse(state.latest)));
        } else await assert.rejects(status(),denied);
        for(const query of [
          'select payload from league_safety.snapshots',
          'delete from league_safety.snapshots',
          'select league_safety.capture()',
          'select * from league_safety.stage(1)'
        ]) await assert.rejects(rows(query),denied);
      } finally {await db.exec('reset role');}
    }
    assert.equal(await count(),1);
  });

  await t.test('staging after lost rows recovers exact values in transient copies without replaying writes',async()=>{
    await db.exec(`
      delete from public.players;
      truncate public.games;
      update public.league_lineup_versions set data='{"versions":[4]}';
      set time zone 'America/Los_Angeles';
      begin;
    `);
    const report=await rows('select source_name,restored_rows::int as n from league_safety.stage(1)');
    assert.deepEqual(Object.fromEntries(report.map(r=>[r.source_name,r.n])),
      Object.fromEntries(sources.map(name=>[name,({games:2,players:1,league_lineup_versions:1})[name]||0])));
    assert.deepEqual(await value('select data from pg_temp.restore_games where id=1'),
      [{opens_match:true,players:[{name:'שחקן',id:2}]}]);
    assert.equal(await value(`select recorded_at='2026-06-20 03:23:45.123456+00'::timestamptz and note is null
      from pg_temp.restore_games where id=1`),true);
    assert.equal(await value('select note from pg_temp.restore_players'),'first player');
    assert.deepEqual(await value('select data from pg_temp.restore_league_lineup_versions'),{versions:[3,2,1]});
    await db.exec("update pg_temp.restore_players set note='rehearsal'; commit;");
    assert.equal(await value("to_regclass('pg_temp.restore_games')"),null);
    for(const table of ['players','games']){
      assert.equal(await value('select count(*)::int from public.'+table),0);
    }
    assert.deepEqual(await value('select data from public.league_lineup_versions'),{versions:[4]});
    assert.equal(await value("select payload->'players'->0->>'note' from league_safety.snapshots"),'first player');
    await assert.rejects(rows('select * from league_safety.stage(9999)'),{code:'P0002'});
  });

  await t.test('freshness expires and cleanup follows a successful capture only',async()=>{
    await db.exec(`
      set request.jwt.claim.sub='${manager}';
      update league_safety.snapshots set saved_at=now()-interval '31 days';
      insert into league_safety.snapshots(saved_at,payload) values (now()-interval '29 days','{}');
      alter table public.games rename to games_offline;
    `);
    assert.equal((await status()).fresh,false);
    const job=await value('select command from cron.jobs');
    await assert.rejects(rows(job),{code:'42P01'});
    assert.equal(await count(),2);
    await db.exec('alter table public.games_offline rename to games');
    await rows(job);
    assert.equal((await status()).fresh,true);
    assert.equal(await count(),2);
    assert.equal(await value('exists(select from league_safety.snapshots where id=1)'),false);
    assert.equal(await value('exists(select from league_safety.snapshots where id=2)'),true);
    assert.deepEqual(await value("select payload->'games' from league_safety.snapshots order by id desc limit 1"),[]);
  });
});
