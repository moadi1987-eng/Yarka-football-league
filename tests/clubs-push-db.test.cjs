const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const device = n => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/test' + n,
  keys: { auth: 'A'.repeat(22), p256dh: 'B'.repeat(87) } });
const migration = name => fs.readFileSync('supabase/migrations/' + name + '.sql', 'utf8');

async function setup(db) {
  // Real alert, bench, schedule and dispatch code. No external HTTP requests.
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    alter default privileges grant all on functions to anon,authenticated;
    create schema auth;
    create table auth.users(id uuid primary key);
    insert into auth.users values ('${id(90)}'),('${id(91)}'),('${id(92)}'),('${id(93)}'),('${id(94)}');
    grant usage on schema auth to authenticated,anon;
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create schema net;
    create table net.calls(payload jsonb);
    create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int)
      returns bigint language sql as $$insert into net.calls values(body); select 1::bigint$$;
    create schema cron;
    create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
    create function yfl_norm_phone(text) returns text language sql as $$select $1$$;
    create table league_rating_admins(user_id uuid primary key);
    insert into league_rating_admins values ('${id(90)}');
    create table members(id uuid primary key,full_name text,status text,club_id bigint default 1);
    create table registrations(id uuid primary key,team_name text,status text,game_id uuid,club_id bigint default 1);
    create table games(id uuid primary key,game_date date,start_time text,end_time text,title text,
      status text default 'open',opens_at timestamptz,max_players int default 1,
      cancelled boolean default false,series_paused boolean default false,club_id bigint default 1);
    create table players(id uuid primary key,full_name text,status text,phone text,club_id bigint default 1,
      unique(club_id,id),unique(club_id,phone));
    create table game_signups(game_id uuid,player_id uuid,queue_no bigint generated always as identity,
      primary key(game_id,player_id));
    create table league_attendance(game_id uuid,player_id uuid,status text);
    create table league_match_reports(game_id uuid,player_id uuid);
  `);
  const four = migration('20261222170000_four_teams');
  await db.exec(four.slice(four.indexOf('create function public.league_match_capacity'),
    four.indexOf('create or replace function public.league_lineup_ok')));
  await db.exec(four.slice(four.indexOf('create or replace function public.league_attendance_roster'),
    four.indexOf('create or replace function public.league_next_match')));
  const reports = migration('20261225110000_kickoff_reports');
  await db.exec(reports.slice(reports.indexOf('create or replace function public.league_report_window'),
    reports.indexOf('-- Reading a profile')));
  for (const name of ['20261220001500_admin_registration_alerts','20261220082000_game_reminders',
    '20261220100000_admin_openings','20261222130000_bench_promotions','20261222150000_private_promotion_test',
    '20261222160000_push_device_test','20261222190000_signup_activity','20261226100000_attendance_alerts',
    '20261231004000_report_reminders']) {
    await db.exec(migration(name).replace(/^create extension .*pg_net.*;$/mi,'')
      .replace(/^alter publication supabase_realtime .*;$/mi,''));
  }
  await db.exec(`
    insert into players values ('${id(1)}','First','approved','0500000001',1);
    select league_report_subscribe('0500000001','${JSON.stringify(device(1))}');
    create role league_api;
  `);
  const clubs = migration('20261231010000_clubs');
  await db.exec(clubs.slice(clubs.indexOf('create table public.clubs ('),
    clubs.indexOf('grant execute on function public.league_manager()')) +
    'grant execute on function public.league_manager(),public.site_owner(),public.club_admin(bigint) to authenticated;');
  await db.exec(migration('20261231013000_clubs_push'));
  await db.exec(`
    insert into clubs(name) values ('Second club');
    insert into league_rating_admins values ('${id(94)}');
    insert into club_managers values (1,'${id(91)}'),(2,'${id(92)}'),(1,'${id(93)}'),(2,'${id(93)}');
    insert into games(id,club_id,title,game_date,start_time,end_time,opens_at) values
      ('${id(11)}',1,'A',current_date+2,'08:00','10:00',now()+interval '1 hour'),
      ('${id(12)}',2,'B',current_date+3,'08:00','10:00',now()+interval '1 hour');
    insert into players values ('${id(2)}','Second','approved','0500000002',2),
      ('${id(3)}','Third','approved','0500000003',2);
  `);
}

test('club isolation for private alerts and browser reminders', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await setup(db);
  const rows = async (sql,args=[]) => (await db.query(sql,args)).rows;
  const rpc = async (name,...args) => (await rows('select '+name+'('+
    args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args))[0].value;
  const as = (user,club=1) => db.exec(`reset role; set request.headers='{"x-client-info":"yarka-club/${club}"}';
    set request.jwt.claim.sub='${typeof user==='number'?id(user):''}';
    set role ${typeof user==='number'?'authenticated':user}`);
  const check = async (name,fn) => t.test(name,async () => {
    await db.exec('begin');
    try { await fn(); } finally { await db.exec('rollback'); }
  });
  const denied = async fn => {
    await db.exec('savepoint rejected');
    await assert.rejects(fn);
    await db.exec('rollback to rejected');
  };
  const recipients = async kind => (await rows(
    'select distinct owner_id from admin_alerts where kind=$1 and club_id=2 order by owner_id',[kind]
  )).map(row => row.owner_id);
  const claim = token => rows('select * from admin_push_claim($1)',[token]);
  const dispatchAfterGames = () => db.exec(`
    update games set game_date=(finish-interval '2 hours')::date,
      start_time=(finish-interval '2 hours')::time::text,end_time=finish::time::text
      from (select (statement_timestamp() at time zone 'Asia/Jerusalem')-interval '2 minutes' as finish) s;
    update league_report_devices set enabled_at=now()-interval '2 days';
    select league_dispatch_report_reminders()`);
  const managers = [90,92,93].map(id);
  for (const n of [90,91,92,93]) {
    await as(n,n===92?2:1);
    assert.equal(await rpc('admin_push_subscribe',device(n)),true);
  }
  await as('postgres');

  await check('existing records, private inbox, direct reads and receipts stay in the selected club',async () => {
    await db.exec(`
      insert into members values ('${id(4)}','New member','pending',2);
      insert into registrations values ('${id(5)}','Pitch','pending',null,2);
    `);
    assert.deepEqual(await recipients('player'),managers);
    assert.deepEqual(await recipients('member'),managers);
    assert.deepEqual(await recipients('booking'),[id(90)]);
    await as(90);
    assert.deepEqual((await rows('select name from admin_recent_alerts()')),[{name:'First'}]);
    const [{id:old}] = await rows('select id from admin_alerts');
    await as(90,2);
    assert.deepEqual(await rows('select id from admin_recent_alerts($1)',[old]),[]);
    await rpc('admin_alerts_read',[old]);
    await as(90);
    assert.deepEqual(await rows('select read_at from admin_alerts'),[{read_at:null}]);
    await as(92,2);
    assert.equal((await rows('select * from admin_alerts')).length,3);
    await as(92,1);
    assert.deepEqual(await rows('select * from admin_alerts'),[]);
    assert.deepEqual(await rows('select * from admin_recent_alerts()'),[]);
    await denied(()=>rpc('admin_push_subscribe',device(92)));
    await denied(()=>rpc('club_push_recipient',1,id(91)));
    await denied(()=>rpc('admin_push_claim',id(99)));
    await denied(()=>rpc('league_push_claim_base',id(99)));
  });

  await check('revoked managers retain no access even with a historical administrator record',async () => {
    await db.exec(`insert into members values ('${id(4)}','New member','pending',2)`);
    const tickets = await rows(`select a.owner_id,t.token from admin_push_tokens t
      join admin_alerts a on a.id=t.alert_id where a.kind='member' order by a.owner_id`);
    assert.deepEqual(tickets.map(t=>t.owner_id),managers);
    await db.exec(`delete from club_managers where club_id=2 and user_id<>'${id(90)}'`);
    await as('service_role');
    assert.deepEqual((await claim(tickets[0].token)).map(r=>r.subscription.endpoint),[device(90).endpoint]);
    for (const ticket of tickets) assert.deepEqual(await claim(ticket.token),[]);
    for (const n of [92,93,94]) {
      await as(n,2);
      assert.deepEqual(await rows('select * from admin_alerts'),[]);
      assert.deepEqual(await rows('select * from admin_recent_alerts()'),[]);
      assert.equal(await rpc('admin_push_enabled',device(n).endpoint),false);
      await denied(()=>rpc('admin_device_test',device(n).endpoint));
    }
    await as(93);
    assert.equal(await rpc('admin_push_enabled',device(93).endpoint),true);
  });

  await check('opening dispatch uses the event club, rechecks frozen state and protects the subscription',async () => {
    await as('anon',2);
    assert.equal(await rpc('league_reminder_subscribe',id(12),device(2)),true);
    await as('anon');
    assert.equal(await rpc('league_reminder_enabled',id(12),device(2).endpoint),false);
    await denied(()=>rpc('league_reminder_subscribe',id(12),device(2)));
    await rpc('league_reminder_cancel',id(12),device(2).endpoint);
    await as('postgres');
    await db.exec(`update games set opens_at=now()-interval '1 minute' where club_id=2;
      select league_dispatch_admin_openings(); select league_dispatch_reminders()`);
    assert.deepEqual(await recipients('opening'),managers);
    const [{token}] = await rows('select token from league_game_reminders');
    assert.ok(token);
    const alerts = await rows(`select t.token from admin_push_tokens t
      join admin_alerts a on a.id=t.alert_id where a.kind='opening'`);
    assert.equal(alerts.length,3);
    await db.exec('update clubs set frozen=true where id=2');
    assert.deepEqual(await claim(token),[]);
    for (const a of alerts) assert.deepEqual(await claim(a.token),[]);
    await as(92,2);
    assert.deepEqual(await rows('select * from admin_recent_alerts()'),[]);
  });

  await check('manager logout preserves this browser’s personal opt-ins for another club',async () => {
    const { endpoint } = device(91);
    await as(91);
    assert.equal(await rpc('league_reminders_active',endpoint),false);
    await as('anon',2);
    await rpc('league_report_subscribe','0500000002',device(91));
    await as(92,2);
    assert.equal(await rpc('league_reminders_active',endpoint),null);
    await as(91);
    assert.equal(await rpc('league_reminders_active',endpoint),true);
    await rpc('admin_push_unsubscribe',endpoint);
    await as('anon',2);
    assert.equal(await rpc('league_report_subscribed','0500000002',endpoint),true);
  });

  await check('signup, withdrawal, bench promotion and check-in alerts follow the actual game',async () => {
    await db.exec(`insert into game_signups(game_id,player_id) values
      ('${id(12)}','${id(2)}'),('${id(12)}','${id(3)}')`);
    assert.deepEqual(await recipients('signup'),managers);
    assert.deepEqual(await recipients('bench_signup'),managers);
    await as('anon',2);
    assert.equal(await rpc('league_bench_subscribe',id(12),'0500000003',device(3)),true);
    await as('anon');
    assert.equal(await rpc('league_bench_enabled',id(12),'0500000003',device(3).endpoint),false);
    await rpc('league_bench_cancel',id(12),'0500000003',device(3).endpoint);
    await as('postgres');
    await db.exec(`delete from game_signups where player_id='${id(2)}';
      update games set status='closed' where club_id=2`);
    assert.deepEqual(await recipients('replacement'),managers);
    assert.deepEqual(await recipients('confirmation_due'),managers);
    const [{token}] = await rows('select token from league_bench_devices');
    assert.deepEqual((await claim(token)).map(r=>r.kind),['bench']);
    await as(93);
    assert.deepEqual(await rows('select * from admin_game_promotions($1)',[id(12)]),[]);
    await as(93,2);
    assert.deepEqual(await rows('select player_id from admin_game_promotions($1)',[id(12)]),[{player_id:id(3)}]);
  });

  await check('one browser can opt in independently per club, including after migration',async () => {
    const phone = '0500000001', second = '0500000002', endpoint = device(1).endpoint;
    await as('anon',2);
    assert.equal(await rpc('league_report_subscribed',phone,endpoint),false);
    await denied(()=>rpc('league_report_subscribe',phone,device(1)));
    await denied(()=>rpc('league_reminders_active',endpoint));
    assert.equal(await rpc('league_report_subscribe',second,device(1)),true);
    await as(91,2);
    assert.equal(await rpc('league_report_subscribed',second,endpoint),false);
    await denied(()=>rpc('league_reminder_subscribe',id(12),device(2)));
    await as('anon');
    assert.equal(await rpc('league_report_subscribed',phone,endpoint),true);
    await rpc('league_report_unsubscribe',phone,endpoint);
    await as('anon',2);
    assert.equal(await rpc('league_report_subscribed',second,endpoint),true);
    await as('postgres');
    await db.exec(`insert into game_signups(game_id,player_id) values
      ('${id(11)}','${id(1)}'),('${id(12)}','${id(2)}')`);
    await dispatchAfterGames();
    const [{token}] = await rows('select token from league_report_pushes');
    assert.deepEqual((await claim(token)).map(r=>[r.id,r.kind]),[[id(12),'report']]);
    assert.deepEqual(await claim(token),[]);
  });

  await check('one phone and browser need separate approval and reminders in each club',async () => {
    const phone = '0500000001', {endpoint} = device(1);
    await db.exec(`insert into players values ('${id(4)}','Other club','pending','${phone}',2)`);
    assert.deepEqual((await rows('select owner_id from admin_alerts where player_id=$1 order by owner_id',
      [id(4)])).map(r=>r.owner_id),managers);
    await as('anon',2);
    assert.equal(await rpc('league_report_subscribed',phone,endpoint),false);
    await denied(()=>rpc('league_report_subscribe',phone,device(1)));
    await rpc('league_report_unsubscribe',phone,endpoint);
    await as('anon');
    assert.equal(await rpc('league_report_subscribed',phone,endpoint),true);
    await as('postgres');
    await db.exec(`update players set status='approved' where id='${id(4)}'`);
    await as('anon',2);
    assert.equal(await rpc('league_report_subscribed',phone,endpoint),false);
    assert.equal(await rpc('league_report_subscribe',phone,device(1)),true);
    await as('anon');
    await rpc('league_report_unsubscribe',phone,endpoint);
    assert.equal(await rpc('league_report_subscribed',phone,endpoint),false);
    await as('anon',2);
    assert.equal(await rpc('league_report_subscribed',phone,endpoint),true);
    await as('anon');
    await rpc('league_report_subscribe',phone,device(1));
    await as('postgres');
    await db.exec(`insert into game_signups(game_id,player_id) values
      ('${id(11)}','${id(1)}'),('${id(12)}','${id(4)}');
      insert into league_match_reports values ('${id(11)}','${id(1)}')`);
    await dispatchAfterGames();
    const pushes = await rows('select game_id,token from league_report_pushes');
    assert.deepEqual(pushes.map(p=>p.game_id),[id(12)]);
    assert.deepEqual((await claim(pushes[0].token)).map(r=>[r.id,r.kind,r.subscription.endpoint]),
      [[id(12),'report',endpoint]]);
  });

  await check('same phone cannot answer or cancel a promotion in the other club',async () => {
    const phone = '0500000001', {endpoint} = device(1);
    await db.exec(`insert into players values ('${id(4)}','Other club','approved','${phone}',2);
      insert into game_signups(game_id,player_id) values
      ('${id(11)}','${id(1)}'),('${id(12)}','${id(2)}'),('${id(12)}','${id(4)}')`);
    await as('anon',2);
    assert.equal(await rpc('league_bench_subscribe',id(12),phone,device(1)),true);
    await as('anon');
    assert.equal(await rpc('league_bench_enabled',id(12),phone,endpoint),false);
    await denied(()=>rpc('league_bench_subscribe',id(12),phone,device(1)));
    await rpc('league_bench_cancel',id(12),phone,endpoint);
    await as('anon',2);
    assert.equal(await rpc('league_bench_enabled',id(12),phone,endpoint),true);
    await as('postgres');
    await db.exec(`delete from game_signups where player_id='${id(2)}'`);
    await as('anon',2);
    const offer = await rpc('league_my_promotion',id(12),phone);
    assert.equal(offer.confirmed,false);
    await as('anon');
    assert.equal(await rpc('league_my_promotion',id(12),phone),null);
    await denied(()=>rpc('league_answer_promotion',id(12),phone,offer.id,false));
    await as('anon',2);
    assert.equal(await rpc('league_answer_promotion',id(12),phone,offer.id,true),true);
    await as('postgres');
    assert.deepEqual(await rows('select player_id from game_signups order by game_id'),
      [{player_id:id(1)},{player_id:id(4)}]);
  });

  await check('a delayed test never uses an earlier game in another club or a revoked role',async () => {
    await as(93,2);
    const first = await rpc('admin_device_test',device(93).endpoint);
    await as(93,1);
    assert.equal(await rpc('admin_device_test_status',device(93).endpoint),null);
    const second = await rpc('admin_device_test',device(93).endpoint);
    await as('postgres');
    await db.exec(`update admin_device_tests set due_at=now()-interval '1 second';
      select league_dispatch_device_tests(); delete from club_managers where club_id=1`);
    const probes = await rows('select id,token from admin_device_tests');
    for (const probe of probes) {
      const result = await rows('select id from admin_device_test_claim($1)',[probe.token]);
      assert.deepEqual(result,probe.id===second.id?[]:[{id:first.id}]);
    }
    assert.deepEqual(await rows("select game_id from admin_alerts where kind='promotion_test'"),[{game_id:id(12)}]);
  });
});
