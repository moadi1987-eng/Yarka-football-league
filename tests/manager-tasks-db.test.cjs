const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const sql = name => fs.readFileSync('supabase/migrations/' + name + '.sql','utf8');
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const live = id(101), future = id(102), old = id(103), archived = id(104);
const cancelled = id(105), paused = id(106), finished = id(107), manager = id(99);

async function setup(db) {
  await db.exec(`
    create role anon; create role authenticated;
    alter default privileges grant all on functions to anon,authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    set time zone 'Pacific/Honolulu';
    create table league_rating_admins(user_id uuid primary key);
    insert into league_rating_admins values ('${manager}');
    create table members(id uuid primary key,status text);
    create table registrations(id uuid primary key,status text);
    insert into members values ('${id(41)}','pending'),('${id(42)}','pending'),('${id(43)}','approved');
    insert into registrations values ('${id(44)}','pending'),('${id(45)}','rejected');
    create table players(id uuid primary key,full_name text,status text);
    insert into players select ('00000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
      'Player ' || n,'approved' from generate_series(1,25) n;
    insert into players values ('${id(26)}','Pending','pending'),('${id(27)}','Blocked','blocked');
    create table games(id uuid primary key,game_date date,start_time text,end_time text,
      max_players integer,field text,status text default 'open',cancelled boolean default false,
      series_paused boolean default false,teams jsonb,opens_at timestamptz);
    create table game_signups(game_id uuid,player_id uuid,queue_no bigint generated always as identity,
      primary key(game_id,player_id));
    create table league_declines(game_id uuid,player_id uuid,primary key(game_id,player_id));
    create table league_promotions(id uuid default gen_random_uuid(),game_id uuid,player_id uuid,
      confirmed_at timestamptz,unique(game_id,player_id));
  `);
  // Use the real attendance, queue, eligibility, team assignment and Israel clock definitions.
  const part = (name,start,stop) => {
    const src = sql(name);
    const a = src.indexOf(start), b = src.indexOf(stop,a);
    assert.ok(a >= 0 && b > a, name);
    return db.exec(src.slice(a,b));
  };
  await part('20261220081000_private_profile','create function public.league_manager()', '-- A signed-in account');
  await db.exec(sql('20261220080000_attendance'));
  await part('20261221170000_match_reports','create table public.league_match_reports','-- Preserve the existing');
  await part('20261222170000_four_teams','create function public.league_match_capacity','-- Recheck the lock');
  await part('20261222170000_four_teams','create or replace function public.league_attendance_roster',
    'create or replace function public.league_next_match');
  await part('20261223100000_team_wins','alter table public.league_attendance','-- Moving a player');
  await part('20261225110000_kickoff_reports','create or replace function public.league_report_window',
    '-- Reading a profile');
  await db.exec(sql('20261227113000_manager_tasks'));
  const teams = [1,3,5].map(n => ({players:[{id:id(n)},{id:id(n+1)}]}));
  await db.exec(`
    with offsets(id,age_hours) as (values (101,1),(102,-48),(103,1200),(104,1300),(105,4),(106,5),(107,6)),
    fixture as (select id,(statement_timestamp() at time zone 'Asia/Jerusalem') - make_interval(hours=>age_hours) as start_at from offsets)
    insert into games(id,game_date,start_time,end_time,max_players,cancelled,series_paused,opens_at)
      select ('00000000-0000-4000-8000-'||lpad(id::text,12,'0'))::uuid, start_at::date,start_at::time::text,
       (start_at+interval '2 hours')::time::text, case when id=102 then 24 else 6 end, id=105,id=106,
       (start_at at time zone 'Asia/Jerusalem')-interval '24 hours' from fixture;
    update games set teams='${JSON.stringify(teams)}' where id='${live}';
    insert into game_signups(game_id,player_id) select g.id,p.id from games g cross join players p
      where g.id='${future}' or p.id<='${id(8)}' or p.id='${id(27)}'
      order by g.id,p.id;
    insert into league_promotions(game_id,player_id,confirmed_at)
      values ('${future}','${id(1)}',null),('${future}','${id(2)}',now()),('${future}','${id(25)}',null);
    insert into league_attendance(game_id,player_id,status) values
      ('${live}','${id(1)}','present'),('${live}','${id(2)}','absent'),
      ('${live}','${id(7)}','present'),('${live}','${id(27)}','present'),
      ('${old}','${id(1)}','present'),('${cancelled}','${id(1)}','present');
    insert into league_match_reports(game_id,player_id,goals,assists,saves,wins,approved)
      select game_id,player_id,1,0,0,2,game_id='${live}' and player_id='${id(1)}' from league_attendance;
  `);
}

