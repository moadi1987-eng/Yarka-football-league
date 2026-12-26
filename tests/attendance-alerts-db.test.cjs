const {test} = require('node:test');
const assert = require('node:assert/strict');
const {PGlite} = require('@electric-sql/pglite');
const fs = require('node:fs');
const sql = name => fs.readFileSync('supabase/migrations/'+name+'.sql','utf8');
const id = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');

async function setup(db) {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    alter default privileges grant all on functions to anon,authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create schema net;
    create table net.calls(payload jsonb);
    create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int)
    returns bigint language plpgsql as $$
    begin
      if current_setting('test.network',true)='offline' then raise exception 'simulated outage'; end if;
      insert into net.calls values(body); return 1;
    end $$;
    create schema cron;
    create table cron.jobs(name text,schedule text,command text);
    create function cron.schedule(text,text,text) returns bigint language sql as $$
      insert into cron.jobs values($1,$2,$3); select 1::bigint
    $$;
    set time zone 'Pacific/Honolulu';
    create table league_rating_admins(user_id uuid primary key);
    insert into league_rating_admins values('${id(91)}'),('${id(92)}');
    create table members(id uuid primary key,full_name text,status text);
    create table registrations(id uuid primary key,team_name text,status text,game_id uuid);
    create table games(id uuid primary key,game_date date,start_time text,end_time text,
      title text,status text default 'open',max_players int default 18,
      cancelled boolean default false,series_paused boolean default false);
    create table players(id uuid primary key,full_name text,status text);
    create table game_signups(game_id uuid,player_id uuid,queue_no bigint generated always as identity,
      primary key(game_id,player_id));
    create table league_attendance(game_id uuid,player_id uuid,status text);
    create table league_game_reminders(game_id uuid,subscription jsonb,token uuid,queued_at timestamptz);
    create function league_reminder_due(g public.games) returns boolean language sql as $$select true$$;
    create table league_bench_devices(game_id uuid,player_id uuid,token uuid,queued_at timestamptz,subscription jsonb);
    create table league_bench_queue(game_id uuid,player_id uuid);
    create table league_promotions(id uuid primary key default gen_random_uuid(),game_id uuid,player_id uuid,
      replaced_id uuid,confirmed_at timestamptz,created_at timestamptz default now(),unique(game_id,player_id));
    create function league_bench_live(g public.games) returns boolean language sql as
      $$select not g.cancelled and not g.series_paused$$;
    insert into games(id) values('${id(100)}');
    insert into players select ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'Player '||i,'approved'
      from generate_series(1,25) i;
    insert into game_signups(game_id,player_id) select '${id(100)}',id from players order by id;
  `);
  await db.exec(sql('20261220001500_admin_registration_alerts')
    .replace(/^create extension .*pg_net.*;$/mi,'').replace(/^alter publication supabase_realtime .*;$/mi,''));
  await db.exec(`
    alter table admin_push_tokens add column opening_attempt_at timestamptz;
    insert into admin_push_devices values('device','${id(91)}','{"endpoint":"device"}');
  `);
  const four = sql('20261222170000_four_teams');
  const reports = sql('20261225110000_kickoff_reports');
  await db.exec(four.slice(four.indexOf('create function public.league_match_capacity'),four.indexOf('-- The bench trigger')));
  await db.exec(four.slice(four.indexOf('create or replace function public.league_attendance_roster'),
    four.indexOf('create or replace function public.league_next_match')));
  await db.exec(reports.slice(reports.indexOf('create or replace function public.league_report_window'),
    reports.indexOf('revoke all on function public.league_report_window')));
  await db.exec(sql('20261222190000_signup_activity'));
  await db.exec(sql('20261226100000_attendance_alerts'));
}

test('private manager check-in reminders',async t=>{
  const db = new PGlite();
  t.after(()=>db.close());
  await setup(db);
  const game = id(100);
  const rows = async (stmt,args=[]) => (await db.query(stmt,args)).rows;
  const clock = async (elapsed,duration=120) => rows(`
    update games set game_date=start_at::date,start_time=start_at::time::text,
      end_time=(start_at+make_interval(mins=>$2))::time::text
    from (select (statement_timestamp() at time zone 'Asia/Jerusalem')-make_interval(mins=>$1) as start_at) d
  `,[elapsed,duration]);
  const dispatch = () => rows('select league_dispatch_checkins()');
  const promote = n => rows('insert into league_promotions(game_id,player_id) values($1,$2)',[game,id(n)]);
  const close = () => rows("update games set status='closed'");
  const alerts = () => rows('select kind from admin_alerts order by owner_id,kind');
  const calls = () => rows('select payload from net.calls');
  const claim = token => rows('select * from admin_push_claim($1)',[token]);
  const role = async (name='postgres',n=91) => db.exec(
    `reset role;set request.jwt.claim.sub='${id(n)}';set role ${name}`);
  const check = (name,fn)=>t.test(name,async()=>{
    await db.exec('begin');
    try {await fn();} finally {await db.exec('rollback');}
  });
  assert.equal((await rows("select * from cron.jobs where name='yarka-manager-checkins'"))[0].schedule,'* * * * *');
  assert.deepEqual(await calls(),[]);

  await check('manual close records one alert per manager and only calls enrolled devices',async()=>{
    await clock(-90);
    await promote(1);await promote(2);
    await close();await dispatch();
    await db.exec("update games set status='open'");
    await close();
    assert.deepEqual(await alerts(),Array(2).fill({kind:'confirmation_due'}));
    const requests=await calls();
    assert.equal(requests.length,1);
    assert.deepEqual(Object.keys(requests[0].payload),['token']);
    const {token}=requests[0].payload;
    for(const owner of [91,92,93]){
      await role('authenticated',owner);
      const inbox=await rows('select * from admin_recent_alerts()');
      assert.equal(inbox.length,owner===93?0:1);
      if(inbox.length){
        assert.equal(inbox[0].target_id,game);
        assert.equal(inbox[0].name,null);
      }
    }
    await role('service_role');
    const messages=await claim(token);
    assert.equal(messages.length,1);
    assert.equal(messages[0].kind,'confirmation_due');
    assert.deepEqual(await claim(token),[]);
  });

  await check('automatic closing waits for kickoff and ignores normal signups and waiting subs',async()=>{
    await clock(-1);await promote(19);await dispatch();
    await clock(1);await dispatch();
    assert.deepEqual(await alerts(),[]);
    await promote(1);await dispatch();await dispatch();
    assert.deepEqual(await alerts(),Array(2).fill({kind:'confirmation_due'}));
    await db.exec('update league_promotions set confirmed_at=now()');
    assert.deepEqual(await claim((await calls())[0].payload.token),[]);
    await role('authenticated');
    assert.deepEqual(await rows('select * from admin_recent_alerts()'),[]);
  });

  await check('recording arrival resolves only the matching outstanding promotion',async()=>{
    await clock(1);await promote(1);await promote(2);await dispatch();
    await db.query("insert into league_attendance values($1,$2,'present')",[game,id(1)]);
    assert.deepEqual(await rows('select confirmed_at is not null as done from league_promotions order by player_id'),[{done:true},{done:false}]);
    await db.query("insert into league_attendance values($1,$2,'present')",[game,id(2)]);
    assert.deepEqual(await claim((await calls())[0].payload.token),[]);
  });

  await check('after 15 minutes only unmarked active players count, even when registration was closed',async()=>{
    await clock(14);await close();await dispatch();
    assert.deepEqual(await alerts(),[]);
    await db.exec(`insert into league_attendance
      select game_id,player_id,case when queue_no=1 then 'absent' else 'present' end
      from game_signups where queue_no<=18`);
    await clock(15);await dispatch();
    assert.deepEqual(await alerts(),[]);
    await db.exec('update games set max_players=24');
    await dispatch();await dispatch();
    assert.deepEqual(await alerts(),Array(2).fill({kind:'attendance_due'}));
    assert.equal((await calls()).length,1);
    await db.exec(`insert into league_attendance select game_id,player_id,'present'
      from game_signups where queue_no between 19 and 24`);
    assert.deepEqual(await claim((await calls())[0].payload.token),[]);
  });

  await check('paused, cancelled, finished and older matches stay silent',async()=>{
    await clock(1);await promote(1);
    await db.exec('update games set cancelled=true');await close();await dispatch();
    await db.exec('update games set cancelled=false,series_paused=true');await dispatch();
    await clock(16);await dispatch();
    await db.exec('update games set series_paused=false');
    await clock(16,10);await dispatch();
    await clock(45);await dispatch();
    await clock(1441);await dispatch();
    assert.deepEqual(await calls(),[]);assert.deepEqual(await alerts(),[]);
  });

  await check('outage retries the same ticket, but a cancelled fixture no longer delivers it',async()=>{
    await clock(16);await db.exec("set test.network='offline'");await dispatch();
    const [{token}]=await rows('select token from admin_push_tokens');
    assert.deepEqual(await calls(),[]);
    await db.exec("set test.network='online'");await dispatch();
    assert.deepEqual(await calls(),[{payload:{token}}]);
    await db.exec('update games set cancelled=true');
    assert.deepEqual(await claim(token),[]);
    await role('authenticated');
    assert.deepEqual(await rows('select * from admin_recent_alerts()'),[]);
  });

  await check('opening alerts and existing private inbox behavior remain intact',async()=>{
    await clock(-60);
    await db.exec(`insert into admin_alerts(owner_id,game_id,kind) values('${id(91)}','${game}','opening');
      insert into admin_push_tokens(alert_id) select id from admin_alerts;`);
    await dispatch();
    const [{token}]=await rows('select token from admin_push_tokens');
    assert.equal((await claim(token))[0].kind,'opening');
    await role('authenticated');
    assert.equal((await rows('select * from admin_recent_alerts()'))[0].kind,'opening');
  });

  for (const name of ['anon','authenticated']) {
    await check(name+' cannot enqueue or claim check-in pushes',async()=>{
      await role(name);
      for(const statement of ['select league_dispatch_checkins()', "select league_checkin_due(jsonb_populate_record(null::games,'{}'),'attendance_due')",
        'select * from admin_push_claim(null)']){
        await db.exec('savepoint denied');
        await assert.rejects(rows(statement),{code:'42501'},statement);
        await db.exec('rollback to denied');
      }
    });
  }
});
