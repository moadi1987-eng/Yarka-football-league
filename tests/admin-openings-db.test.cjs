const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const sql = file => fs.readFileSync('supabase/migrations/' + file, 'utf8');
const browser = n => ({
  endpoint: 'https://fcm.googleapis.com/fcm/send/browser' + n,
  keys: { auth: 'A'.repeat(22), p256dh: 'B'.repeat(87) }
});

test('scheduled registration openings in the private manager inbox', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const rows = async (query, args) => (await db.query(query, args)).rows;
  const value = async (query, args) => (await rows('select ' + query + ' as result', args))[0].result;
  const as = (role = 'postgres', user = 99) =>
    db.exec(`reset role; set request.jwt.claim.sub='${role === 'authenticated' ? id(user) : ''}'; set role ${role}`);
  // Record scheduled SQL and webhook bodies locally. No network extensions or real devices.
  await db.exec(`
    create role anon; create role authenticated; create role service_role; create role unrelated;
    create schema auth;
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table league_rating_admins(user_id uuid primary key);
    insert into league_rating_admins values ('${id(99)}'), ('${id(98)}');
    create table members(id uuid primary key, full_name text, status text);
    create table registrations(id uuid primary key, team_name text, status text, game_id uuid);
    create table players(id uuid primary key, full_name text, status text);
    create table game_signups(game_id uuid, player_id uuid, primary key(game_id,player_id));
    create table games(id uuid primary key, game_date date, start_time text, title text, opens_at timestamptz,
      status text default 'open', cancelled boolean default false, series_paused boolean default false);
    insert into games(id,game_date,start_time,opens_at)
      select ('00000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,
        (now() at time zone 'Asia/Jerusalem')::date+2, '20:00', now()+interval '1 hour'
      from generate_series(1,12) i;
    update games set title='Evening match' where id='${id(1)}';
    update games set opens_at=null where id='${id(11)}';
    update games set opens_at=now()-interval '2 hours' where id='${id(12)}';
    insert into games(id,game_date,start_time,status,series_paused)
      values ('${id(13)}',(now() at time zone 'Asia/Jerusalem')::date+1,'20:00','closed',false),
             ('${id(14)}',(now() at time zone 'Asia/Jerusalem')::date+1,'20:00','open',true);
    create schema net;
    create table net.calls(seq serial, payload jsonb);
    create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int)
    returns bigint language plpgsql as $$
    begin
      if current_setting('test.network',true)='offline' then raise exception 'simulated outage'; end if;
      insert into net.calls(payload) values(body);
      return 1;
    end $$;
    create schema cron;
    create table cron.jobs(name text, schedule text, command text);
    create function cron.schedule(text,text,text) returns bigint language sql as $$
      insert into cron.jobs values ($1,$2,$3); select 1::bigint
    $$;
    set time zone 'Pacific/Honolulu';
    alter default privileges grant all on tables to anon, authenticated;
    alter default privileges grant all on functions to anon, authenticated;
  `);
  await db.exec(sql('20261220001500_admin_registration_alerts.sql')
    .replace(/^create extension .*pg_net.*;$/mi,'').replace(/^alter publication supabase_realtime .*;$/mi,''));
  await db.exec(sql('20261220082000_game_reminders.sql'));
  await db.exec(sql('20261220100000_admin_openings.sql'));
  const [job] = await rows("select command from cron.jobs where schedule='* * * * *' and name='yarka-admin-openings'");
  assert.ok(job, 'schedule a separate opening check every minute');
  const tick = () => db.exec(job.command);
  const change = (n, patch) => rows('update games set ' + patch + ' where id=$1', [id(n)]);
  const open = n => change(n, "opens_at=now()-interval '1 second'");
  const inbox = async (user = 99, alert = null) => {
    await as('authenticated', user);
    const alerts = await rows('select *,game_date::text as day from admin_recent_alerts($1)', [alert]);
    await as();
    return alerts;
  };
  const calls = () => rows('select payload from net.calls order by seq');
  const claim = async token => {
    await as('service_role');
    const result = await rows('select * from admin_push_claim($1)', [token]);
    await as();
    return result;
  };
  const gameAlerts = n => rows("select * from admin_alerts where kind='opening' and game_id=$1", [id(n)]);
  const device = browser(1);

  await t.test('migration ignores existing open dates and keeps dispatch and tracking private', async () => {
    await tick();
    assert.deepEqual(await inbox(), []);
    assert.deepEqual(await calls(), []);
    for (const role of ['anon','authenticated','unrelated']) {
      await as(role);
      await assert.rejects(tick(), { code: '42501' });
      await assert.rejects(rows('select * from league_admin_openings'), { code: '42501' });
      await assert.rejects(rows('delete from league_admin_openings'), { code: '42501' });
    }
    await as();
    assert.equal((await rows("select relrowsecurity from pg_class where relname='league_admin_openings'"))[0].relrowsecurity, true);
    await as('authenticated');
    assert.equal(await value('admin_push_subscribe($1)', [device]), true);
    await as();
  });

  await t.test('manual opening of an existing schedule alerts each manager once and pushes only to enrolled browsers', async () => {
    await change(1, 'opens_at=null');
    await tick();
    await tick();
    const [one] = await inbox();
    const [two] = await inbox(98);
    assert.notEqual(one.id, two.id);
    assert.equal(one.kind, 'opening');
    assert.equal(one.target_id, id(1));
    assert.equal(one.name, 'Evening match');
    assert.equal(one.start_time, '20:00');
    assert.equal(one.day, (await rows('select game_date::text as day from games where id=$1', [id(1)]))[0].day);
    assert.equal(one.read_at, null);
    assert.deepEqual(await inbox(97), []);
    assert.deepEqual(await inbox(98, one.id), []);
    assert.deepEqual(await inbox(99, one.id), [one]);
    assert.deepEqual((await gameAlerts(1)).map(a => a.player_id), [null,null]);
    const webhooks = await calls();
    assert.equal(webhooks.length, 1);
    assert.deepEqual(Object.keys(webhooks[0].payload), ['token']);
    const { token } = webhooks[0].payload;
    assert.deepEqual(await claim(token), [{ id: one.id, kind: 'opening', subscription: device }]);
    assert.deepEqual(await claim(token), []);
    await db.exec("delete from admin_alerts where kind='opening'");
    await tick();
    assert.deepEqual(await gameAlerts(1), [], 'inbox pruning must not cause duplicate dispatch');
    assert.equal((await calls()).length, 1);
  });

  await t.test('a new schedule opens by the clock, then rescheduling invalidates the old ticket and rearms it', async () => {
    await db.exec(`insert into games(id,game_date,start_time,opens_at)
      values ('${id(20)}',(now() at time zone 'Asia/Jerusalem')::date+3,'22:00',clock_timestamp()+interval '300 milliseconds')`);
    await new Promise(resolve => setTimeout(resolve, 400));
    await tick();
    const first = await gameAlerts(20);
    assert.equal(first.length, 2);
    const firstToken = (await calls()).at(-1).payload.token;
    await change(20, "opens_at=now()+interval '4 hours'");
    await tick();
    assert.deepEqual(await gameAlerts(20), []);
    await change(20, "opens_at=now()+interval '30 minutes'");
    await tick();
    assert.deepEqual(await gameAlerts(20), []);
    await open(20);
    await tick();
    const next = await gameAlerts(20);
    assert.equal(next.length, 2);
    assert.ok(next.every(a => !first.some(old => old.id === a.id)));
    assert.deepEqual(await claim(firstToken), []);
    const token = (await calls()).at(-1).payload.token;
    await as('authenticated');
    await rows('select admin_alerts_read($1)', [next.map(a => a.id)]);
    await as();
    assert.deepEqual(await claim(token), []);
    assert.equal((await inbox(98))[0].read_at, null);
  });

  await t.test('cancelled, paused, closed or started games never send stale alerts', async () => {
    const started = "(now() at time zone 'Asia/Jerusalem')-interval '2 minutes'";
    const patches = ['cancelled=true', 'series_paused=true', "status='closed'",
      `game_date=(${started})::date,start_time=to_char(${started},'HH24:MI')`];
    for (const [i, patch] of patches.entries()) {
      const n = i + 2;
      await open(n);
      await change(n, patch);
      await tick();
      assert.deepEqual(await gameAlerts(n), []);
      const queued = i + 6;
      await open(queued);
      await tick();
      assert.equal((await gameAlerts(queued)).length, 2);
      const { token } = (await calls()).at(-1).payload;
      await change(queued, patch);
      assert.deepEqual(await claim(token), []);
    }
    await change(3, 'series_paused=false');
    await change(4, "status='open'");
    await tick();
    await tick();
    assert.equal((await gameAlerts(3)).length, 2);
    assert.equal((await gameAlerts(4)).length, 2);
    await rows('delete from games where id=$1', [id(4)]);
    assert.deepEqual(await gameAlerts(4), []);
  });

  await t.test('an offline webhook leaves the inbox intact and existing admin and player deliveries still work', async () => {
    await open(10);
    const before = (await calls()).length;
    await db.exec("set test.network='offline'");
    await tick();
    await db.exec("set test.network='online'");
    await tick();
    assert.equal((await gameAlerts(10)).length, 2);
    assert.equal((await calls()).length, before + 1, 'retry after the webhook comes back online');
    const [first] = await gameAlerts(10);
    const last = (await calls()).at(-1).payload.token;
    await tick();
    assert.equal((await calls()).length, before + 1, 'do not retry prematurely');
    await rows("update admin_push_tokens set opening_attempt_at=now()-interval '2 minutes' where token=$1",[last]);
    await tick();
    assert.equal((await calls()).length, before + 2);
    assert.equal((await calls()).at(-1).payload.token,last);
    assert.equal((await claim(last)).length,1);
    assert.deepEqual(await claim(last),[]);
    await tick();
    assert.equal((await calls()).length, before + 2, 'a consumed ticket cannot be dispatched again');
    assert.equal((await gameAlerts(10)).length,2);
    assert.ok((await gameAlerts(10)).some(a=>a.id===first.id));
    await db.exec(`insert into players values ('${id(70)}','Example','approved');
      insert into game_signups values ('${id(10)}','${id(70)}')`);
    const signup = (await inbox()).find(a => a.kind === 'signup');
    assert.equal(signup.name, 'Example');
    assert.equal(signup.target_id, id(10));
    assert.deepEqual(await claim((await calls()).at(-1).payload.token),
      [{ id: signup.id, kind: 'signup', subscription: device }]);
    await change(11, "opens_at=now()+interval '1 hour'");
    await as('anon');
    await value('league_reminder_subscribe($1,$2)', [id(11), browser(2)]);
    await as();
    await open(11);
    await db.exec('select league_dispatch_reminders()');
    assert.deepEqual(await claim((await calls()).at(-1).payload.token),
      [{ id: id(11), kind: 'reminder', subscription: browser(2) }]);
    await tick();
    assert.equal((await gameAlerts(11)).length, 2);
  });

  await t.test('new games already open and initially unavailable games alert once at first availability', async () => {
    await db.exec(`insert into games(id,game_date,start_time,opens_at)
      values ('${id(21)}',(now() at time zone 'Asia/Jerusalem')::date+1,'22:00',now()-interval '2 hours')`);
    await change(13, "status='open'");
    await change(14, 'series_paused=false');
    await tick();
    for (const n of [13,14,21]) assert.equal((await gameAlerts(n)).length,2);
    await change(21, "status='closed'");
    await change(21, "status='open'");
    await tick();
    assert.equal((await gameAlerts(21)).length,2);
    assert.deepEqual(await gameAlerts(12),[]);
  });
});
