const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const id = n => '10000000-0000-4000-8000-' + String(n).padStart(12,'0');
const sql = file => fs.readFileSync('supabase/migrations/' + file + '.sql', 'utf8');

test('only managers see peer averages, unaffected by manager votes or team weighting', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const rows = async q => (await db.query(q)).rows;
  const role = (name, n = 8) => db.exec(`reset role; set request.jwt.claim.sub='${id(n)}'; set role ${name}`);
  const table = () => rows('select * from public.admin_peer_rating_table()');
  const denied = () => assert.rejects(table(), { code:'42501' });
  await db.exec(`
    create role anon; create role authenticated; create role unrelated;
    create schema auth;
    create table auth.users(id uuid primary key, email_confirmed_at timestamptz, deleted_at timestamptz, is_anonymous boolean);
    insert into auth.users values ('${id(8)}',now(),null,false);
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function yfl_norm_phone(text) returns text language sql as $$select $1$$;
    create table players(id uuid primary key, full_name text, phone text unique, status text);
    insert into players values
      ('${id(1)}','אורי','phone1','approved'), ('${id(2)}','אורי','phone2','approved'),
      ('${id(3)}','גל','phone3','approved'), ('${id(4)}','רון','phone4','approved'),
      ('${id(5)}','Hidden','phone5','blocked'), ('${id(6)}','Pending','phone6','pending');
    create table player_ratings(rater_id uuid, target_id uuid, score smallint, updated_at timestamptz, primary key(rater_id,target_id));
    create function player_rate(text,uuid,integer) returns json language sql as $$select null::json$$;
    create function player_my_ratings(text) returns table(target_id uuid,score integer)
      language sql as $$select null::uuid,0$$;
  `);
  await db.exec(sql('20261219220000_half_star_ratings'));
  const helper = sql('20261220081000_private_profile');
  await db.exec(helper.slice(helper.indexOf('create function public.league_manager()'), helper.indexOf('-- A signed-in account')));
  await db.exec(`
    insert into player_ratings(rater_id,target_id,score) values
      ('${id(1)}','${id(3)}',4.5), ('${id(4)}','${id(3)}',4),
      ('${id(3)}','${id(1)}',3.5), ('${id(4)}','${id(1)}',4),
      ('${id(1)}','${id(1)}',1), ('${id(1)}','${id(6)}',3),
      ('${id(5)}','${id(1)}',1), ('${id(6)}','${id(1)}',1);
    alter default privileges grant execute on functions to anon, authenticated;
  `);
  await db.exec(sql('20261220120000_peer_rating_share'));
  for (const name of ['anon','unrelated']) { await role(name); await denied(); }
  await role('authenticated',9); await denied();
  await role('authenticated');
  const expected = await table();
  assert.deepEqual(expected.map(r => [r.full_name, r.peer_average === null ? null : Number(r.peer_average), r.peer_count]),
    [['גל',4.25,2],['אורי',3.75,2],['אורי',null,0],['רון',null,0]]);
  assert.deepEqual(Object.keys(expected[0]), ['full_name','peer_average','peer_count']);
  await db.query('select admin_rate_player($1,1),admin_rate_player($2,5)',[id(3),id(4)]);
  assert.deepEqual(await table(), expected);
  const weighted = await rows(`select rating from players_public() where id='${id(3)}'`);
  assert.equal(Number(weighted[0].rating), 2.625);
  await db.query("select player_rate('phone1',$1,3.5)", [id(3)]);
  assert.equal(Number((await table()).find(r => r.full_name === 'גל').peer_average), 3.75);
  await db.exec(`reset role; update players set status='blocked' where id='${id(4)}'; set role authenticated`);
  const current = await table();
  assert.equal(current.length, 3);
  assert.equal(current.find(r => r.full_name === 'גל').peer_count, 1);
  await db.exec('reset role; delete from league_rating_admins; set role authenticated');
  await denied();
});
