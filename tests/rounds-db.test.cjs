const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const sql = name => fs.readFileSync('supabase/migrations/'+name+'.sql','utf8');
const id = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const manager=id(99),past=id(1),four=id(2),future=id(3),live=id(4),paused=id(5),cancelled=id(6);
const denied={code:'42501'}, invalid={code:'22023'}, stale={code:'40001'};
const score=(a,b,ga,gb,winner)=>({a,b,ga,gb,winner});

test('manager-only scorebook, winner stays',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    create role anon; create role authenticated;
    alter default privileges grant all on functions to anon,authenticated;
    alter default privileges grant all on tables to anon,authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    set time zone 'Pacific/Honolulu';
    create table league_rating_admins(user_id uuid primary key);
    insert into league_rating_admins values ('${manager}');
    create table games(id uuid primary key, game_date date, start_time text, end_time text,
      max_players integer, cancelled boolean default false, series_paused boolean default false, teams jsonb);
    with offsets(n,hours_ago) as (values (1,24),(2,24),(3,-48),(4,1),(5,6),(6,6)),
    fixtures as (select n,(statement_timestamp() at time zone 'Asia/Jerusalem')-make_interval(hours=>hours_ago) as stamp from offsets)
    insert into games(id,game_date,start_time,end_time,max_players,cancelled,series_paused,teams)
      select ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,stamp::date,stamp::time::text,
        (stamp+interval '3 hours')::time::text,case when n=2 then 24 else 18 end,n=6,n=5,
        case n when 1 then '[{"opens_match":true},{},{"opens_match":true}]'::jsonb
               when 2 then '[{},{"opens_match":true},{},{"opens_match":true}]'::jsonb
               when 4 then '[{},{"opens_match":true},{}]'::jsonb end from fixtures;
  `);
  const profile=sql('20261220081000_private_profile');
  const reports=sql('20261225110000_kickoff_reports');
  await db.exec(profile.slice(profile.indexOf('create function public.league_manager()'),profile.indexOf('-- A signed-in account')));
  await db.exec(reports.slice(reports.indexOf('create or replace function public.league_report_window'),reports.indexOf('-- Reading a profile')));
  await db.exec(sql('20261227140000_rounds'));
  const role=(r='authenticated',actor=manager)=>db.exec(`reset role;set request.jwt.claim.sub='${actor}';set role ${r}`);
  const scalar=async (stmt,args=[])=> (await db.query('select '+stmt+' as result',args)).rows[0].result;
  const read=game=>scalar('admin_rounds($1)',[game]);
  const act=(game,rev,action,payload=null)=>scalar('admin_update_rounds($1,$2,$3,$4)',
    [game,rev,action,payload===null?null:JSON.stringify(payload)]);
  const add=(game,rev,...args)=>act(game,rev,'add',score(...args));
  const order=(game,rev,queue)=>act(game,rev,'order',{queue});
  const reset=async (fn)=>{await db.exec('begin');try{await fn();}finally{await db.exec('rollback');}};
  await t.test('private RPCs, no direct access for authenticated or anonymous users',async()=>{
    for(const [r,actor] of [['anon',''],['authenticated',id(98)]]){
      await role(r,actor);
      await assert.rejects(read(past),denied);
      await assert.rejects(add(past,0,1,3,2,0,1),denied);
    }
    await role();
    await assert.rejects(db.query('select * from public.league_rounds'),denied);
    await assert.rejects(db.query('delete from public.league_rounds'),denied);
    await assert.rejects(db.query('select public.league_opening_queue(null,3)'),denied);
  });
  await t.test('Israel clock, published pair or fallback, active game checks',async()=>{
    assert.deepEqual(await read(past),{revision:0,team_count:3,rounds:[],queue:[1,3,2],started:true,ended:true,finalized:false});
    assert.deepEqual((await read(four)).queue,[2,4,1,3]);
    assert.deepEqual((await read(live)).queue,[1,2,3]);
    assert.equal((await read(live)).ended,false);
    assert.equal((await read(future)).started,false);
    for(const g of [cancelled,paused,id(999)]){
      await assert.rejects(read(g),invalid);
      await assert.rejects(order(g,0,[1,2,3]),invalid);
    }
    await assert.rejects(add(future,0,1,2,1,0,1),invalid);
    await assert.rejects(order(future,0,[2,1,3]),invalid);
    await assert.rejects(act(past,0,'finalize'),invalid);
    await assert.rejects(act(past,0,'undo'),invalid);
    await assert.rejects(act(past,0,'reopen'),invalid);
    await assert.rejects(act(past,0,'reset'),invalid);
    await assert.rejects(add(past,null,1,3,2,0,1),stale);
    await add(live,0,1,2,2,0,1);
    await assert.rejects(act(live,1,'finalize'),invalid);
  });
  await t.test('reject impossible scores, mixed types, bad pair, tied games without a valid penalty winner',async()=>{
    const good=score(1,3,1,1,3);
    for(const bad of [null,{},[],5,{...good,ga:'1'},{...good,gb:1.5},{...good,ga:null},{...good,gb:-1},
      {...good,winner:true},{...good,extra:0},{...good,ga:2,gb:2},{...good,gb:3},{...good,winner:2},
      {...good,winner:null},{...good,winner:undefined},{...good,a:2},{...good,b:1},{...good,gb:0},{...good,ga:2}]){
      await assert.rejects(act(past,0,'add',bad),invalid);
    }
    for(const bad of [null,{},[1,2],[1,1,2],[1,2,4],[1,2,'3'],[1,2,null],[1,2,3,4]]){
      await assert.rejects(order(past,0,bad),invalid);
    }
    assert.equal((await read(past)).revision,0);
  });
  await t.test('1–0, 0–0 and 1–1 keep regulation goals, winners stay and stale edits fail',async()=>{
    const first=await add(past,0,1,3,1,0,1);
    assert.deepEqual(first.queue,[1,2,3]);
    assert.equal(first.revision,1);
    await assert.rejects(add(past,0,1,3,2,1,1),stale);
    const second=await add(past,1,1,2,0,0,2);
    assert.deepEqual(second.queue,[2,3,1]);
    const third=await add(past,2,2,3,1,1,2);
    assert.deepEqual(third.rounds,[score(1,3,1,0,1),score(1,2,0,0,2),score(2,3,1,1,2)]);
    assert.deepEqual(third.queue,[2,1,3]);
    assert.deepEqual(await read(past),third);
  });
  await t.test('finalization freezes scores and ordering until the manager reopens them',async()=>{
    const frozen=await act(past,3,'finalize');
    assert.equal(frozen.finalized,true);
    for (const action of ['add','order','undo','finalize'])await assert.rejects(act(past,4,action),invalid);
    await assert.rejects(act(past,3,'reopen'),stale);
    assert.equal((await act(past,4,'reopen')).finalized,false);
    const back=await act(past,5,'undo');
    assert.deepEqual(back.queue,[2,3,1]);
    assert.equal(back.rounds.length,2);
    assert.equal(back.revision,6);
  });
  await t.test('four sides rotate FIFO, manual order keeps winner first and undo restores exact original queue',async()=>{
    await order(four,0,[4,3,2,1]);
    assert.deepEqual((await add(four,1,4,3,1,2,3)).queue,[3,2,1,4]);
    await assert.rejects(order(four,2,[4,3,2,1]),invalid);
    await order(four,2,[3,1,4,2]);
    assert.deepEqual((await add(four,3,3,1,2,0,3)).queue,[3,4,2,1]);
    await order(four,4,[3,2,1,4]);
    assert.deepEqual((await act(four,5,'undo')).queue,[3,1,4,2]);
    assert.deepEqual((await act(four,6,'undo')).queue,[4,3,2,1]);
  });
  await t.test('team count and opening changes invalidate old clients and preserve recorded results',async()=>reset(async()=>{
    await role('postgres');
    const change=(game,capacity,teams=null)=>db.query('update games set max_players=$2,teams=$3 where id=$1',[game,capacity,teams]);
    await change(future,24);
    assert.deepEqual((await read(future)).queue,[1,2,3,4]);
    assert.equal((await read(future)).revision,1);
    await change(four,18,[{}, {opens_match:true}, {opens_match:true}]);
    const current=await read(four);
    assert.deepEqual(current.queue,[2,3,1]);
    assert.equal(current.team_count,3);
    assert.equal(current.revision,8);
    await change(four,18);
    assert.equal((await read(four)).revision,9);
    const played=await read(past);
    await change(past,18);
    assert.deepEqual(await read(past),played);
    await assert.rejects(change(past,24),invalid);
  }));
});
