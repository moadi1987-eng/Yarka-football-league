const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const sql = name => fs.readFileSync('supabase/migrations/' + name + '.sql', 'utf8');
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const player = n => ({id:id(n),name:'Player '+n});
const denied = {code:'42501'}, stale = {code:'40001'}, invalid = {code:'22023'};
const draw = (sizes,offset=0) => {
  let n = offset;
  return sizes.map((size,i) => ({
    name:'קבוצה '+'אבגד'[i]+'׳', ...(i===0 || i===2 ? {opens_match:true} : {}),
    players:Array.from({length:size},()=>player(++n))
  }));
};
const swap = (teams,a=0,b=1) => {
  const copy = structuredClone(teams);
  const first = copy[a].players, second = copy[b].players;
  [first[0],second[0]] = [second[0],first[0]];
  return copy;
};
const json = value => value === null ? null : JSON.stringify(value);

test('manager edits and lineup recovery', async t => {
  const db = new PGlite();
  t.after(()=>db.close());
  // Keep expected SQL errors from aborting the rest of the same scenario.
  const rows = async (stmt,params=[]) => {
    await db.exec('savepoint attempt');
    try {
      return (await db.query(stmt,params)).rows;
    } catch (err) {
      await db.exec('rollback to attempt');
      throw err;
    } finally {
      await db.exec('release attempt');
    }
  };
  const scalar = async (stmt,params) => (await rows('select (select '+stmt+') as value',params))[0].value;
  const role = (user=99,role='authenticated') => db.exec(
    `reset role; set request.jwt.claim.sub='${user?id(user):''}'; set role ${role}`);
  const current = game => scalar('teams from games where id=$1',[game]);
  const queue = game => rows('select * from game_signups where game_id=$1 order by queue_no',[game]);
  const publish = (game,teams) => db.query('update games set teams=$2 where id=$1 and teams is null',[game,json(teams)]);
  const previous = game => scalar('admin_previous_lineup($1)',[game]);
  const versions = game => scalar('admin_lineup_versions($1)',[game]);
  const restore = (game,expected,version) =>
    scalar('admin_restore_lineup_version($1,$2,$3)',[game,json(expected),json(version)]);
  const change = (game,action,expected,teams=null) =>
    scalar('admin_change_lineup($1,$2,$3,$4)',[game,action,json(expected),json(teams)]);
  const original = draw([6,6,6]), edited = swap(original);
  const game = id(101), other = id(102);
  const none = {teams:null,can_restore:false};

  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table league_rating_admins(user_id uuid primary key);
    insert into league_rating_admins values ('${id(99)}');
    create function yfl_norm_phone(text) returns text language sql as $$select $1$$;
    create table players(id uuid primary key,full_name text,status text,phone text,club_id bigint not null default 1,
      unique(club_id,id));
    insert into players(id,full_name,status,phone) select ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
      'Player '||n,'approved','050'||lpad(n::text,7,'0') from generate_series(1,25) n;
    create table games(id uuid primary key,game_date date default current_date+1,
      start_time text default '08:00',end_time text default '10:00',max_players int,opens_at timestamptz,
      status text default 'open',cancelled boolean default false,series_paused boolean default false,teams jsonb,
      club_id bigint not null default 1,unique(club_id,id));
    insert into games(id,max_players) values ('${game}',18),('${other}',24);
    create table game_signups(game_id uuid,player_id uuid,club_id bigint not null default 1,
      queue_no bigint generated always as identity,primary key(game_id,player_id),
      foreign key(club_id,game_id) references games(club_id,id) on delete cascade,
      foreign key(club_id,player_id) references players(club_id,id));
    insert into game_signups(game_id,player_id) select g.id,p.id from games g cross join players p
      where p.id<=case when g.id='${other}' then '${id(22)}'::uuid else '${id(20)}'::uuid end order by p.id;
    create table league_declines(game_id uuid,player_id uuid);
    create table league_attendance(game_id uuid,player_id uuid,status text,team_no smallint);
    grant select on games,game_signups to authenticated;
    grant update(teams) on games to authenticated;
  `);
  // Include the real signup invalidation, capacity checks and manager check.
  const league = sql('20261219211000_league'), four = sql('20261222170000_four_teams');
  const profile = sql('20261220081000_private_profile'), wins = sql('20261223100000_team_wins');
  await db.exec(league.slice(league.indexOf('create function public.league_roster'),league.indexOf('create function public.league_respond')));
  await db.exec(four.slice(four.indexOf('create function public.league_match_capacity'),four.indexOf('create or replace function public.league_attendance_roster')));
  await db.exec(league.slice(league.indexOf('revoke all on function public.league_respond'),league.indexOf('create or replace function public.game_leave')));
  await db.exec(profile.slice(profile.indexOf('create function public.league_manager'),profile.indexOf('create policy profile_manager_only')));
  await db.exec(wins.slice(wins.indexOf('create function public.league_lineup_team'),wins.indexOf('update public.league_attendance a set team_no=')));
  await db.exec(wins.slice(wins.indexOf('create function public.league_fill_played_teams'),wins.indexOf('revoke all on function public.league_lineup_team')));
  // A published game already exists at rollout, the other has no draw yet.
  await publish(game,original);
  await db.exec(`alter default privileges grant all on tables to anon,authenticated;
    alter default privileges grant all on functions to anon,authenticated;`);
  await db.exec(sql('20261225100000_lineup_history'));
  // Simulate a last-undo point already present before the multi-version release.
  const legacyGame = id(103);
  await db.query('insert into games(id,max_players) values($1,18)', [legacyGame]);
  await db.query('insert into league_lineup_history(game_id,teams) values ($1,$2)',[legacyGame,json(edited)]);
  await db.exec(sql('20261227120000_lineup_versions'));
  await db.exec(sql('20270101231000_lineup_late_signup'));

  const check = (name,run) => t.test(name, async () => {
    await db.exec('begin');
    try {
      await role();
      await run();
    } finally {
      await db.exec('rollback');
    }
  });

  const join = async (fixture,...numbers) => {
    await db.exec("reset role; set request.jwt.claim.sub=''");
    await rows(`insert into game_signups(game_id,player_id,club_id)
      select g.id,pid,g.club_id from games g cross join unnest($2::uuid[]) with ordinality as q(pid,n)
      where g.id=$1 order by q.n`,
      [fixture,numbers.map(id)]);
    await role();
  };
  const shortGame = async sizes => {
    const fixture=id(104);
    await db.exec('reset role');
    await rows('insert into games(id,max_players) values ($1,18)',[fixture]);
    const teams=draw(sizes);
    await join(fixture,...Array.from({length:sizes.reduce((a,b)=>a+b)},(_,i)=>i+1));
    await publish(fixture,teams);
    return {fixture,teams};
  };

  await check('signup helpers are private to the database trigger', async () => {
    for(const entry of ['public.league_append_signups(public.games)','public.league_refresh_teams()']){
      for(const client of ['anon','authenticated']){
        assert.equal(await scalar("has_function_privilege($1::name,$2::text,'EXECUTE')",[client,entry]),false);
      }
    }
  });

  await check('the 18th signup fills the short side without redrawing or changing the opener',async () => {
    const {fixture,teams}=await shortGame([6,5,6]);
    const expected=structuredClone(teams);
    expected[1].players.push(player(18));
    const signup = async n => {
      await role(0,'anon');
      const position=await scalar('game_join($1,$2)',['050'+String(n).padStart(7,'0'),fixture]);
      await role();
      return position;
    };
    assert.deepEqual(await signup(18),{ok:true,position:18,bench:0});
    assert.deepEqual(await current(fixture),expected);
    assert.deepEqual(await previous(fixture),{teams,can_restore:false});
    const history=await versions(fixture);
    assert.deepEqual(history.map(v=>v.teams),[teams]);
    await assert.rejects(restore(fixture,expected,history[0]),invalid);
    assert.deepEqual(await signup(18),{ok:true,position:18,bench:0});
    assert.deepEqual(await signup(19),{ok:true,position:19,bench:1});
    assert.deepEqual(await current(fixture),expected);
    assert.deepEqual(await versions(fixture),history);
    assert.deepEqual(await current(game),original);
    assert.deepEqual(await previous(game),none);
  });

  await check('four teams fill in original team order on a tie and stop at 24', async () => {
    const start=draw([6,5,5,6]), next=structuredClone(start);
    await publish(other,start);
    await join(other,23);
    next[1].players.push(player(23));
    assert.deepEqual(await current(other),next);
    const full=structuredClone(next);
    full[2].players.push(player(24));
    await join(other,24);
    assert.deepEqual(await current(other),full);
    await join(other,25);
    assert.deepEqual(await current(other),full);
    assert.deepEqual((await versions(other)).map(v=>v.teams),[next,start]);
    assert.equal((await queue(other)).at(-1).player_id,id(25));
  });

  await check('a multi-row signup fills open places in queue order without adding a substitute',async () => {
    const {fixture,teams}=await shortGame([5,5,5]);
    const expected=structuredClone(teams);
    for(const [i,n] of [22,17,20].entries())expected[i].players.push(player(n));
    await join(fixture,22,17,20,16);
    assert.deepEqual(await current(fixture),expected);
    assert.deepEqual((await versions(fixture)).map(v=>v.teams),[teams]);
    assert.deepEqual((await queue(fixture)).slice(-4).map(s=>s.player_id),[22,17,20,16].map(id));
  });

  await check('a legacy lineup without opening flags keeps its manual swaps and public names',async () => {
    const start=swap(draw([5,6,5,6])).map(({name,players})=>({name,players}));
    start[1].players[0].name='Original display name';
    await publish(other,start);
    const expected=structuredClone(start);
    expected[0].players.push(player(23));
    await join(other,23);
    assert.deepEqual(await current(other),expected);
    assert.deepEqual(await previous(other),{teams:start,can_restore:false});
  });

  await check('late signups never create a draw or resurrect it after a player leaves',async () => {
    await join(other,23);
    assert.equal(await current(other),null);
    assert.deepEqual(await versions(other),[]);
    const {fixture,teams}=await shortGame([6,5,6]);
    await db.exec('reset role');
    await rows('delete from game_signups where game_id=$1 and player_id=$2',[fixture,id(2)]);
    await join(fixture,18);
    assert.equal(await current(fixture),null);
    assert.deepEqual(await previous(fixture),{teams,can_restore:false});
  });

  await check('a replacement in one statement is not a pure addition',async () => {
    const {fixture,teams}=await shortGame([6,5,6]);
    await db.exec('reset role');
    await rows(`with withdrawn as (
      delete from game_signups where game_id=$1 and player_id=$2 returning game_id)
      insert into game_signups(game_id,player_id) select game_id,$3 from withdrawn`,
      [fixture,id(1),id(18)]);
    await role();
    assert.equal(await current(fixture),null);
    assert.deepEqual(await previous(fixture),{teams,can_restore:false});
  });

  await check('a second club keeps its own draw, ignores blocked signups and uses only public player fields',async () => {
    const fixture=id(105), teams=draw([2,1,2],200);
    await db.exec(`reset role; insert into games(id,max_players,club_id) values ('${fixture}',18,2);
      insert into players(id,full_name,status,club_id)
      select ('00000000-0000-4000-8000-'||lpad((200+n)::text,12,'0'))::uuid,'Player '||(200+n),
        case when n=6 then 'blocked' else 'approved' end,2 from generate_series(1,7) n`);
    await join(fixture,201,202,203,204,205);
    await publish(fixture,teams);
    await join(fixture,206);
    assert.deepEqual(await current(fixture),teams);
    assert.deepEqual(await previous(fixture),none);
    await join(fixture,207);
    const expected=structuredClone(teams);
    expected[1].players.push(player(207));
    assert.deepEqual(await current(fixture),expected);
    assert.deepEqual(await current(game),original);
    assert.deepEqual(await previous(game),none);
    await db.exec(`reset role; update players set status='blocked' where id='${id(207)}'`);
    await role();
    assert.equal(await current(fixture),null);
    assert.deepEqual(await previous(fixture),{teams:expected,can_restore:false});
  });

  await check('an existing draw survives rollout, editing and restoring preserve opening pair and queue',async () => {
    assert.deepEqual(await current(game),original);
    assert.deepEqual(await previous(game),none);
    const before = await queue(game);
    assert.equal(before.length,20);
    assert.equal(await change(game,'edit',original,edited),true);
    assert.deepEqual(await current(game),edited);
    assert.deepEqual(await previous(game),{teams:original,can_restore:true});
    assert.equal(await change(game,'restore',edited,original),true);
    assert.deepEqual(await current(game),original);
    assert.deepEqual(await previous(game),{teams:edited,can_restore:true});
    assert.deepEqual(await previous(other),none);
    assert.deepEqual(await queue(game),before);
  });

  await check('one-step history migrates without fabricated dates or an unsafe restore',async () => {
    assert.deepEqual(await versions(game),[]);
    assert.deepEqual(await versions(legacyGame),[
      {version_id:1,head_id:1,saved_at:null,teams:edited,can_restore:false}
    ]);
    assert.deepEqual(await previous(legacyGame),{teams:edited,can_restore:false});
  });

  await check('the ten most recent snapshots are per game, ordered, restorable and undoable',async () => {
    const before=await queue(game);
    const draws=[original];
    for(let i=0;i<12;i++) {
      const next=structuredClone(draws[i]);
      const a=next[0].players,b=next[i<6?1:2].players;
      [a[i%6],b[i%6]]=[b[i%6],a[i%6]];
      await change(game,'edit',draws[i],next);
      draws.push(next);
    }
    const list=await versions(game);
    assert.deepEqual(list.map(v=>v.version_id),[12,11,10,9,8,7,6,5,4,3]);
    assert.deepEqual(list.map(v=>v.teams),draws.slice(2,12).reverse());
    assert.ok(list.every(v=>v.head_id===12 && v.can_restore && Number.isFinite(Date.parse(v.saved_at))));
    assert.deepEqual(await versions(other),[]);
    assert.equal(await restore(game,draws[12],list.at(-1)),true);
    assert.deepEqual(await current(game),draws[2]);
    assert.deepEqual((await previous(game)).teams,draws[12]);
    assert.deepEqual((await versions(game))[0].teams,draws[12]);
    await change(game,'restore',draws[2],draws[12]);
    assert.deepEqual(await current(game),draws[12]);
    assert.deepEqual(await queue(game),before);
  });

  await check('stale devices, changed previews, concurrent clears and mismatched game IDs fail safely',async () => {
    await change(game,'edit',original,edited);
    const [old]=await versions(game);
    await assert.rejects(restore(game,null,old),stale);
    await assert.rejects(restore(game,edited,{...old,teams:swap(original,0,2)}),stale);
    await assert.rejects(restore(game,edited,{...old,version_id:99}),stale);
    await assert.rejects(restore(other,null,old),stale);
    await change(game,'clear',edited);
    await assert.rejects(restore(game,null,old),stale);
    assert.equal(await current(game),null);
    const [,first]=await versions(game);
    await restore(game,null,first);
    assert.deepEqual(await current(game),original);
    assert.deepEqual((await versions(game)).map(v=>v.teams),[edited]);
    await assert.rejects(restore(game,original,first),invalid);
  });

  await check('a first publication, clear and recovery work for unequal four-team sizes',async () => {
    const fourTeams = draw([6,6,5,5]), next = swap(fourTeams,0,3);
    await publish(other,fourTeams);
    assert.deepEqual(await previous(other),none);
    const resized = structuredClone(fourTeams);
    resized[2].players.push(resized[0].players.pop());
    await assert.rejects(change(other,'edit',fourTeams,resized),invalid);
    assert.equal(await change(other,'edit',fourTeams,next),true);
    assert.equal(await change(other,'clear',next),true);
    assert.equal(await current(other),null);
    assert.deepEqual(await previous(other),{teams:next,can_restore:true});
    assert.equal(await change(other,'restore',null,next),true);
    assert.deepEqual(await current(other),next);
    assert.deepEqual(await previous(other),none);
  });

  await check('clearing in an older client saves only public fields and never invents an opening pair',async () => {
    const legacy = draw([6,6,5,5]).map(({name,players})=>({name,players}));
    const raw = structuredClone(legacy);
    raw[1].average = 3.5;
    raw[0].players[0].age = 34;
    await publish(other,raw);
    await db.query('update games set teams=null where id=$1',[other]);
    assert.deepEqual(await previous(other),{teams:legacy,can_restore:true});
    assert.deepEqual((await versions(other))[0].teams,legacy);
    await change(other,'restore',null,legacy);
    assert.deepEqual(await current(other),legacy);
  });

  await check('only a manager can read or use history, nobody can modify the backup directly',async () => {
    await change(game,'clear',original);
    const [saved]=await versions(game);
    for (const [n,userRole] of [[99,'anon'],[0,'authenticated'],[1,'authenticated'],[99,'authenticated']]) {
      await role(n,userRole);
      await assert.rejects(rows('select * from league_lineup_history'),denied);
      await assert.rejects(rows('delete from league_lineup_history'),denied);
      await assert.rejects(rows('select * from league_lineup_versions'),denied);
      await assert.rejects(rows('delete from league_lineup_versions'),denied);
      if (n!==99 || userRole==='anon') {
        await assert.rejects(versions(game),denied);
        await assert.rejects(restore(game,null,saved),denied);
        await assert.rejects(previous(game),denied);
        await assert.rejects(change(game,'restore',null,original),denied);
        await assert.rejects(rows('update games set teams=$2 where id=$1',[game,json(original)]),denied);
      }
    }
    assert.equal(await current(game),null);
    assert.deepEqual(await previous(game),{teams:original,can_restore:true});
  });

  await check('the direct publish path still requires the manager even with broad table grants',async () => {
    await role(1);
    for (const candidate of [null,edited]) {
      await assert.rejects(rows('update games set teams=$2 where id=$1',[game,json(candidate)]),denied);
    }
    assert.deepEqual(await current(game),original);
    await role();
    assert.deepEqual(await previous(game),none);
    await db.exec(`update games set teams=null where id='${game}'`);
    assert.deepEqual(await previous(game),{teams:original,can_restore:true});
    await publish(game,edited);
    assert.deepEqual(await current(game),edited);
  });

  await check('stale editing, clearing, or restoring from a second device cannot replace a newer draw',async () => {
    await change(game,'edit',original,edited);
    await assert.rejects(change(game,'edit',original,swap(original,0,2)),stale);
    await assert.rejects(change(game,'clear',original),stale);
    await assert.rejects(change(game,'restore',null,original),stale);
    assert.deepEqual(await current(game),edited);
    await change(game,'clear',edited);
    await assert.rejects(change(game,'restore',null,original),stale);
    assert.equal(await current(game),null);
    assert.deepEqual(await previous(game),{teams:edited,can_restore:true});
  });

  await check('a bench departure leaves the draw in place, an active departure prevents stale recovery',async () => {
    const remove = async n => {
      await db.exec(`reset role; delete from game_signups where game_id='${game}' and player_id='${id(n)}'`);
      await role();
    };
    await remove(20);
    assert.deepEqual(await current(game),original);
    await remove(2);
    const after = await queue(game);
    assert.equal(after.length,18);
    assert.equal(after.at(-1).player_id,id(19));
    assert.equal(await current(game),null);
    assert.deepEqual(await previous(game),{teams:original,can_restore:false});
    const [mismatch]=await versions(game);
    assert.equal(mismatch.can_restore,false);
    await assert.rejects(restore(game,null,{...mismatch,can_restore:true}),invalid);
    await assert.rejects(change(game,'restore',null,original),invalid);
    assert.equal(await current(game),null);
    assert.deepEqual(await queue(game),after);
  });

  await check('changing team count invalidates recovery, returning to the original capacity allows it',async () => {
    await change(game,'clear',original);
    for (const size of [24,18]) {
      await db.exec(`reset role; update games set max_players=${size} where id='${game}'`);
      await role();
      assert.equal((await previous(game)).can_restore,size===18);
      assert.equal((await versions(game))[0].can_restore,size===18);
      if (size===24) await assert.rejects(change(game,'restore',null,original),invalid);
    }
    assert.equal(await change(game,'restore',null,original),true);
  });

  await check('edits may swap players but cannot publish private data, substitute the bench or change the opener',async () => {
    for (const mutate of [
      t=>t[0].players[0]=player(19), t=>t[0].players[0]=player(1),
      t=>t[1].players[0].rating=4, t=>t[2].name='Different', t=>t[2].players[0].name='Different',
      t=>{delete t[0].opens_match; t[1].opens_match=true;}
    ]) {
      const bad = structuredClone(edited);
      mutate(bad);
      await assert.rejects(change(game,'edit',original,bad),invalid);
    }
    for (const bad of [null,{},[],edited.slice(1)]) await assert.rejects(change(game,'edit',original,bad),invalid);
    await assert.rejects(change(game,'unknown',original,edited),invalid);
    assert.deepEqual(await current(game),original);
    assert.deepEqual(await previous(game),none);
  });

  await check('cancelled or paused games reject writes',async () => {
    for (const flag of ['cancelled','series_paused']) {
      await db.exec(`reset role; update games set cancelled=false,series_paused=false where id='${game}';
        update games set ${flag}=true where id='${game}'`);
      await role();
      await assert.rejects(change(game,'edit',original,edited),invalid);
      await assert.rejects(change(game,'clear',original),invalid);
      await assert.rejects(versions(game),invalid);
      await assert.rejects(restore(game,original,{}),invalid);
      assert.deepEqual(await current(game),original);
    }
  });

  await check('an actual team recorded for attendance is independent of later lineup corrections',async () => {
    await db.exec(`reset role; insert into league_attendance values ('${game}','${id(1)}','present',3);
      update games set status='closed' where id='${game}'`);
    await role();
    await change(game,'edit',original,edited);
    await change(game,'clear',edited);
    await change(game,'restore',null,edited);
    await db.exec('reset role');
    assert.equal(await scalar('team_no from league_attendance where game_id=$1 and player_id=$2',[game,id(1)]),3);
  });
});
