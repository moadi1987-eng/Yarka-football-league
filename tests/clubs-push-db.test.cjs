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

// Add the current manager/session checks and the real court request, audit,
// calendar and exclusion triggers to the original push fixture.
async function setupRequests(db) {
  const league = migration('20261219211000_league');
  const admins = migration('20261231011000_clubs_admin');
  const devices = migration('20261231021000_manager_devices');
  const players = migration('20261231023000_multi_club_players');
  await db.exec(`
    delete from club_managers;
    create function auth.jwt() returns jsonb language sql stable as $$
      select jsonb_build_object('session_id',current_setting('request.jwt.claim.sid',true)) $$;
    create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
    insert into auth.sessions(id,user_id) values
      ('${id(191)}','${id(91)}'),('${id(192)}','${id(92)}'),('${id(193)}','${id(93)}');
    ${devices.slice(devices.indexOf('alter table public.club_managers'),devices.indexOf('alter table public.club_manager_invites'))}
    ${devices.slice(devices.indexOf('create or replace function public.club_admin'),devices.indexOf('create function public.club_revoke_player_access'))}
    ${devices.slice(devices.indexOf('create function public.club_detach_device'),devices.indexOf('-- Bind a key only'))}
    insert into club_managers(club_id,user_id,session_id,player_id) values
      (1,'${id(91)}','${id(191)}','${id(1)}'),
      (2,'${id(92)}','${id(192)}','${id(2)}'),(2,'${id(93)}','${id(193)}','${id(3)}');
    ${admins.slice(admins.indexOf('create function public.club_audit_action'),admins.indexOf('do $$'))}
    ${league.slice(league.indexOf('create table public.league_series'),league.indexOf('alter table public.games'))}
    alter table league_series add column club_id bigint;
    alter table games alter column id set default gen_random_uuid(),add column field text,
      add column opening_custom boolean default false, add column series_id uuid,add column occurrence date,
      add unique(series_id,occurrence);
    alter table registrations alter column id set default gen_random_uuid(),add unique(game_id),
      add column match_date date,add column scheduled_day text,add column scheduled_time text,
      add column scheduled_end_time text,add column scheduled_field text,add column preferred_day text,
      add column preferred_time text,add column preferred_end_time text,add column preferred_field text,
      add column approved_at timestamptz;
    ${league.slice(league.indexOf('create function public.league_day'),league.indexOf('create function public.league_date'))}
    ${league.slice(league.indexOf('alter table public.registrations add constraint league_court_slot'),league.indexOf('create function public.league_game_booking'))}
    ${players.slice(players.indexOf('CREATE OR REPLACE FUNCTION public.club_context'),players.lastIndexOf('commit;'))}
  `);
  await db.exec(migration('20261231012000_clubs_field'));
  await db.exec(`create trigger league_game_booking after insert on games
    for each row execute function public.league_game_booking();`);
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
    set request.jwt.claim.sid='${typeof user==='number'?id(user+100):''}';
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

  await setupRequests(db);
  await db.exec(migration('20261231030000_club_field_alerts'));
  const [{day,weekday}] = await rows("select (current_date+5)::text as day,extract(dow from current_date+5)::int as weekday");
  const request = (date=day) => rpc('club_field_request',date,3,'17:00','19:00','12:00','Private title','Private field');
  const decide = (rid,approve) => rpc('club_field_decide',rid,approve);
  const notice = async (rid,kind,user) => {
    const found = await rows(`select a.id,a.owner_id,t.token from admin_alerts a
      left join admin_push_tokens t on t.alert_id=a.id where a.club_id=2 and a.field_request_id=$1 and a.kind=$2`,
      [rid,kind]);
    assert.deepEqual(found.map(a=>a.owner_id),[id(user)]);
    return found[0];
  };
  const inbox = aid => rows(`select kind,target_id,name,status,game_date::text,weekday,start_time,end_time
    from admin_recent_alerts($1)`,[aid]);
  const details = weekly => ({club:'Second club',club_id:2,date:weekly?null:day,
    weekday:weekly?3:weekday,start:'17:00',end:'19:00'});
  const delivery = async (alert,kind,users,weekly=false) => {
    await as('service_role');
    const delivered = await claim(alert.token);
    assert.deepEqual(delivered.map(r=>r.subscription.endpoint).sort(),users.map(n=>device(n).endpoint).sort());
    for (const row of delivered) {
      assert.equal(row.id,alert.id);
      assert.equal(row.kind,kind);
      assert.deepEqual(row.field_request,details(weekly));
    }
    assert.deepEqual(await claim(alert.token),[]);
  };

  await check('a new pitch request goes only to the site owner, with a single ticket for all devices',async () => {
    await as('anon',2);
    await denied(()=>request());
    await as(91,2);
    await denied(()=>request());
    await as(90,1);
    await rpc('admin_push_subscribe',device(190));
    await as(92,2);
    const rid = await request();
    await denied(()=>request());
    await denied(()=>decide(rid,true));
    await denied(()=>rpc('club_dispatch_field_alerts',rid));
    await denied(()=>rows('select requested_by from club_field_requests'));
    assert.deepEqual(await rows('select id,status from club_field_requests'),[{id:rid,status:'pending'}]);
    await as('postgres');
    assert.deepEqual(await rows('select requested_by from club_field_requests where id=$1',[rid]),[{requested_by:id(92)}]);
    const alert = await notice(rid,'field_request',90);
    assert.deepEqual(await rows('select payload from net.calls'),[{payload:{token:alert.token}}]);
    for (const [user,club] of [[91,1],[92,2],[93,2],[90,1]]) {
      await as(user,club);
      assert.deepEqual(await inbox(alert.id),[]);
      assert.deepEqual(await rows('select id from admin_alerts where id=$1',[alert.id]),[]);
      await rpc('admin_alerts_read',[alert.id]);
    }
    assert.deepEqual(await rpc('club_context',null,alert.id),{redirect:2});
    await as(90,2);
    assert.deepEqual(await inbox(alert.id),[{kind:'field_request',target_id:rid,name:'Second club',status:'pending',
      game_date:day,weekday,start_time:'17:00',end_time:'19:00'}]);
    await denied(()=>claim(alert.token));
    await delivery(alert,'field_request',[90,190]);
  });

  for (const weekly of [false,true]) for (const approve of [true,false]) {
    const status = approve?'approved':'rejected';
    const kind = 'field_'+status;
    const sender = weekly?93:92;
    await check((weekly?'weekly':'single')+' request '+status+' reaches only its requester',async () => {
      await as(sender,2);
      const rid = await request(weekly?null:day);
      await as('postgres');
      const original = await notice(rid,'field_request',90);
      await as(90,1);
      await denied(()=>decide(rid,approve));
      await as(90,2);
      await decide(rid,approve);
      await denied(()=>decide(rid,!approve));
      assert.deepEqual(await rows(`select status,read_at is not null as handled from admin_recent_alerts($1)`,
        [original.id]),[{status,handled:true}]);
      await as('postgres');
      const decision = await notice(rid,kind,sender);
      assert.equal((await rows('select id from admin_alerts where field_request_id=$1',[rid])).length,2);
      assert.equal((await rows("select id from registrations where status='approved'")).length>0,approve);
      assert.deepEqual(await recipients('booking'),[]);
      await as('service_role');
      assert.deepEqual(await claim(original.token),[]);
      for (const user of [90,weekly?92:93]) {
        await as(user,2);
        assert.deepEqual(await inbox(decision.id),[]);
      }
      await as(sender,2);
      assert.deepEqual(await inbox(decision.id),[{kind,target_id:rid,name:'Second club',status,
        game_date:weekly?null:day,weekday:weekly?3:weekday,start_time:'17:00',end_time:'19:00'}]);
      await delivery(decision,kind,[sender],weekly);
    });
  }

  await check('a conflicting reservation keeps its request pending and never announces approval',async () => {
    await as(92,2);
    const rid = await request();
    await as(91,1);
    const other = await rpc('club_field_request',day,null,'18:30','19:45','12:00','Busy','');
    await as(90,1);
    await decide(other,true);
    await as(90,2);
    await denied(()=>decide(rid,true));
    assert.deepEqual(await rows('select status from club_field_requests where id=$1',[rid]),[{status:'pending'}]);
    await as('postgres');
    assert.deepEqual(await rows('select kind from admin_alerts where field_request_id=$1',[rid]),[{kind:'field_request'}]);
  });

  await check('both inbox entries are created even without any browser subscriptions',async () => {
    await db.exec('delete from admin_push_devices');
    await as(92,2);
    const rid = await request();
    await as(90,2);
    await decide(rid,false);
    await as('postgres');
    await rpc('club_dispatch_field_alerts');
    assert.equal((await notice(rid,'field_request',90)).token,null);
    assert.equal((await notice(rid,'field_rejected',92)).token,null);
    assert.deepEqual(await rows('select payload from net.calls'),[]);
  });

  await check('failed network dispatch keeps the request and decision available for retry',async () => {
    await db.exec('alter table net.calls add constraint simulate_outage check (false)');
    await as(92,2);
    const rid = await request();
    await as('postgres');
    const original = await notice(rid,'field_request',90);
    await as(90,2);
    await decide(rid,true);
    await as('postgres');
    const decision = await notice(rid,'field_approved',92);
    assert.deepEqual(await rows('select payload from net.calls'),[]);
    await db.exec('alter table net.calls drop constraint simulate_outage');
    await rpc('club_dispatch_field_alerts');
    assert.deepEqual(await rows('select payload from net.calls'),[{payload:{token:decision.token}}]);
    await delivery(decision,'field_approved',[92]);
    assert.deepEqual(await claim(original.token),[]);
  });

  await check('a delayed retry reuses the original ticket and skips read or expired entries',async () => {
    await as(92,2);
    const rid = await request();
    await as('postgres');
    const original = await notice(rid,'field_request',90);
    await rpc('club_dispatch_field_alerts');
    assert.equal((await rows('select payload from net.calls')).length,1);
    await db.exec("update admin_push_tokens set opening_attempt_at=now()-interval '3 minutes'");
    await rpc('club_dispatch_field_alerts');
    await rpc('club_dispatch_field_alerts');
    assert.deepEqual(await rows('select payload from net.calls'),Array(2).fill({payload:{token:original.token}}));
    await as(90,2);
    await rpc('admin_alerts_read',[original.id]);
    await as('service_role');
    assert.deepEqual(await claim(original.token),[]);
    await as(90,2);
    await decide(rid,false);
    await as('postgres');
    const decision = await notice(rid,'field_rejected',92);
    await db.exec("update admin_push_tokens set created_at=now()-interval '11 minutes',opening_attempt_at=null");
    await rpc('club_dispatch_field_alerts');
    assert.equal((await rows('select payload from net.calls')).length,3);
    await as('service_role');
    assert.deepEqual(await claim(decision.token),[]);
  });

  await check('a request without an identified author can be resolved without guessing a recipient',async () => {
    const [{id:rid}] = await rows(`insert into club_field_requests(club_id,weekday,start_time,end_time,opening_time,requested_by)
      values(2,3,'17:00','19:00','12:00',null) returning id`);
    await as(90,2);
    await decide(rid,false);
    assert.deepEqual(await rows('select status from club_field_requests where id=$1',[rid]),[{status:'rejected'}]);
    await as('postgres');
    assert.deepEqual(await recipients('field_rejected'),[]);
  });

  await check('revoking a requester never transfers the decision to another manager',async () => {
    await as(92,2);
    const rid = await request(null);
    await as('postgres');
    await rows('delete from club_managers where user_id=$1',[id(92)]);
    await as(90,2);
    await decide(rid,false);
    await as('postgres');
    assert.deepEqual(await recipients('field_rejected'),[]);
  });

  for (const [reason,sql] of [
    ['session expires',`update auth.sessions set not_after=now()-interval '1 second' where user_id='${id(92)}'`],
    ['club freezes','update clubs set frozen=true where id=2'],
    ['player loses approval',`update players set status='blocked' where id='${id(2)}'`]
  ]) await check('decision delivery rechecks access when '+reason,async () => {
    await as(92,2);
    const rid = await request();
    await as(90,2);
    await decide(rid,false);
    await as('postgres');
    const decision = await notice(rid,'field_rejected',92);
    await db.exec(sql);
    await as('service_role');
    assert.deepEqual(await claim(decision.token),[]);
    await as(92,2);
    assert.deepEqual(await inbox(decision.id),[]);
  });

  await check('ordinary pitch alerts keep their own routing and carry no manager request metadata',async () => {
    await db.exec(`insert into registrations(team_name,status,club_id) values ('Pitch','pending',2)`);
    assert.deepEqual(await recipients('booking'),[id(90)]);
    const [{token}] = await rows(`select token from admin_push_tokens t join admin_alerts a on a.id=t.alert_id
      where a.kind='booking'`);
    await as('service_role');
    const [record] = await claim(token);
    assert.equal(record.kind,'booking');
    assert.equal(record.field_request,null);
    assert.deepEqual(await claim(token),[]);
  });

  await db.exec(migration('20261231040000_club_captains'));
  const context = () => rpc('club_context');
  const markOwner = player => rpc('set_owner_captain',player);
  const secondBadges = { [id(2)]:'manager', [id(3)]:'manager' };

  await check('captain badges only identify approved players in the selected club',async () => {
    await db.exec(`insert into players values ('${id(4)}','First','approved','0500000001',2)`);
    await as('anon',1);
    assert.deepEqual((await context()).captains,{[id(1)]:'manager'});
    await as('anon',2);
    assert.deepEqual((await context()).captains,secondBadges);
    await denied(()=>markOwner(id(4)));
    await denied(()=>rows('select * from club_owner_captains'));
    await as(91,2);
    assert.deepEqual(await context(),{denied:true,home:1});
    await as(92,2);
    assert.deepEqual(await rpc('club_context',id(11)),{redirect:1});
    assert.deepEqual((await context()).captains,secondBadges);
    await denied(()=>markOwner(id(2)));
    await denied(()=>markOwner(null));
    await denied(()=>rows('select * from club_owner_captains'));
    await denied(()=>rows('insert into club_owner_captains(club_id,player_id,owner_id) values(2,$1,$2)',[id(2),id(90)]));
  });

  await check('gold takes precedence and can move or clear without changing permissions',async () => {
    await db.exec(`insert into players values ('${id(4)}','Fourth','approved','0500000004',2)`);
    await as(90,1);
    await markOwner(id(1));
    await as(90,2);
    await markOwner(id(2));
    await as(92,2);
    const manager = await context();
    assert.deepEqual(manager.captains,{[id(2)]:'owner',[id(3)]:'manager'});
    assert.equal(manager.owner,false);
    assert.equal(manager.manager,true);
    await denied(()=>markOwner(null));
    await as(90,2);
    await markOwner(id(4));
    await as('anon',2);
    const visitor = await context();
    assert.deepEqual(visitor.captains,{...secondBadges,[id(4)]:'owner'});
    assert.equal(visitor.owner,false);
    assert.equal(visitor.manager,false);
    await as('postgres');
    assert.deepEqual(await rows('select player_id from club_managers where club_id=2 order by player_id'),
      [{player_id:id(2)},{player_id:id(3)}]);
    await as(90,2);
    await markOwner(null);
    assert.deepEqual((await context()).captains,secondBadges);
    await as('anon',1);
    assert.deepEqual((await context()).captains,{[id(1)]:'owner'});
  });

  await check('wrong-club, unknown and unapproved selections preserve the existing badge',async () => {
    await db.exec(`insert into players values ('${id(4)}','Pending','pending','0500000004',2),
      ('${id(5)}','Blocked','blocked','0500000005',2)`);
    await as(90,2);
    await markOwner(id(2));
    for (const n of [1,4,5,999]) await denied(()=>markOwner(id(n)));
    assert.deepEqual((await context()).captains,{[id(2)]:'owner',[id(3)]:'manager'});
    await as('postgres');
    await rows("update players set status='blocked' where id=$1",[id(2)]);
    await as('anon',2);
    assert.deepEqual((await context()).captains,{[id(3)]:'manager'});
  });

  await check('blocking or reassigning a player permanently clears the gold band',async () => {
    await db.exec(`insert into players values ('${id(4)}','Fourth','approved','0500000004',2)`);
    for (const change of ["status='blocked'","phone='0500000005'"]) {
      await as(90,2);
      await markOwner(id(4));
      assert.equal((await context()).captains[id(4)],'owner');
      await as('postgres');
      await rows('update players set '+change+' where id=$1',[id(4)]);
      await rows("update players set status='approved',phone='0500000004' where id=$1",[id(4)]);
      await as('anon',2);
      assert.deepEqual((await context()).captains,secondBadges);
    }
  });

  await check('a captain marks an appointment, independent of device sessions, until revocation',async () => {
    await rows('delete from auth.sessions where user_id=$1',[id(91)]);
    await as(91,1);
    assert.equal((await context()).denied,true);
    await as('anon',1);
    assert.deepEqual((await context()).captains,{[id(1)]:'manager'});
    await as('postgres');
    await rows('delete from club_managers where club_id=1');
    await as('anon',1);
    assert.deepEqual((await context()).captains,{});
    await as('postgres');
    await rows('update clubs set frozen=true where id=2');
    await as('anon',2);
    assert.deepEqual(await context(),{denied:true,home:null});
    await as(90,2);
    await denied(()=>markOwner(id(2)));
  });
});
