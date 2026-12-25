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

  await t.test('match filter uses the upcoming Israeli fixture and never changes league preferences',async t => {
    const match = (n,access=phone(n)) => rpc('league_teammate_match',id(n),access);
    const teammate = (n,bench=false) => ({id:id(n),full_name:'Player '+n,bench});
    await db.exec('reset role');
    await db.exec(sql('20261223130000_teammate_match'));
    await t.test('phone checks apply before any roster is returned',async () => {
      for(const user of [0,8,99]){
        await role(user);
        await assert.rejects(match(1,phone(2)),denied);
        await assert.rejects(match(1,null),denied);
        await assert.rejects(match(26),denied);
        await assert.rejects(match(27),denied);
      }
    });
    await db.exec(`reset role; begin;
      set local time zone 'Pacific/Honolulu';
      update games set game_date=(now() at time zone 'Asia/Jerusalem')::date
        + case when id='${id(101)}' then 2 else 1 end,
        start_time=case when id='${id(103)}' then '08:00' else '20:00' end;
      insert into games(id,game_date,start_time,max_players,cancelled,series_paused)
        select ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
          kick::date,to_char(kick,'HH24:MI'),18,n=105,n=106
        from (select n, (now() at time zone 'Asia/Jerusalem') -
          case when n=107 then interval '30 minutes' else interval '-1 hour' end as kick
          from generate_series(104,107) n) fixtures;
      insert into game_signups(game_id,player_id) values
        ('${id(105)}','${id(1)}'),('${id(106)}','${id(1)}'),('${id(107)}','${id(1)}'),
        ('${id(102)}','${id(26)}'),('${id(102)}','${id(27)}'),
        ('${id(102)}','${id(24)}'),('${id(102)}','${id(23)}'),('${id(102)}','${id(25)}');
    `);
    const [tomorrow]=await rows("select ((now() at time zone 'Asia/Jerusalem')::date+1)::text as day");
    try {
      await t.test('an earlier unrelated game is skipped, including for a registered substitute',async () => {
        await role(0);
        const roster=await match(1);
        assert.deepEqual(roster,{
          game_id:id(103),game_date:tomorrow.day,start_time:'08:00',registered:true,
          players:Array.from({length:18},(_,i)=>teammate(i+2,i+2===19))
        });
        const reserve=await match(19);
        assert.equal(reserve.game_id,id(103));
        assert.equal(reserve.registered,true);
        assert.deepEqual(reserve.players,Array.from({length:18},(_,i)=>teammate(i+1)));
      });

      await t.test('four teams, late signups, withdrawals and bench promotion use only the approved queue',async () => {
        await db.exec(`reset role; delete from game_signups where game_id='${id(103)}' and player_id='${id(1)}'`);
        await role(0);
        const roster=await match(1);
        assert.equal(roster.game_id,id(102));
        assert.equal(roster.players.length,24);
        assert.deepEqual(roster.players.slice(-3),[teammate(24),teammate(23),teammate(25,true)]);
        assert.ok((await match(19)).players.every(p=>!p.bench));
        await db.exec(`reset role; delete from game_signups where game_id='${id(102)}' and player_id='${id(24)}'`);
        await role(8);
        assert.deepEqual((await match(1)).players.at(-1),teammate(25));
      });

      await t.test('without a registration the nearest active game is offered, and no game yields null',async () => {
        await db.exec(`reset role; delete from game_signups where player_id='${id(1)}'
          and game_id in ('${id(101)}','${id(102)}')`);
        await role(0);
        const upcoming=await match(1);
        assert.equal(upcoming.game_id,id(104));
        assert.equal(upcoming.registered,false);
        assert.deepEqual(upcoming.players,[]);
        await db.exec(`reset role; insert into game_signups(game_id,player_id) values
          ('${id(104)}','${id(6)}'),('${id(104)}','${id(4)}')`);
        await role(0);
        assert.deepEqual((await match(1)).players,[teammate(6),teammate(4)]);
        await db.exec(`reset role; update games set cancelled=true
          where id in ('${id(101)}','${id(102)}','${id(103)}','${id(104)}')`);
        await role(0);
        assert.equal(await match(1),null);
        assert.deepEqual((await read(1)).selected,[id(2)]);
      });
    } finally {
      await db.exec('rollback');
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