test('private manager task queue and bulk attendance',async t => {
  const db = new PGlite();
  t.after(()=>db.close());
  await setup(db);
  const role = (name='authenticated',user=manager) =>
    db.exec(`reset role;set request.jwt.claim.sub='${user}';set role ${name}`);
  const scalar = async (query,args=[]) => (await db.query('select '+query+' as result',args)).rows[0].result;
  const tasks = game => game ? scalar('admin_match_tasks($1)',[game]) : scalar('admin_match_tasks()');
  const mark = (game,expected) => scalar('admin_mark_roster_present($1,$2)',[game,expected]);
  const expected = [3,4,5,6].map(id);

  await t.test('both RPCs require manager membership and direct table reads stay private', async () => {
    for (const [name,user] of [['anon',''],['authenticated',id(98)]]) {
      await role(name,user);
      await assert.rejects(tasks(),{code:'42501'});
      await assert.rejects(tasks(live),{code:'42501'});
      await assert.rejects(mark(live,expected),{code:'42501'});
    }
    await role();
    await assert.rejects(db.query('select * from league_attendance'),{code:'42501'});
  });

  await t.test('dashboard counts pending requests and retains an older game only for pending reports', async () => {
    const result = await tasks();
    assert.ok(Number.isFinite(Date.parse(result.now)));
    assert.deepEqual(result.matches.map(m=>m.id),[future,live,finished,old]);
    assert.deepEqual(result.requests.sort((a,b)=>a.kind.localeCompare(b.kind)),[
      {kind:'booking',total:1,target:id(44)}, {kind:'member',total:2,target:id(41)},
      {kind:'player',total:1,target:id(26)}
    ]);
    const [next,active,ended,past] = result.matches;
    assert.deepEqual([next.sides,next.capacity,next.roster,next.unmarked,next.confirmations],[4,24,24,24,1]);
    assert.deepEqual([next.opened,next.closed,next.started,next.ended,next.expired],[false,false,false,false,false]);
    assert.deepEqual([active.opened,active.closed,active.started,active.ended,active.drawn],[true,true,true,false,true]);
    assert.deepEqual([ended.ended,ended.expired,past.expired,past.pending],[true,false,true,1]);
  });

  await t.test('focused reads omit unrelated tasks, include a playing substitute and ignore absent and blocked reports', async () => {
    const focused = await tasks(live);
    assert.equal('requests' in focused,false);
    assert.equal(focused.matches.length,1);
    const [game] = focused.matches;
    assert.deepEqual([game.id,game.sides,game.roster,game.unmarked],[live,3,6,4]);
    assert.deepEqual([game.present,game.unassigned,game.reported,game.pending],[2,1,2,1]);
    assert.equal((await tasks(archived)).matches[0].id,archived);
    for(const gameId of [cancelled,paused,id(199)]) assert.deepEqual((await tasks(gameId)).matches,[]);
  });

  await t.test('registration closure alone cannot enable check-in before kickoff, nor can a cancelled game be marked',async()=>{
    await db.exec(`reset role; update games set status='closed' where id='${future}'`);
    await role();
    const [next] = (await tasks(future)).matches;
    assert.equal(next.closed,true);
    assert.equal(next.started,false);
    for(const game of [future,cancelled,paused,id(199)]) await assert.rejects(mark(game,expected),{code:'22023'});
  });

  await t.test('stale, partial or reordered lists never override an existing mark or check in a bench player',async()=>{
    for(const bad of [null,[],[id(3)],expected.slice().reverse(),[...expected,id(8)], [...expected,id(2)]])
      await assert.rejects(mark(live,bad),{code:'40001'});
    await scalar('admin_set_attendance($1,$2,$3)',[live,id(3),'absent']);
    await assert.rejects(mark(live,expected),{code:'40001'});
    assert.equal((await tasks(live)).matches[0].unmarked,3);
    assert.deepEqual(await mark(live,expected.slice(1)),{marked:3});
    await assert.rejects(mark(live,expected.slice(1)),{code:'40001'});
    const [game] = (await tasks(live)).matches;
    assert.deepEqual([game.unmarked,game.present,game.unassigned,game.pending],[0,5,1,1]);
    await db.exec('reset role');
    const data = await db.query('select player_id,status,team_no from league_attendance where game_id=$1 order by player_id',[live]);
    assert.deepEqual(data.rows.map(r=>[r.player_id,r.status,r.team_no]),[
      [id(1),'present',1],[id(2),'absent',null],[id(3),'absent',null],[id(4),'present',2],
      [id(5),'present',3],[id(6),'present',3],[id(7),'present',null],[id(27),'present',null]
    ]);
  });
});
