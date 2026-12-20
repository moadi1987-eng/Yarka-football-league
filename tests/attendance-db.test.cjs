const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const uid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const migration = file => fs.readFileSync('supabase/migrations/' + file, 'utf8');

test('league attendance and history', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  const manager = uid(100), past = uid(101), empty = uid(102);
  // Use the existing signup/decline functions and their lineup invalidation triggers.
  await db.exec(`
    create role anon; create role authenticated; create role unrelated;
    create schema auth;
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create schema cron;
    create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
    create function yfl_norm_phone(text) returns text language sql as $$select $1$$;
    create table games(id uuid primary key default gen_random_uuid(), game_date date not null,
      start_time text not null, title text, field text, max_players int, status text default 'open', teams jsonb);
    create table registrations(id uuid primary key default gen_random_uuid(), team_name text not null,
      scheduled_day text, scheduled_time text, scheduled_end_time text, scheduled_field text,
      preferred_day text, preferred_time text, preferred_end_time text, preferred_field text, status text,
      approved_at timestamptz, created_at timestamptz default now());
    create table players(id uuid primary key, full_name text, phone text unique, status text,
      pos text not null default 'DEF', strong_foot text, approved_at timestamptz);
    create table members(phone text, status text);
    create table player_ratings(rater_id uuid, target_id uuid, score int);
    create table game_signups(game_id uuid references games on delete cascade,
      player_id uuid references players on delete cascade, primary key(game_id, player_id));
    create table league_rating_admins(user_id uuid primary key);
    insert into league_rating_admins values ('${manager}');
    insert into games(id,game_date,start_time,field,max_players,status) values
      ('${past}', '2020-01-01', '20:00', 'Court 1', 3, 'closed'),
      ('${empty}', '2020-01-02', '19:00', null, 18, 'closed');
    insert into players(id,full_name,phone,status)
      select ('00000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,
        'Player '||i, 'phone'||i, case when i=6 then 'blocked' else 'approved' end
      from generate_series(1,21) i;
    set time zone 'Pacific/Honolulu';
  `);
  await db.exec(migration('20261219211000_league.sql'));
  await db.exec(`
    insert into game_signups(game_id,player_id) select '${past}',id from players
      where phone in ('phone1','phone2','phone3','phone4','phone6') order by (phone='phone6') desc,id;
    update games set teams = '[{"name":"Red","players":[{"id":"${uid(1)}"}]},
      {"name":"Blue","players":[{"id":"${uid(2)}"}]},{"name":"Green","players":[{"id":"${uid(3)}"}]}]'
      where id='${past}';
    update games set max_players=3,opens_at=null;
    alter default privileges grant all on tables to authenticated,anon;
    alter default privileges grant all on functions to authenticated,anon;
  `);
  const [{ id: future }] = await rows('select id from games order by game_date desc limit 1');
  await db.exec(migration('20261220080000_attendance.sql'));

  const asRole = (role = 'authenticated', user = manager) =>
    db.exec(`reset role; set request.jwt.claim.sub='${user}'; set role ${role}`);
  const roster = id => rows('select * from admin_game_attendance($1)', [id]);
  const mark = async (game, player, status) =>
    (await rows('select admin_set_attendance($1,$2,$3) as result', [game, uid(player), status]))[0].result;
  const history = async player =>
    (await rows('select league_player_history($1) as games', [uid(player)]))[0].games;
  const respond = (fn, player) => rows(`select ${fn}($1,$2)`, ['phone' + player, future]);

  await t.test('only an authenticated allowlisted manager can read or write attendance', async () => {
    const denied = { code: '42501' };
    for (const [role, user] of [['anon',manager], ['unrelated',manager], ['authenticated',''], ['authenticated',uid(1)]]) {
      await asRole(role, user);
      await assert.rejects(roster(past), denied);
      await assert.rejects(mark(past, 1, 'present'), denied);
      await assert.rejects(history(1), denied);
    }
    await asRole();
    await assert.rejects(history(1), denied);
    for (const table of ['league_attendance', 'league_withdrawals']) {
      await assert.rejects(rows('select * from ' + table), denied);
      await assert.rejects(rows('delete from ' + table), denied);
    }
    await db.exec('reset role');
    assert.deepEqual(await rows(`select relrowsecurity from pg_class
      where relname in ('league_attendance','league_withdrawals')`),
    [{ relrowsecurity: true }, { relrowsecurity: true }]);
  });

  await t.test('closed past games keep explicit marks distinct from unmarked signups and bench', async () => {
    await asRole();
    assert.deepEqual(await roster(empty), []);
    assert.deepEqual(await roster(past), [1,2,3,4].map(i => ({
      id: uid(i), full_name: 'Player ' + i, bench: i === 4, attendance: null
    })));
    await assert.rejects(mark(past, 4, 'absent'), { code: '22023' });
    await assert.rejects(mark(past, 5, 'present'), { code: '22023' });
    await assert.rejects(mark(past, 6, 'present'), { code: '22023' });
    await assert.rejects(mark(past, 3, 'unknown'), { code: '22023' });
    assert.deepEqual(await mark(past, 1, 'present'), { ok: true });
    await mark(past, 2, 'present');
    await mark(past, 2, 'absent');
    await mark(past, 4, 'present');
    assert.deepEqual((await roster(past)).map(p => p.attendance), ['present','absent',null,'present']);
    await db.exec('reset role');
    assert.deepEqual(await history(1), [{
      game_id: past, game_date: '2020-01-01', start_time: '20:00', end_time: null,
      field: 'Court 1', team: 'Red', place: 0, state: 'present', started: true
    }]);
    assert.equal((await history(2))[0].state, 'absent');
    assert.equal((await history(3))[0].state, 'registered');
    assert.equal((await history(4))[0].state, 'present');
    assert.deepEqual(await history(5), []);
    await asRole();
    assert.deepEqual(await mark(past, 4, null), { ok: true });
    await db.exec('reset role');
    assert.equal((await history(4))[0].state, 'waiting');
  });

  await t.test('kickoff uses Israel time, caps the roster at 18 and excludes late corrections', async () => {
    const started = uid(103), upcoming = uid(104);
    await db.exec(`
      insert into games(id,game_date,start_time,max_players)
        select id, kickoff::date, to_char(kickoff,'HH24:MI'), 24 from (values
          ('${started}'::uuid, (now() at time zone 'Asia/Jerusalem') - interval '20 minutes'),
          ('${upcoming}'::uuid, (now() at time zone 'Asia/Jerusalem') + interval '20 minutes')
        ) slots(id,kickoff);
      insert into game_signups(game_id,player_id)
        select '${started}',id from players where status='approved' order by id;
      insert into game_signups(game_id,player_id) values ('${upcoming}', '${uid(20)}');
    `);
    await asRole();
    assert.equal((await roster(started)).filter(p => !p.bench).length, 18);
    await assert.rejects(mark(upcoming, 20, 'present'), { code: '22023' });
    await assert.rejects(mark(started, 20, 'absent'), { code: '22023' });
    await mark(started, 20, 'present');
    await db.exec('reset role');
    assert.deepEqual((await history(20)).map(g => [g.started,g.state,g.place]),
      [[false,'registered',0],[true,'present',1]]);
    await rows('delete from game_signups where game_id=$1 and player_id=$2', [started, uid(20)]);
    assert.deepEqual((await history(20)).map(g => g.game_id), [upcoming]);
    await rows('insert into game_signups(game_id,player_id) values ($1,$2)', [started, uid(20)]);
    assert.equal((await history(20))[1].state, 'waiting', 're-adding must not restore stale attendance');
    await rows('delete from games where id in ($1,$2)', [started, upcoming]);
  });

  await t.test('withdrawal, decline, promotion and rejoin each produce a single current result', async () => {
    await asRole('anon', '');
    for (const i of [1,2,3,4,5]) await respond('game_join', i);
    await respond('league_decline', 7);
    await asRole();
    await assert.rejects(mark(future, 1, 'present'), { code: '22023' });
    await db.exec('reset role');
    assert.deepEqual((await history(1)).map(g => [g.game_id, g.started, g.state]),
      [[future,false,'registered'],[past,true,'present']]);
    assert.equal((await history(7))[0].state, 'declined');
    assert.equal((await history(5))[0].place, 2);
    await respond('game_leave', 5);
    assert.deepEqual((await history(5)).map(g => [g.state,g.place]), [['cancelled',2]]);
    await respond('league_decline', 1);
    assert.deepEqual((await history(1)).map(g => g.state), ['cancelled','present']);
    assert.equal((await history(4))[0].state, 'registered');
    await respond('game_join', 1);
    assert.deepEqual((await history(1)).map(g => [g.state,g.place]), [['waiting',1],['present',0]]);
    await rows('delete from game_signups where game_id=$1 and player_id=$2', [future, uid(2)]);
    assert.equal((await history(2))[0].state, 'cancelled');
    assert.equal((await history(1))[0].state, 'registered');
    await respond('game_join', 7);
    assert.deepEqual((await history(7)).map(g => g.state), ['waiting']);
    await rows('delete from players where id=$1', [uid(7)]);
    assert.deepEqual(await history(7), []);
  });

  await t.test('paused and cancelled dates disappear from all histories and cannot be marked', async () => {
    for (const field of ['series_paused', 'cancelled']) {
      await rows(`update games set ${field}=true where id=$1`, [future]);
      assert.deepEqual((await history(1)).map(g => g.game_id), [past]);
      assert.deepEqual(await history(5), []);
      await asRole();
      assert.deepEqual(await roster(future), []);
      await assert.rejects(mark(future, 1, 'present'), { code: '22023' });
      await db.exec('reset role');
      await rows(`update games set ${field}=false where id=$1`, [future]);
    }
    await rows('delete from games where id=$1', [future]);
    assert.deepEqual((await history(1)).map(g => g.game_id), [past]);
    assert.deepEqual(await history(5), []);
  });
});
