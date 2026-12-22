const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const device = n => ({
  endpoint: 'https://fcm.googleapis.com/fcm/send/example' + n,
  keys: { auth: 'A'.repeat(22), p256dh: 'B'.repeat(87) }
});

test('a manager can test web push on this device only', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  const rpc = async (name, ...args) => (await rows(
    'select ' + name + '(' + args.map((_,i) => '$' + (i+1)).join(',') + ') as result', args))[0].result;
  const as = (role = 'postgres', user = 1) =>
    db.exec(`reset role; set request.jwt.claim.sub='${role === 'authenticated' ? id(user) : ''}'; set role ${role}`);
  // Stubs record scheduled jobs and webhook payloads without contacting a push service.
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table league_rating_admins(user_id uuid primary key);
    insert into league_rating_admins values ('${id(1)}'), ('${id(2)}');
    create table admin_push_devices(endpoint text primary key,
      owner_id uuid not null references league_rating_admins on delete cascade, subscription jsonb not null);
    create table games(id uuid primary key, game_date date, start_time text, end_time text,
      cancelled boolean default false, series_paused boolean default false);
    insert into games(id,game_date,start_time,end_time) values
      ('${id(10)}',current_date-1,'08:00','10:00'), ('${id(11)}',current_date+2,'08:00','10:00');
    create function league_bench_live(g games) returns boolean language sql stable as $$
      select not g.cancelled and not g.series_paused
        and g.game_date + g.end_time::time > (statement_timestamp() at time zone 'Asia/Jerusalem')
    $$;
    create table admin_alerts(id uuid primary key default gen_random_uuid(),
      owner_id uuid not null references league_rating_admins on delete cascade,
      kind text not null check(kind in ('opening','promotion')), game_id uuid references games on delete cascade,
      member_id uuid, booking_id uuid, player_id uuid, created_at timestamptz default now(), read_at timestamptz);
    create schema net;
    create table net.calls(payload jsonb);
    create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int)
      returns bigint language sql as $$insert into net.calls values(body); select 1::bigint$$;
    create schema cron;
    create table cron.jobs(name text,schedule text,command text);
    create function cron.schedule(text,text,text) returns bigint language sql as $$
      insert into cron.jobs values($1,$2,$3); select 1::bigint
    $$;
    alter default privileges grant all on tables to authenticated,anon;
    alter default privileges grant all on functions to authenticated,anon;
  `);
  for (const name of ['20261222150000_private_promotion_test', '20261222160000_push_device_test']) {
    await db.exec(fs.readFileSync('supabase/migrations/' + name + '.sql', 'utf8'));
  }
  const [job] = await rows("select command from cron.jobs where command like '%league_dispatch_device_tests%'");
  assert.ok(job, 'the scheduler must process due device checks');
  const schedule = (n = 1) => rpc('admin_device_test', device(n).endpoint);
  const status = (n = 1) => rpc('admin_device_test_status', device(n).endpoint);
  const claim = token => rows('select * from admin_device_test_claim($1)', [token]);
  const result = (receipt, ok) => rpc('admin_device_test_result', receipt, ok);
  const acknowledge = (receipt, shown) => rpc('admin_device_test_receipt', receipt, shown);
  const alerts = () => rows('select id,owner_id,game_id,kind,player_id from admin_alerts');
  const logout = () => rows('delete from admin_push_devices where endpoint=$1', [device(1).endpoint]);
  const tick = () => db.exec(job.command);
  async function dispatch(probe) {
    await as();
    await rows("update admin_device_tests set due_at=now()-interval '1 second' where id=$1", [probe.id]);
    await tick();
    await tick();
    const requests = await rows('select payload from net.calls');
    assert.equal(requests.length, 1);
    assert.deepEqual(Object.keys(requests[0].payload), ['probe']);
    const token = requests[0].payload.probe;
    assert.ok(token && token !== probe.id);
    assert.deepEqual(await alerts(), [], 'only a valid claim can create the private alert');
    return token;
  }
  t.beforeEach(async () => {
    await as();
    await db.exec('truncate admin_device_tests,admin_alerts,net.calls; delete from admin_push_devices; update games set cancelled=false');
    // Two browsers owned by one manager, a third owned by someone else.
    for (const n of [1,2,3]) {
      await rows('insert into admin_push_devices(endpoint,owner_id,subscription) values($1,$2,$3)',
        [device(n).endpoint, id(n === 3 ? 2 : 1), device(n)]);
    }
    await as('authenticated');
  });

  await t.test('only the owner can schedule or read a check and service calls are private', async () => {
    const denied = { code: '42501' };
    assert.equal(await status(), null);
    await schedule();
    await assert.rejects(schedule(3), denied);
    await assert.rejects(schedule(99), denied);
    for (const user of [2, 3]) {
      await as('authenticated', user);
      await assert.rejects(schedule(), denied);
      assert.equal(await status(), null);
    }
    for (const role of ['authenticated', 'anon']) {
      await as(role);
      await assert.rejects(rows('select * from admin_device_tests'), denied);
      await assert.rejects(rows('delete from admin_device_tests'), denied);
      await assert.rejects(tick(), denied);
      await assert.rejects(claim(id(3)), denied);
      await assert.rejects(result(id(3), true), denied);
      await assert.rejects(acknowledge(id(3), true), denied);
    }
    await assert.rejects(schedule(), denied);
    await assert.rejects(status(), denied);
  });

  await t.test('one delayed request targets the selected browser, reports transport, then display', async () => {
    const [{ start }] = await rows('select now() as start');
    const probe = await schedule();
    assert.equal(probe.state, 'scheduled');
    assert.ok(Date.parse(probe.due_at) - start >= 19999);
    assert.equal((await schedule()).id, probe.id);
    assert.equal((await status()).id, probe.id);
    assert.equal(await status(2), null);
    await as();
    await tick();
    assert.deepEqual(await rows('select * from net.calls'), []);
    const token = await dispatch(probe);
    await as('authenticated');
    const queued = await status();
    assert.equal(queued.state, 'sending');
    assert.equal((await schedule()).id, probe.id);
    for (const key of ['token','receipt','subscription','endpoint']) assert.equal(queued[key], undefined);
    await as('service_role');
    assert.deepEqual(await claim(id(3)), []);
    assert.equal(await acknowledge(token, true), false);
    const messages = await claim(token);
    assert.equal(messages.length, 1);
    const delivery = messages[0];
    assert.equal(delivery.kind, 'promotion_test');
    assert.deepEqual(delivery.subscription, device(1));
    assert.ok(delivery.receipt && delivery.receipt !== token && delivery.receipt !== delivery.id);
    assert.deepEqual(await claim(token), []);
    await as();
    assert.deepEqual(await alerts(), [
      { id: delivery.id, owner_id: id(1), game_id: id(11), kind: 'promotion_test', player_id: null }
    ]);
    await as('service_role');
    assert.equal(await result(id(3), true), false);
    assert.equal(await result(delivery.receipt, true), true);
    assert.equal(await result(delivery.receipt, false), false);
    await as('authenticated');
    assert.equal((await status()).state, 'accepted');
    assert.equal((await schedule()).id, probe.id);
    await as('service_role');
    assert.equal(await acknowledge(delivery.receipt, true), true);
    assert.equal(await acknowledge(delivery.receipt, false), false);
    await as('authenticated');
    assert.equal((await status()).state, 'shown');
    assert.equal(await status(2), null);
    const retry = await schedule();
    assert.notEqual(retry.id, probe.id);
    assert.equal(retry.state, 'scheduled');
    await as('authenticated', 2);
    assert.equal(await status(), null);
  });

  await t.test('display failure overrides a later transport success', async () => {
    const token = await dispatch(await schedule());
    await as('service_role');
    const [{ receipt }] = await claim(token);
    assert.equal(await acknowledge(receipt, false), true);
    await result(receipt, true);
    await as('authenticated');
    assert.equal((await status()).state, 'blocked');
  });

  await t.test('the provider rejecting a request never counts as a displayed notification', async () => {
    const token = await dispatch(await schedule());
    await as('service_role');
    const [{ receipt }] = await claim(token);
    assert.equal(await result(receipt, false), true);
    await as('authenticated');
    assert.equal((await status()).state, 'failed');
  });

  await t.test('an expired token cannot be claimed, and a new test replaces the old check', async () => {
    const initial = await schedule();
    const token = await dispatch(initial);
    await rows("update admin_device_tests set due_at=now()-interval '3 minutes' where id=$1", [initial.id]);
    await as('service_role');
    assert.deepEqual(await claim(token), []);
    await as('authenticated');
    assert.equal((await status()).state, 'expired');
    const retry = await schedule();
    assert.notEqual(retry.id, initial.id);
    assert.equal(retry.state, 'scheduled');
    await as();
    assert.deepEqual(await alerts(), []);
  });

  await t.test('provider acceptance expires without a browser receipt, stale receipts cannot change it', async () => {
    const token = await dispatch(await schedule());
    await as('service_role');
    const [{ receipt }] = await claim(token);
    assert.equal(await result(receipt, true), true);
    await as();
    await rows(`update admin_device_tests set due_at=now()-interval '5 minutes',
      claimed_at=now()-interval '4 minutes' where receipt=$1`, [receipt]);
    await as('service_role');
    assert.equal(await acknowledge(receipt, true), false);
    await as('authenticated');
    assert.equal((await status()).state, 'expired');
  });

  await t.test('without a live fixture the check fails without creating an unrelated alert', async () => {
    const token = await dispatch(await schedule());
    await rows('update games set cancelled=true');
    await as('service_role');
    assert.deepEqual(await claim(token), []);
    await as('authenticated');
    assert.equal((await status()).state, 'failed');
    await as();
    assert.deepEqual(await alerts(), []);
  });

  await t.test('logging out before dispatch or after queueing prevents delivery and inbox entries', async () => {
    const pending = await schedule();
    await as();
    await rows("update admin_device_tests set due_at=now()-interval '1 second' where id=$1", [pending.id]);
    await logout();
    await tick();
    assert.deepEqual(await rows('select * from net.calls'), []);
    await as('authenticated');
    assert.equal(await status(), null);
    const token = await dispatch(await schedule(2));
    await rows('delete from admin_push_devices where endpoint=$1', [device(2).endpoint]);
    await as('service_role');
    assert.deepEqual(await claim(token), []);
    await as();
    assert.deepEqual(await alerts(), []);
  });
});
