const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const uid = i => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
const migration = file => fs.readFileSync('supabase/migrations/' + file, 'utf8');

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  // The manager's auth ID deliberately matches a player ID. Manager votes must
  // never count toward that player's personal progress.
  await db.exec(`
    create role anon;
    create role authenticated;
    create role unrelated;
    create schema auth;
    create table auth.users(id uuid primary key, email_confirmed_at timestamptz, deleted_at timestamptz, is_anonymous boolean);
    insert into auth.users values ('${uid(3)}',now(),null,false);
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function yfl_norm_phone(text) returns text language sql as $$select $1$$;
    create table players(id uuid primary key, full_name text, phone text unique, status text);
    insert into players
      select ('00000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
        case when n in (4,5) then 'Same name' else 'Player ' || n end, 'phone' || n,
        case n when 43 then 'pending' when 44 then 'blocked' else 'approved' end
      from generate_series(1,44) n;
    create table player_ratings(
      rater_id uuid references players, target_id uuid references players,
      score smallint not null, updated_at timestamptz default now(), primary key(rater_id,target_id));
    alter table player_ratings enable row level security;
    create function player_rate(text,uuid,integer) returns json language sql as $$select null::json$$;
    create function player_my_ratings(text) returns table(target_id uuid,score integer)
      language sql as $$select null::uuid,0$$;
  `);
  await db.exec(migration('20261219220000_half_star_ratings.sql'));
  await db.exec(migration('20261220060000_rating_progress.sql'));
  const progress = async () => (await db.query('select * from public.admin_rating_progress() order by id')).rows;
  const manager = () => db.exec("reset role; set request.jwt.claim.sub = '" + uid(3) + "'; set role authenticated");
  return { db, progress, manager };
}

test('rating progress is private even for authenticated users outside the manager list', async t => {
  const { db, progress, manager } = await fixture(t);
  const denied = () => assert.rejects(progress(), { code: '42501' });
  await db.exec('set role authenticated');
  await denied();
  await db.exec(`
    reset role;
    insert into auth.users values ('${uid(2)}', now(), null, false);
    set request.jwt.claim.sub = '${uid(2)}';
    set role authenticated;
  `);
  await denied();
  await manager();
  assert.equal((await progress()).length, 42);
  // Even a manager claim cannot use a PUBLIC or anonymous execute grant.
  for (const role of ['anon', 'unrelated']) {
    await db.exec('reset role; set role ' + role);
    await denied();
  }
  await db.exec('reset role; delete from league_rating_admins; set role authenticated');
  await denied();
});

test('42 approved players get one row each and only their current peer targets, across the league', async t => {
  const { db, progress, manager } = await fixture(t);
  // Include stale votes to inactive players and an invalid historical self-vote.
  await db.exec(`
    insert into player_ratings(rater_id,target_id,score)
      select '${uid(1)}', id, 3 from players where id <> '${uid(1)}';
    insert into player_ratings(rater_id,target_id,score) values
      ('${uid(2)}','${uid(1)}',2), ('${uid(2)}','${uid(2)}',5), ('${uid(2)}','${uid(42)}',4),
      ('${uid(43)}','${uid(1)}',4), ('${uid(44)}','${uid(1)}',5);
  `);
  await manager();
  await db.query('select admin_rate_player($1,4.5)', [uid(1)]);
  const rows = await progress();
  const approved = Array.from({ length: 42 }, (_, i) => uid(i + 1));
  assert.deepEqual(rows.map(row => row.id), approved);
  assert.deepEqual(rows[0], { id: uid(1), full_name: 'Player 1', rated_ids: approved.slice(1) });
  assert.deepEqual(rows[1].rated_ids, [uid(1), uid(42)]);
  for (const row of rows.slice(2)) assert.deepEqual(row.rated_ids, []);
  assert.equal(rows.filter(row => row.full_name === 'Same name').length, 2);

  await db.query("select player_rate('phone2',$1,3.5)", [uid(1)]);
  assert.deepEqual(await progress(), rows, 'editing a score must not change the directory');
  await db.exec(`
    reset role;
    insert into players values ('${uid(45)}','New player','phone45','approved');
    set role authenticated;
  `);
  const expanded = await progress();
  assert.equal(expanded.length, 43);
  assert.deepEqual(expanded[0].rated_ids, approved.slice(1), 'new player is missing from existing votes');
  assert.deepEqual(expanded.at(-1), { id: uid(45), full_name: 'New player', rated_ids: [] });
  await db.exec(`
    reset role;
    update players set status='blocked' where id='${uid(42)}';
    set role authenticated;
  `);
  const changed = await progress();
  assert.equal(changed.length, 42);
  assert.deepEqual(changed[0].rated_ids, approved.slice(1, -1));
  assert.deepEqual(changed[1].rated_ids, [uid(1)]);
  assert.ok(!changed.some(row => row.id === uid(42)));
  await db.query("select player_rate('phone2',$1,4.5)", [uid(45)]);
  assert.deepEqual((await progress())[1].rated_ids, [uid(1), uid(45)]);
});
