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

test('one-shot game opening reminders', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const rows = async (query, args) => (await db.query(query, args)).rows;
  const value = async (query, args) => (await rows('select ' + query + ' as result', args))[0].result;
  const as = (role = 'postgres') =>
    db.exec(`reset role; set request.jwt.claim.sub='${role === 'authenticated' ? id(99) : ''}'; set role ${role}`);
  // Record scheduled SQL and webhook bodies locally. No network extensions or real devices.
  await db.exec(`
    create role anon; create role authenticated; create role service_role; create role unrelated;
    create schema auth;
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table league_rating_admins(user_id uuid primary key);
    insert into league_rating_admins values ('${id(99)}');
    create table members(id uuid primary key, full_name text, status text);
    create table registrations(id uuid primary key, team_name text, status text, game_id uuid);
    create table players(id uuid primary key, full_name text, status text);
    create table game_signups(game_id uuid, player_id uuid, primary key(game_id,player_id));
    create table games(id uuid primary key, game_date date, start_time text, opens_at timestamptz,
      status text default 'open', cancelled boolean default false, series_paused boolean default false);
    insert into games(id,game_date,start_time,opens_at)
      select ('00000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,
        (now() at time zone 'Asia/Jerusalem')::date+2, '20:00', now()+interval '1 hour'
      from generate_series(1,12) i;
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
  const [job] = await rows("select command from cron.jobs where schedule='* * * * *'");
  assert.ok(job, 'a minute-by-minute job is required');
  const tick = () => db.exec(job.command);
  const tokens = async () => (await rows('select payload from net.calls order by seq')).map(({ payload }) => {
    assert.deepEqual(Object.keys(payload), ['token']);
    return payload.token;
  });
  const subscribe = (game, device) => value('league_reminder_subscribe($1,$2)', [id(game), device]);
  const enabled = (game, device) => value('league_reminder_enabled($1,$2)', [id(game), device.endpoint]);
  const active = device => value('league_reminders_active($1)', [device.endpoint]);
  const cancel = (game, device) => value('league_reminder_cancel($1,$2)', [id(game), device.endpoint]);
  const change = (game, patch) => rows('update games set ' + patch + ' where id=$1', [id(game)]);
  const open = game => change(game, "opens_at=now()-interval '1 second'");
  const claim = token => rows('select * from admin_push_claim($1)', [token]);
  const expire = device => value('admin_push_expire($1)', [device.endpoint]);
  const a = browser(1), b = browser(2);

  await t.test('public subscriptions are scoped to the game and device, with no public dispatch or table access', async () => {
    await as('authenticated');
    const managerKey = await value('admin_push_key()');
    for (const role of ['anon','authenticated']) {
      await as(role);
      assert.equal(await value('league_reminder_key()'), managerKey);
      assert.equal(await subscribe(1, a), true);
      assert.equal(await enabled(1, a), true);
      assert.equal(await enabled(1, b), false);
      assert.equal(await enabled(2, a), false);
      assert.equal(await subscribe(2, a), true);
      assert.equal(await cancel(1, a), true);
      assert.equal(await cancel(1, a), true);
      assert.equal(await active(a), true);
      assert.equal(await cancel(2, a), true);
      assert.equal(await active(a), false);
      for (const fn of [tick, () => claim(id(1)), () => expire(a),
        () => rows('select * from league_game_reminders'), () => rows('delete from league_game_reminders')]) {
        await assert.rejects(fn(), { code: '42501' });
      }
    }
    await as('unrelated');
    await assert.rejects(subscribe(1, a), { code: '42501' });
    await as();
    assert.equal((await rows("select relrowsecurity from pg_class where relname='league_game_reminders'"))[0].relrowsecurity, true);
  });

  await t.test('rejects invalid subscriptions and unavailable or already-open dates', async () => {
    const invalid = { code: '22023' };
    await as('anon');
    for (const endpoint of ['https://example.com/no', 'https://fcm.googleapis.com.example.com/path',
      'http://fcm.googleapis.com/path', 'https://fcm.googleapis.com/path#fragment']) {
      await assert.rejects(subscribe(1, { ...a, endpoint }), invalid);
    }
    await assert.rejects(subscribe(1, { endpoint: a.endpoint }), invalid);
    await assert.rejects(subscribe(1, { ...a, keys: { ...a.keys, auth: 'short' } }), invalid);
    await assert.rejects(subscribe(1, { ...a, keys: { ...a.keys, p256dh: '*'.repeat(87) } }), invalid);
    await assert.rejects(subscribe(55, a), invalid);
    await as();
    for (const patch of ['cancelled=true', 'series_paused=true', "status='closed'",
      'opens_at=null', "opens_at=now()-interval '1 hour'", "opens_at=now()+interval '7 days'"]) {
      await change(12, "cancelled=false,series_paused=false,status='open',opens_at=now()+interval '1 hour'");
      await change(12, patch);
      await assert.rejects(subscribe(12, a), invalid);
    }
    assert.equal(await active(a), false);
  });

  await t.test('rescheduling is checked at dispatch and again at claim, once per endpoint', async () => {
    await subscribe(1, { ...a, ignored: 'never forwarded' });
    await subscribe(1, a);
    await subscribe(1, b);
    await tick();
    assert.deepEqual(await tokens(), []);
    await open(1);
    await tick();
    await tick();
    const first = await tokens();
    assert.equal(first.length, 2);
    await change(1, "opens_at=now()+interval '1 hour'");
    await as('service_role');
    assert.deepEqual(await claim(first[0]), []);
    await as();
    await change(1, 'opens_at=null');
    await db.exec("update league_game_reminders set queued_at=now()-interval '11 minutes' where token is not null");
    await tick();
    const sent = await tokens();
    assert.equal(sent.length, 4);
    await as('service_role');
    assert.deepEqual(await claim(first[1]), []);
    const results = [...await claim(sent[2]), ...await claim(sent[3])];
    assert.deepEqual(results.sort((x,y) => x.subscription.endpoint.localeCompare(y.subscription.endpoint)),
      [a,b].map(subscription => ({ id: id(1), kind: 'reminder', subscription })));
    assert.deepEqual(await claim(sent[2]), []);
    await as();
    await tick();
    assert.equal((await tokens()).length, 4);
    assert.equal(await active(a), false);
    assert.equal(await active(b), false);
  });

  await t.test('cancelled, paused, closed, started and unsubscribed dates do not dispatch or claim', async () => {
    const started = "(now() at time zone 'Asia/Jerusalem')-interval '5 minutes'";
    const patches = ['cancelled=true', 'series_paused=true', "status='closed'",
      `game_date=(${started})::date,start_time=to_char(${started},'HH24:MI')`];
    for (const [i, patch] of patches.entries()) {
      const n = i + 2;
      await subscribe(n, a);
      await open(n);
      await change(n, patch);
      const before = (await tokens()).length;
      await tick();
      assert.equal((await tokens()).length, before);
      assert.equal(await enabled(n, a), i === 1 || i === 2);
      await cancel(n, a);
      const queued = i + 6;
      await subscribe(queued, a);
      await open(queued);
      await tick();
      const last = (await tokens()).at(-1);
      await change(queued, patch);
      assert.deepEqual(await claim(last), []);
      await cancel(queued, a);
    }
    await subscribe(10, a);
    await open(10);
    await tick();
    const last = (await tokens()).at(-1);
    await cancel(10, a);
    assert.deepEqual(await claim(last), []);
  });

  await t.test('an outage or unclaimed request is retried without reusing the old ticket', async () => {
    await subscribe(11, b);
    await open(11);
    const count = (await tokens()).length;
    await db.exec("set test.network='offline'");
    await tick();
    assert.equal((await tokens()).length, count);
    await db.exec("set test.network='online'");
    await tick();
    const token = (await tokens()).at(-1);
    assert.equal((await tokens()).length, count + 1);
    await db.exec("update league_game_reminders set queued_at=now()-interval '11 minutes' where token is not null");
    assert.deepEqual(await claim(token), []);
    await tick();
    const retry = (await tokens()).at(-1);
    assert.notEqual(retry, token);
    assert.deepEqual(await claim(token), []);
    assert.deepEqual(await claim(retry), [{ id: id(11), kind: 'reminder', subscription: b }]);
  });

  await t.test('admin pushes still claim once, while expiring a device clears both kinds of subscription', async () => {
    await as('authenticated');
    await value('admin_push_subscribe($1)', [a]);
    await as();
    await db.exec(`insert into members values ('${id(90)}','Example','pending')`);
    const token = (await tokens()).at(-1);
    await as('service_role');
    const alert = await claim(token);
    assert.equal(alert.length, 1);
    assert.equal(alert[0].kind, 'member');
    assert.deepEqual(alert[0].subscription, a);
    assert.deepEqual(await claim(token), []);
    await as();
    await change(1, "opens_at=now()+interval '1 hour'");
    await subscribe(1, a);
    await subscribe(1, b);
    await as('service_role');
    await expire(a);
    await as('authenticated');
    assert.equal(await value('admin_push_enabled($1)', [a.endpoint]), false);
    assert.equal(await active(a), false);
    assert.equal(await active(b), true);
    await as();
    await rows('delete from games where id=$1', [id(1)]);
    assert.equal(await active(b), false);
  });
});
