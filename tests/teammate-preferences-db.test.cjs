const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const sql = name => fs.readFileSync('supabase/migrations/' + name + '.sql', 'utf8');
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const phone = n => '050' + String(n).padStart(7,'0');
const lineup = (...teams) => teams.map(team => team.map(id));
const denied = {code:'42501'}, invalid = {code:'22023'}, stale = {code:'40001'};

test('private teammate preferences are only used to choose among candidate draws', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const rows = async (stmt, params=[]) => (await db.query(stmt, params)).rows;
  const role = n => db.exec(`reset role; set request.jwt.claim.sub='${n?id(n):''}'; set role ${n?'authenticated':'anon'}`);
  const rpc = async (fn,...args) =>
    (await rows('select '+fn+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as result',args))[0].result;
  const read = (n,access=phone(n)) => rpc('league_teammate_preferences',id(n),access);
  const save = (n,selected,previous=[],access=phone(n)) =>
    rpc('league_save_teammate_preferences',id(n),access,selected,previous);
  const choose = (partitions,n=1) =>
    rpc('admin_select_balanced_lineup',id(100+n),partitions===null ? null : JSON.stringify(partitions));
  const first = lineup([1,5],[2,6],[3,4]);
  const second = lineup([1,2],[3,5],[4,6]);
  const third = lineup([1,2],[3,4],[5,6]);

  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function yfl_norm_phone(text) returns text language sql as $$select regexp_replace($1,'[^0-9]','','g')$$;
    create table league_rating_admins(user_id uuid primary key);
    insert into league_rating_admins values ('${id(99)}');
    create table players(id uuid primary key,full_name text,phone text unique,status text);
    insert into players select ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
      'Player '||n,'050'||lpad(n::text,7,'0'),case n when 26 then 'blocked' when 27 then 'pending' else 'approved' end
      from generate_series(1,27) n;
    create table games(id uuid primary key, game_date date default current_date+1,
      start_time text default '20:00',max_players int,status text default 'open',
      cancelled boolean default false,series_paused boolean default false,teams jsonb);
    insert into games(id,max_players) values ('${id(101)}',18),('${id(102)}',24),('${id(103)}',18);
    create table game_signups(game_id uuid references games,player_id uuid references players on delete cascade,
      queue_no bigint generated always as identity,primary key(game_id,player_id));
    insert into game_signups(game_id,player_id) select g.id,p.id from games g cross join players p
      where p.id <= case g.id when '${id(101)}' then '${id(6)}'::uuid when '${id(102)}' then '${id(22)}'::uuid
        else '${id(19)}'::uuid end order by p.id;
    alter default privileges grant all on tables to anon,authenticated;
    alter default privileges grant all on functions to anon,authenticated;
  `);
  // Keep real profile authentication, capacities and queue order in the fixture.
  const profile = sql('20261220081000_private_profile'), phoneOnly = sql('20261220090000_phone_only_players');
  const four = sql('20261222170000_four_teams');
  await db.exec(profile.slice(profile.indexOf('create function public.league_manager()'),profile.indexOf('create policy profile_manager_only')));
  await db.exec(phoneOnly.slice(phoneOnly.indexOf('create or replace function public.league_check_player'),phoneOnly.indexOf('-- Reuse the original')));
  await db.exec(four.slice(four.indexOf('create function public.league_match_capacity'),four.indexOf('-- Recheck the lock')));
  await db.exec(sql('20261223120000_teammate_preferences'));

  await t.test('the owner reads only approved teammates and no incoming preferences',async () => {
    assert.ok((await rows("select relrowsecurity from pg_class where relname='league_teammate_choices'"))[0].relrowsecurity);
    for (const n of [0,8,99]) {
      await role(n);
      await assert.rejects(rows('select * from league_teammate_choices'),denied);
      await assert.rejects(rows('delete from league_teammate_choices'),denied);
      await assert.rejects(read(1,phone(2)),denied);
      await assert.rejects(save(1,[id(3)],[],null),denied);
      if (n!==99) await assert.rejects(choose([first]),denied);
    }
    await role(0);
    await assert.rejects(read(26),denied);
    await assert.rejects(save(27,[id(1)]),denied);
    const initial = await read(1,'050-000-0001');
    assert.deepEqual(Object.keys(initial).sort(),['choices','selected']);
    assert.deepEqual(initial.selected,[]);
    assert.deepEqual(initial.choices.sort((a,b)=>a.id.localeCompare(b.id)),
      Array.from({length:24},(_,i)=>({id:id(i+2),full_name:'Player '+(i+2)})));
    const saved = await save(1,[id(2),id(3),id(4)]);
    assert.deepEqual(saved.selected,[id(2),id(3),id(4)]);
    assert.deepEqual(await read(1),saved);
    assert.deepEqual((await read(2)).selected,[]);
  });

  await t.test('invalid and stale writes preserve the previous list; removing one or all is allowed',async () => {
    await role(0);
    const before = (await read(1)).selected;
    for (const bad of [null,[null],[id(1)],[id(2),id(2)],[id(26)],[id(27)],[id(90)],
                       [2,3,4,5].map(id),[[id(2)],[id(3)]]]) {
      await assert.rejects(save(1,bad,before),invalid);
    }
    assert.deepEqual((await read(1)).selected,before);
    const one = await save(1,[id(3)],before);
    await assert.rejects(save(1,[],before),stale);
    assert.deepEqual((await read(1)).selected,[id(3)]);
    assert.deepEqual((await save(1,[],one.selected)).selected,[]);
  });

  await t.test('manager gets a zero-based index only, counting both directions and leaving ties in order',async () => {
    await role(99);
    assert.equal(await choose([first,second,third]),0);
    await role(0);
    await save(1,[id(2)]);
    await save(2,[id(1)]);
    await save(3,[id(4)]);
    await role(99);
    assert.equal(await choose([first,second]),1);
    assert.equal(await choose([first,second,third]),2);
    assert.equal(await choose([third,first,second]),0);
    assert.equal(await choose([first,second,lineup([4,6],[3,5],[2,1])]),1);
  });

  await t.test('three and four teams require complete current rosters, balanced sizes and no bench',async () => {
    await role(99);
    const range = (a,b) => Array.from({length:b-a+1},(_,i)=>a+i);
    const full = lineup(range(1,6),range(7,12),range(13,18));
    const fourTeams = lineup(range(1,6),range(7,12),range(13,17),range(18,22));
    assert.equal(await choose([fourTeams],2),0);
    assert.equal(await choose([full],3),0);
    const bench = structuredClone(full);
    bench[2][5]=id(19);
    await assert.rejects(choose([full,bench],3),invalid);
    await assert.rejects(choose([lineup(range(1,6),range(7,12),range(13,18),range(19,22))],2),invalid);
    for (const bad of [null,{},[],Array(65).fill(first),[null],[[[],[],[]]],[first.slice(0,2)],
                       [lineup([1,2,3],[4],[5,6])],[lineup([1,1],[3,4],[5,6])],[first,second.slice(1)]]) {
      await assert.rejects(choose(bad),invalid);
    }
    assert.equal(await choose(Array(64).fill(first)),0);
  });

  await t.test('manager cannot use unavailable games or a locked lineup to run a new draw',async () => {
    await role(99);
    await assert.rejects(choose([first],99),invalid);
    for (const patch of ['cancelled=true','series_paused=true',"teams='[]'::jsonb"]) {
      await db.exec(`reset role; update games set ${patch} where id='${id(101)}'`);
      await role(99);
      await assert.rejects(choose([first]),invalid);
      await db.exec(`reset role; update games set cancelled=false,series_paused=false,teams=null where id='${id(101)}'`);
    }
  });

  await t.test('a blocked or deleted teammate disappears without blocking edits to other choices',async () => {
    await db.exec(`reset role; update players set status='blocked' where id='${id(2)}'`);
    await role(0);
    assert.deepEqual((await read(1)).selected,[]);
    await save(1,[id(3)]);
    await db.exec(`reset role; delete from players where id in ('${id(2)}','${id(3)}')`);
    await role(0);
    assert.deepEqual((await read(1)).selected,[]);
    assert.deepEqual((await save(1,[id(4)])).selected,[id(4)]);
  });
});
