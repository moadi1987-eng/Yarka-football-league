const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const game = n => id(100 + n);
const phone = n => '050' + String(n).padStart(7, '0');
const browser = n => ({
  endpoint: 'https://fcm.googleapis.com/fcm/send/example' + n,
  keys: { auth: 'A'.repeat(22), p256dh: 'B'.repeat(87) }
});
const migration = file => fs.readFileSync('supabase/migrations/' + file, 'utf8')
  .replace(/^create extension .*pg_net.*;$/mi, '').replace(/^alter publication supabase_realtime .*;$/mi, '');
const benchMigration = '20261222130000_bench_promotions.sql';

async function seed(db) {
  // Build the league before the bench migration, including existing queues and a closed match.
  // Both webhook requests and cron jobs stay inside this in-memory database.
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table auth.users(id uuid primary key,email_confirmed_at timestamptz,deleted_at timestamptz,is_anonymous boolean);
    insert into auth.users values ('${id(99)}',now(),null,false);
    create schema cron;
    create table cron.jobs(name text, schedule text, command text);
    create function cron.schedule(text,text,text) returns bigint language sql as $$
      insert into cron.jobs values($1,$2,$3); select 1::bigint
    $$;
    create schema net;
    create table net.calls(payload jsonb);
    create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int)
    returns bigint language plpgsql as $$
    begin
      if current_setting('test.network',true)='offline' then raise exception 'simulated outage'; end if;
      insert into net.calls values(body); return 1;
    end $$;
    create function yfl_norm_phone(text) returns text language sql as $$select regexp_replace($1,'[^0-9]','','g')$$;
    create table games(id uuid primary key default gen_random_uuid(), game_date date not null, start_time text not null,
      title text, field text, max_players int, status text default 'open', teams jsonb, created_at timestamptz default now());
    create table members(id uuid primary key, full_name text, phone text, status text);
    create table registrations(id uuid primary key default gen_random_uuid(), team_name text not null,
      scheduled_day text, scheduled_time text, scheduled_end_time text, scheduled_field text,
      preferred_day text, preferred_time text, preferred_end_time text, preferred_field text, status text,
      approved_at timestamptz, created_at timestamptz default now(), member_id uuid references members);
    create table players(id uuid primary key, full_name text, phone text unique, status text, birth_year int,
      pos text not null default 'DEF', strong_foot text, approved_at timestamptz, created_at timestamptz default now());
    create table player_ratings(rater_id uuid,target_id uuid,score int,updated_at timestamptz,primary key(rater_id,target_id));
    create function player_rate(text,uuid,integer) returns json language sql as $$select null::json$$;
    create function player_my_ratings(text) returns table(target_id uuid,score integer) language sql as $$select null::uuid,0$$;
    create function player_register(text,text,text,integer,text) returns json language sql as $$select null::json$$;
    create table game_signups(game_id uuid references games on delete cascade,
      player_id uuid references players on delete cascade, primary key(game_id, player_id));
    grant delete, select on game_signups to authenticated;
    insert into players(id,full_name,phone,status)
      select ('00000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,
        'Player '||i, '050'||lpad(i::text,7,'0'), 'approved' from generate_series(1,21) i;
    insert into games(id,game_date,start_time,max_players,status)
      select ('00000000-0000-4000-8000-' || lpad((100+i)::text,12,'0'))::uuid,
        (now() at time zone 'Asia/Jerusalem')::date+i, '12:00',
        case when i=1 then 24 else 3 end, case when i=2 then 'closed' else 'open' end
      from generate_series(-1,12) i where i<>0;
    set time zone 'Pacific/Honolulu';
    alter default privileges grant all on tables to authenticated,anon;
    alter default privileges grant all on functions to authenticated,anon;
  `);
  for (const file of fs.readdirSync('supabase/migrations').sort()) {
    if (file.endsWith('.sql') && file < benchMigration) await db.exec(migration(file));
  }
  await db.exec(`
    update games set end_time='14:00' where series_id is null;
    -- Model a match already in progress, independent of other scheduled bookings in the fixture.
    alter table games disable trigger league_game_booking;
    update games set game_date=(now() at time zone 'Asia/Jerusalem')::date,
      start_time='00:00',end_time='23:59:59.999999' where id='${game(10)}';
    alter table games enable trigger league_game_booking;
    insert into game_signups(game_id,player_id)
      select g.id,p.id from games g cross join players p where g.series_id is null
        and (g.max_players=24 or p.id<='${id(6)}') order by g.id,p.id;
    delete from admin_alerts;
  `);
  await db.exec(migration(benchMigration));
}

test('bench promotions, private notifications and arrival confirmation', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await seed(db);
  const rows = async (query, params) => (await db.query(query, params)).rows;
  const rpc = async (name, ...args) =>
    (await rows('select ' + name + '(' + args.map((_, i) => '$' + (i+1)).join(',') + ') as result', args))[0].result;
  const as = (role = 'postgres', user = 99) =>
    db.exec(`reset role; set request.jwt.claim.sub='${role === 'authenticated' ? id(user) : ''}'; set role ${role}`);
  const enrolled = (g, p, d) => rpc('league_bench_enabled', game(g), phone(p), d.endpoint);
  const subscribe = (g, p, d) => rpc('league_bench_subscribe', game(g), phone(p), d);
  const mine = (g, p) => rpc('league_my_promotion', game(g), phone(p));
  const answer = (g, p, ticket, accept) => rpc('league_answer_promotion', game(g), phone(p), ticket, accept);
  const remove = (g, p) => rows('delete from game_signups where game_id=$1 and player_id=$2', [game(g), id(p)]);
  const list = g => rows('select * from admin_game_promotions($1) order by player_id', [game(g)]);
  const alerts = g => rows("select * from admin_recent_alerts() where kind='promotion' and target_id=$1", [game(g)]);
  const denied = { code: '42501' };
  const mustRefuse = action => assert.rejects(action, { code: '22023' });
  async function deliveries() {
    await as();
    const calls = await rows('delete from net.calls returning payload');
    await as('service_role');
    const results = [];
    for (const { payload } of calls) {
      assert.deepEqual(Object.keys(payload), ['token']);
      const claim = () => rows('select * from admin_push_claim($1)', [payload.token]);
      results.push(...await claim());
      assert.deepEqual(await claim(), [], 'a dispatch token must be single use');
    }
    await as();
    return results.sort((a,b) => a.kind.localeCompare(b.kind));
  }

  const manager = browser(99);
  await as('authenticated');
  assert.equal(await rpc('admin_push_subscribe', manager), true);
  await as();
  assert.deepEqual(await rows('select payload from net.calls'), [], 'no retroactive sends during migration');
  t.beforeEach(async () => {
    await as();
    await db.exec("set test.network='online'; delete from net.calls");
  });

  await t.test('deployment seeds the existing queue silently, with a manager-only directory and no public storage', async () => {
    for (const table of ['league_bench_queue', 'league_promotions', 'league_bench_devices']) {
      assert.equal((await rows('select relrowsecurity from pg_class where relname=$1', [table]))[0].relrowsecurity, true);
      for (const role of ['anon', 'authenticated']) {
        await as(role);
        await assert.rejects(rows('select * from ' + table), denied);
        await assert.rejects(rows('delete from ' + table), denied);
      }
      await as();
    }
    for (const role of ['anon', 'authenticated']) {
      await as(role, 98);
      await assert.rejects(list(1), denied);
      await assert.rejects(rpc('league_dispatch_bench'), denied);
      await assert.rejects(rpc('admin_push_claim', id(77)), denied);
    }
    await as();
    await rpc('league_dispatch_bench');
    await as('authenticated');
    assert.deepEqual(await list(1), []);
    assert.deepEqual(await alerts(1), []);
    assert.deepEqual(await deliveries(), []);
  });

  await t.test('the first of 3 substitutes enters an 18-player squad, exactly their device and the manager get notified', async () => {
    const first = browser(19), second = browser(20);
    await as('anon');
    await mustRefuse(subscribe(1, 18, first));
    await mustRefuse(subscribe(1, 19, { ...first, endpoint: 'https://example.com/device' }));
    await mustRefuse(subscribe(1, 19, { ...first, keys: {} }));
    assert.equal(await subscribe(1, 19, first), true);
    assert.equal(await subscribe(1, 19, first), true);
    assert.equal(await subscribe(1, 20, second), true);
    assert.equal(await enrolled(1, 19, first), true);
    assert.equal(await enrolled(1, 20, first), false);
    assert.equal(await rpc('league_reminders_active', first.endpoint), true);
    await rpc('game_leave', phone(21), game(1));
    assert.equal(await mine(1, 19), null);
    assert.deepEqual(await deliveries(), [], 'leaving the bench does not create a vacancy');

    await as('anon');
    await rpc('game_leave', phone(4), game(1));
    assert.equal(await mine(1, 20), null);
    const offer = await mine(1, 19);
    assert.equal(offer.confirmed, false);
    assert.ok(offer.id);
    await as();
    await rpc('league_dispatch_bench');
    await as('authenticated');
    const [notice] = await alerts(1);
    assert.equal(notice.name, 'Player 19 במקום Player 4');
    assert.equal(notice.status, 'pending');
    assert.deepEqual((await list(1)).map(p => [p.id,p.player_id,p.full_name,p.phone,p.confirmed]),
      [[offer.id,id(19),'Player 19',phone(19),false]]);
    assert.deepEqual(await deliveries(), [
      { kind: 'bench', id: game(1), subscription: first },
      { kind: 'promotion', id: notice.id, subscription: manager }
    ]);
    await as('anon');
    assert.equal(await enrolled(1, 20, second), true);
    await mustRefuse(answer(1, 20, offer.id, true));
    await mustRefuse(answer(2, 19, offer.id, true));
    assert.equal(await answer(1, 19, offer.id, true), true);
    assert.equal(await answer(1, 19, offer.id, true), true);
    await mustRefuse(answer(1, 19, offer.id, false));
    assert.equal((await mine(1, 19)).confirmed, true);
    await as('authenticated');
    assert.equal((await list(1))[0].confirmed, true);
    assert.equal((await alerts(1))[0].status, 'confirmed');
    assert.deepEqual(await deliveries(), []);
  });

  await t.test('an admin removal unlocks the lineup and a refusal offers the place to the next substitute while closed', async () => {
    const teams = [1,2,3].map(n => ({ name: 'team ' + n, players: [{ id: id(n) }] }));
    await rows('update games set teams=$2 where id=$1', [game(2), JSON.stringify(teams)]);
    await as('authenticated');
    await remove(2, 1);
    const [four] = await list(2);
    assert.equal(four.player_id, id(4));
    await as('anon');
    await assert.rejects(rpc('game_leave', phone(4), game(2)), /סגור/);
    await mustRefuse(answer(2, 4, four.id, null));
    assert.equal(await answer(2, 4, four.id, false), true);
    assert.equal(await mine(2, 4), null);
    await mustRefuse(answer(2, 4, four.id, true));
    const five = await mine(2, 5);
    assert.equal(five.confirmed, false);
    assert.equal(await answer(2, 5, five.id, true), true);
    await as('authenticated');
    assert.deepEqual((await list(2)).map(p => p.player_id), [id(5)]);
    await as();
    assert.deepEqual(await rows('select status,teams from games where id=$1', [game(2)]), [{status:'closed',teams:null}]);
    assert.deepEqual(await rpc('league_roster', game(2), 3), [id(2),id(3),id(5)]);
  });

  await t.test('back-to-back vacancies follow queue order, stale replies cannot change a second offer', async () => {
    await as('anon');
    await rpc('league_decline', phone(1), game(3));
    await rpc('game_leave', phone(2), game(3));
    const initial = await mine(3, 4);
    await as('authenticated');
    assert.deepEqual((await list(3)).map(p => p.player_id), [id(4),id(5)]);
    assert.deepEqual((await alerts(3)).map(a => a.name).sort(), ['Player 4 במקום Player 1','Player 5 במקום Player 2']);
    await as('anon');
    await rpc('game_leave', phone(4), game(3));
    await rpc('game_join', phone(4), game(3));
    assert.equal(await mine(3, 4), null);
    await rpc('game_leave', phone(3), game(3));
    const current = await mine(3, 4);
    assert.notEqual(current.id, initial.id);
    await mustRefuse(answer(3, 4, initial.id, false));
    assert.deepEqual(await mine(3, 4), current);
    await as('authenticated');
    assert.deepEqual((await list(3)).map(p => p.player_id), [id(4),id(5),id(6)]);
    await remove(3, 4);
    assert.deepEqual((await list(3)).map(p => p.player_id), [id(5),id(6)], 'no new promotion with an empty bench');
  });

  await t.test('both opt-out and device expiry work, old pushes disappear after a read or refusal', async () => {
    const first = browser(4), other = browser(5);
    await as('anon');
    await subscribe(4, 4, first);
    await subscribe(4, 4, other);
    assert.equal(await rpc('league_bench_cancel', game(4), phone(4), other.endpoint), true);
    assert.equal(await rpc('league_reminders_active', other.endpoint), false);
    await subscribe(4, 4, other);
    await as('service_role');
    await rpc('admin_push_expire', other.endpoint);
    await as('anon');
    assert.equal(await enrolled(4, 4, other), false);
    assert.equal(await enrolled(4, 4, first), true);
    await rpc('game_leave', phone(3), game(4));
    await as('authenticated');
    const [notice] = await alerts(4);
    await rpc('admin_alerts_read', [notice.id]);
    assert.deepEqual(await deliveries(), [{ kind: 'bench', id: game(4), subscription: first }]);

    await as('anon');
    await subscribe(5, 4, first);
    await rpc('game_leave', phone(1), game(5));
    await answer(5, 4, (await mine(5, 4)).id, false);
    await as('authenticated');
    const [next] = await alerts(5);
    assert.match(next.name, /Player 5/);
    assert.deepEqual(await deliveries(), [{ kind: 'promotion', id: next.id, subscription: manager }]);
  });

  await t.test('a temporary push outage does not block cancellation and the scheduler retries once', async () => {
    const device = browser(6);
    await subscribe(6, 4, device);
    await db.exec("set test.network='offline'");
    await remove(6, 1);
    assert.equal((await mine(6, 4)).confirmed, false);
    assert.deepEqual(await deliveries(), []);
    await db.exec("set test.network='online'");
    await rpc('league_dispatch_bench');
    await rpc('league_dispatch_bench');
    assert.deepEqual((await deliveries()).map(d => d.kind), ['bench','promotion']);
    await rpc('league_dispatch_bench');
    assert.deepEqual(await deliveries(), []);
  });

  await t.test('past, cancelled and paused games skip promotion; in-flight tickets cannot outlive a cancellation', async () => {
    await rows('update games set cancelled=true where id=$1', [game(7)]);
    await rows('update games set series_paused=true where id=$1', [game(8)]);
    for (const g of [-1, 7, 8]) {
      await remove(g, 1);
      assert.equal(await mine(g, 4), null);
    }
    assert.deepEqual(await deliveries(), []);
    await subscribe(9, 4, browser(9));
    await remove(9, 1);
    const before = await mine(9, 4);
    await rows('update games set cancelled=true where id=$1', [game(9)]);
    await mustRefuse(answer(9, 4, before.id, true));
    assert.deepEqual(await deliveries(), []);
  });

  await t.test('pausing a series preserves opt-in and suppresses pushes until the game returns', async () => {
    await subscribe(11, 4, browser(11));
    await rows('update games set series_paused=true where id=$1', [game(11)]);
    await remove(11, 1);
    await rpc('league_dispatch_bench');
    assert.deepEqual(await deliveries(), []);
    assert.equal(await mine(11, 4), null);
    await rows('update games set series_paused=false where id=$1', [game(11)]);
    assert.equal((await mine(11, 4)).confirmed, false);
    assert.deepEqual((await deliveries()).map(d=>d.kind), ['bench','promotion']);
  });

  await t.test('bulk removal does not claim to know which of two players each substitute replaced', async () => {
    await rows('delete from game_signups where game_id=$1 and player_id in ($2,$3)', [game(12), id(1), id(2)]);
    await as('authenticated');
    assert.deepEqual((await alerts(12)).map(a=>a.name).sort(), ['Player 4','Player 5']);
  });

  await t.test('after kickoff a late refusal cannot delete recorded attendance or match stats', async () => {
    await as('authenticated');
    await remove(10, 2);
    const [offer] = await list(10);
    assert.equal(offer.player_id, id(4));
    await rpc('admin_set_attendance', game(10), id(4), 'present');
    const stats = { goals: 2, assists: 1, saves: 0, wins: 1 };
    await as('anon');
    await rpc('league_save_report', id(4), phone(4), false, game(10), stats, 0);
    await mustRefuse(answer(10, 4, offer.id, false));
    await as();
    const history = await rpc('league_player_history', id(4));
    const played = history.find(g => g.game_id === game(10));
    assert.equal(played.state, 'present');
    assert.equal(played.report.goals, stats.goals);
  });

  await t.test('new signups create only ordinary alerts until a vacancy, a quick confirmation cancels queued pushes', async () => {
    const [{ id: fixture }] = await rows('select id from games where series_id is not null order by game_date desc limit 1');
    await rows('update games set max_players=3,opens_at=null where id=$1', [fixture]);
    await as('anon');
    for (let i = 1; i <= 4; i++) await rpc('game_join', phone(i), fixture);
    assert.equal(await rpc('league_my_promotion', fixture, phone(3)), null);
    assert.equal(await rpc('league_my_promotion', fixture, phone(4)), null);
    assert.deepEqual((await deliveries()).map(d => d.kind), Array(4).fill('signup'));
    await as('anon');
    await rpc('league_bench_subscribe', fixture, phone(4), browser(4));
    await rpc('game_leave', phone(1), fixture);
    const offer = await rpc('league_my_promotion', fixture, phone(4));
    assert.equal(await rpc('league_answer_promotion', fixture, phone(4), offer.id, true), true);
    assert.deepEqual(await deliveries(), []);
  });

  await t.test('four teams are opt-in per match and share the existing signup and notification queues', async t => {
    const first = game(13), second = game(14);
    const next = async () => (await rows('select id,max_players,signup_count from league_next_match()'))[0];
    const limit = n => rows('update games set max_players=$2 where id=$1', [first, n]);
    const attendance = () => rows('select * from admin_game_attendance($1)', [first]);
    const lineup = sizes => {
      let i = 0;
      return sizes.map(size => ({ name: 'Team ' + i, players: Array.from({length:size}, () => ({ id: id(++i) })) }));
    };
    const save = (teams, fixture = first) =>
      rows('update games set teams=$2 where id=$1', [fixture, teams && JSON.stringify(teams)]);
    const saved = async () => (await rows('select teams from games where id=$1', [first]))[0].teams;
    const devices = [browser(19),browser(25)];

    await db.exec(`
      grant select, update(max_players,teams) on games to authenticated;
      update games set series_paused=true where series_id is not null;
      insert into games(id,game_date,start_time,end_time,max_players) values
        ('${first}',(now() at time zone 'Asia/Jerusalem')::date+1,'11:00','12:00',18),
        ('${second}',(now() at time zone 'Asia/Jerusalem')::date+2,'11:00','12:00',18);
      insert into players(id,full_name,phone,status)
        select ('00000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,
        'Player '||i,'050'||lpad(i::text,7,'0'),case when i=27 then 'blocked' else 'approved' end
        from generate_series(22,27) i;
      insert into game_signups(game_id,player_id)
        select '${first}',id from players where id<='${id(22)}' or id='${id(27)}'
        order by (id='${id(27)}') desc,id;
      insert into game_signups(game_id,player_id)
        select '${second}',id from players where id<='${id(18)}' order by id;
      delete from net.calls;
    `);
    await subscribe(13, 19, devices[0]);
    await save(lineup([6,6,6]));
    const signups = () => rows('select * from game_signups order by queue_no');
    const before = await signups();
    for (const name of ['20261222150000_private_promotion_test.sql','20261222160000_push_device_test.sql',
      '20261222170000_four_teams.sql']) await db.exec(migration(name));
    assert.deepEqual(await signups(), before);
    assert.deepEqual(await saved(), lineup([6,6,6]));
    assert.deepEqual(await deliveries(), []);

    await t.test('a locked lineup blocks changes and 24 is the only value that raises the cap', async () => {
      await as('authenticated');
      assert.deepEqual(await next(), { id:first, max_players:18, signup_count:22 });
      await mustRefuse(limit(24));
      await save(null);
      await limit(21);
      assert.deepEqual(await next(), { id:first, max_players:18, signup_count:22 });
      assert.equal((await attendance()).filter(p => !p.bench).length, 18);
      assert.deepEqual(await list(13), []);
      await assert.rejects(save(lineup([5,5,4,4])), /סגל/);
      await save(lineup([6,6,6]));
      await save(null);
      assert.equal((await rows('select * from admin_game_attendance($1) where not bench', [game(2)])).length, 3);
    });

    await t.test('raising the cap promotes the first four waiting players and accepts 6/6/5/5', async () => {
      await as('authenticated');
      await limit(24);
      await limit(24);
      assert.deepEqual((await list(13)).map(p => p.player_id), [19,20,21,22].map(id));
      assert.equal((await alerts(13)).length, 4);
      const delivered = await deliveries();
      assert.deepEqual(delivered.map(d => d.kind), ['bench', ...Array(4).fill('promotion')]);
      assert.deepEqual(delivered[0].subscription, devices[0]);
      await as('anon');
      assert.deepEqual(await next(), { id:first, max_players:24, signup_count:22 });
      assert.equal(await answer(13, 19, (await mine(13, 19)).id, true), true);
      await as('authenticated');
      await assert.rejects(save(lineup([6,6,6,4])), /סגל/);
      await assert.rejects(save(lineup([5,5,5,5])), /סגל/);
      const duplicate = lineup([6,6,5,5]);
      duplicate[3].players[0] = duplicate[0].players[0];
      await assert.rejects(save(duplicate), /סגל/);
      await save(lineup([6,6,5,5]));
      await mustRefuse(limit(18));
      await rows('update games set max_players=24 where id=$1', [second]);
      await assert.rejects(save(lineup([6,6,6]), second), /סגל/);
      await save(lineup([5,5,4,4]), second);
    });

    await t.test('signups, attendance and public counts all distinguish player 24 from 25', async () => {
      await as('anon');
      for (const n of [23,24]) {
        assert.deepEqual(await rpc('game_join', phone(n), first), {ok:true,position:n,bench:0});
      }
      await as('authenticated');
      assert.equal(await saved(), null);
      await save(lineup([6,6,6,6]));
      await as('anon');
      for (const n of [25,26]) {
        assert.deepEqual(await rpc('game_join', phone(n), first), {ok:true,position:n,bench:n-24});
      }
      assert.deepEqual(await next(), { id:first, max_players:24, signup_count:26 });
      assert.equal(await subscribe(13, 25, devices[1]), true);
      await as('authenticated');
      assert.deepEqual(await saved(), lineup([6,6,6,6]));
      assert.deepEqual((await attendance()).filter(p => p.bench).map(p => p.id), [id(25),id(26)]);
      await as();
      const history = await rpc('league_player_history', id(25));
      assert.equal(history.find(g => g.game_id === first).place, 1);
    });

    await t.test('declining offers advances the queue and downsizing retires offers for demoted players', async () => {
      await as('anon');
      await rpc('league_decline', phone(4), first);
      const offer = await mine(13,25);
      assert.equal(offer.confirmed, false);
      assert.deepEqual((await deliveries()).map(d => d.kind), ['bench','promotion']);
      await as('anon');
      assert.equal(await answer(13,25,offer.id,false), true);
      const nextOffer = await mine(13,26);
      assert.equal(nextOffer.confirmed, false);
      await as('authenticated');
      assert.equal(await saved(), null);
      await limit(18);
      assert.deepEqual((await attendance()).filter(p => p.bench).map(p => p.id), [20,21,22,23,24,26].map(id));
      assert.deepEqual((await list(13)).map(p => p.player_id), [id(19)]);
      assert.equal((await alerts(13)).length, 1);
      await as('anon');
      assert.deepEqual(await next(), { id:first, max_players:18, signup_count:24 });
      assert.equal(await mine(13,26), null);
      await mustRefuse(answer(13,26,nextOffer.id,true));
      assert.deepEqual(await deliveries(), []);
    });

    await t.test('a new 24-slot match allows smaller fours and post-kickoff attendance through slot 24', async () => {
      const started = game(15);
      await rows(`insert into games(id,game_date,start_time,max_players)
        values ($1,(now() at time zone 'Asia/Jerusalem')::date,'00:00',24)`, [started]);
      const add = (from,to) => rows(`insert into game_signups(game_id,player_id)
        select $1,id from players where id between $2 and $3 order by id`, [started,id(from),id(to)]);
      await add(1,13);
      await assert.rejects(save(lineup([5,4,4]), started), /סגל/);
      await assert.rejects(save([...lineup([5,4,4]), {}], started), /סגל/);
      await save(lineup([4,3,3,3]), started);
      await add(14,25);
      await as('authenticated');
      assert.deepEqual(await rpc('admin_set_attendance', started, id(24), 'absent'), { ok:true });
      await mustRefuse(rpc('admin_set_attendance', started, id(25), 'absent'));
      const bench = await rows('select id from admin_game_attendance($1) where bench', [started]);
      assert.deepEqual(bench, [{ id:id(25) }]);
      await as('anon');
      await assert.rejects(rpc('league_roster', started, 24), denied);
      await assert.rejects(rpc('league_attendance_roster', started), denied);
    });
  });

  await t.test('manager activity for every roster and bench change', async t => {
    // Install over real queues, with an ineligible player at the front of each.
    // Existing signups must not cause a burst of alerts on deployment.
    await db.exec(`
      grant insert on game_signups to authenticated;
      insert into games(id,game_date,start_time,end_time,max_players)
        select ('00000000-0000-4000-8000-' || lpad((100+i)::text,12,'0'))::uuid,
          (now() at time zone 'Asia/Jerusalem')::date+i,'11:00','12:00',
          case when i=17 then 24 else 18 end
        from generate_series(16,28) i;
      insert into game_signups(game_id,player_id)
        select g.id,p.id from games g cross join players p
        where g.id between '${game(16)}' and '${game(28)}'
          and (p.status='blocked' or p.id<=case
            when g.id in ('${game(16)}','${game(21)}') then '${id(17)}'::uuid
            when g.id='${game(17)}' then '${id(23)}'::uuid else '${id(20)}'::uuid end)
        order by g.id,(p.status='blocked') desc,p.id;
      delete from admin_alerts;
      delete from net.calls;
    `);
    await db.exec(migration('20261222190000_signup_activity.sql'));
    await as('authenticated');
    assert.deepEqual(await rows('select * from admin_recent_alerts()'), []);
    assert.deepEqual(await deliveries(), []);

    const join = (g,p) => rpc('game_join',phone(p),game(g));
    const leave = (g,p) => rpc('game_leave',phone(p),game(g));
    const decline = (g,p) => rpc('league_decline',phone(p),game(g));
    const add = (g,p) => rows('insert into game_signups(game_id,player_id) values ($1,$2)', [game(g),id(p)]);
    const seen = new Set();
    async function expectActivity(g, expected, device) {
      await as('authenticated');
      const notices = (await rows('select * from admin_recent_alerts() where target_id=$1', [game(g)]))
        .filter(a => !seen.has(a.id));
      assert.deepEqual(notices.map(a => [a.kind,a.name]).sort(), expected.sort());
      const pushes = notices.map(({kind,id}) => ({kind,id,subscription:manager}));
      if (device) pushes.push({kind:'bench',id:game(g),subscription:device});
      const byId = (a,b) => a.id.localeCompare(b.id);
      assert.deepEqual((await deliveries()).sort(byId), pushes.sort(byId));
      for (const {id} of notices) seen.add(id);
      return notices;
    }

    for (const [g, cap] of [[16,18], [17,24]]) {
      await t.test(`at capacity ${cap}, distinguish the final spot, bench, repeat requests and rejoining`, async () => {
        await as('anon');
        await decline(g,cap+1);
        await leave(g,cap+1);
        await expectActivity(g, []);
        await as('anon');
        for (let i=0; i<2; i++) {
          await join(g,cap);
          await join(g,cap+1);
        }
        await expectActivity(g, [['signup',`Player ${cap}`], ['bench_signup',`Player ${cap+1}`]]);
        await as('anon');
        await decline(g,cap+1);
        await decline(g,cap+1);
        await leave(g,cap);
        await leave(g,cap);
        await expectActivity(g, [['bench_withdrawal',`Player ${cap+1}`], ['withdrawal',`Player ${cap}`]]);
        await as('anon');
        await join(g,cap+1);
        await join(g,cap);
        await expectActivity(g, [['signup',`Player ${cap+1}`], ['bench_signup',`Player ${cap}`]]);
      });
    }

    await t.test('one combined cancellation and promotion for the manager, plus the substitute’s own push', async () => {
      const device = browser(19);
      await as('anon');
      await subscribe(18,19,device);
      await decline(18,1);
      const [notice] = await expectActivity(18, [['replacement','Player 1 ביטל · Player 19 נכנס מהספסל']], device);
      assert.equal(notice.status,'pending');
      await rpc('league_dispatch_bench',game(18));
      await expectActivity(18, []);
      await as('anon');
      await assert.rejects(rows('select * from admin_recent_alerts($1)',[notice.id]), denied);
      await assert.rejects(rpc('league_dispatch_activity'),denied);
      await as('authenticated',98);
      assert.deepEqual(await rows('select * from admin_recent_alerts($1)',[notice.id]), []);
      assert.deepEqual(await rows('select * from admin_alerts where id=$1',[notice.id]), []);
      await assert.rejects(rpc('admin_push_claim',id(77)),denied);
      await assert.rejects(rpc('league_dispatch_activity'),denied);
    });

    await t.test('immediate confirmation keeps the manager’s cancellation but suppresses the player reminder', async () => {
      await as('anon');
      await subscribe(19,19,browser(19));
      await leave(19,2);
      const offer = await mine(19,19);
      await answer(19,19,offer.id,true);
      const [notice] = await expectActivity(19, [['replacement','Player 2 ביטל · Player 19 נכנס מהספסל']]);
      assert.equal(notice.status,'confirmed');
    });

    await t.test('a rapid refusal preserves the original cancellation and alerts the next substitute only', async () => {
      await as('anon');
      await subscribe(20,19,browser(19));
      await subscribe(20,20,browser(20));
      await leave(20,3);
      const offer = await mine(20,19);
      await answer(20,19,offer.id,false);
      await expectActivity(20, [
        ['withdrawal','Player 3'], ['replacement','Player 19 ביטל · Player 20 נכנס מהספסל']
      ], browser(20));
    });

    await t.test('manual additions and removals reach the acting manager too', async () => {
      await as('authenticated');
      await add(21,18);
      await add(21,19);
      await expectActivity(21, [['signup','Player 18'],['bench_signup','Player 19']]);
      await as('authenticated');
      await remove(21,19);
      await remove(21,18);
      await expectActivity(21, [['bench_withdrawal','Player 19'],['withdrawal','Player 18']]);
    });

    await t.test('expanding to four teams promotes players without reporting a cancellation', async () => {
      await as('authenticated');
      await rows('update games set max_players=24 where id=$1', [game(22)]);
      await expectActivity(22, [['promotion','Player 19'],['promotion','Player 20']]);
    });

    await t.test('a bench cancellation survives an immediate rejoin before push delivery', async () => {
      await as('anon');
      await leave(25,20);
      await join(25,20);
      await expectActivity(25, [['bench_withdrawal','Player 20'],['bench_signup','Player 20']]);
    });

    await t.test('offline changes survive a retry and each activity is dispatched only once', async () => {
      await db.exec("set test.network='offline'");
      await as('anon');
      await join(26,21);
      await leave(26,21);
      await join(26,21);
      await leave(26,1);
      assert.deepEqual(await deliveries(), []);
      await db.exec("set test.network='online'");
      await rpc('league_dispatch_activity');
      await rpc('league_dispatch_activity');
      const [queued] = await rows('select count(*)::int as total, count(distinct payload)::int as unique from net.calls');
      assert.deepEqual(queued, { total:4, unique:4 });
      await expectActivity(26, [
        ['bench_signup','Player 21'], ['bench_withdrawal','Player 21'], ['bench_signup','Player 21'],
        ['replacement','Player 1 ביטל · Player 19 נכנס מהספסל']
      ]);
      await rpc('league_dispatch_activity');
      await expectActivity(26, []);
    });

    await t.test('past, cancelled and paused matches cannot generate new activity', async () => {
      await rows('update games set cancelled=true where id=$1',[game(23)]);
      await rows('update games set series_paused=true where id=$1',[game(24)]);
      for (const g of [-1,23,24]) {
        await as('authenticated');
        await add(g,21);
        await remove(g,1);
        await expectActivity(g, []);
      }
    });

    await t.test('cancelling or pausing a match suppresses activity already in flight', async () => {
      for (const [g, flag] of [[27,'cancelled'], [28,'series_paused']]) {
        await as('anon');
        await subscribe(g,19,browser(19));
        await join(g,21);
        await leave(g,20);
        await leave(g,1);
        await as();
        assert.equal((await rows('select * from net.calls')).length, 4);
        await rows('update games set ' + flag + '=true where id=$1', [game(g)]);
        assert.deepEqual(await deliveries(), []);
        await rpc('league_dispatch_activity');
        assert.deepEqual(await deliveries(), []);
      }
    });
  });
});
