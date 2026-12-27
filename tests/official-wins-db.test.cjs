const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const sql = name => fs.readFileSync('supabase/migrations/'+name+'.sql','utf8');
const id = n => '30000000-0000-4000-8000-'+String(n).padStart(12,'0');
const manager=id(99),game=id(101),prior=id(102),later=id(103),oldPending=id(104);
const denied={code:'42501'},stale={code:'40001'};

async function setup(db) {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table auth.users(id uuid primary key,email_confirmed_at timestamptz,deleted_at timestamptz,is_anonymous boolean);
    insert into auth.users values ('${manager}',now(),null,false);
    create function yfl_norm_phone(text) returns text language sql as $$select $1$$;
    create table players(id uuid primary key,full_name text,phone text unique,status text,created_at timestamptz default now(),
      approved_at timestamptz,birth_year int,age_years int,age_recorded_on date,strong_foot text,pos text);
    create table player_ratings(rater_id uuid,target_id uuid,score int,updated_at timestamptz,primary key(rater_id,target_id));
    create function player_rate(text,uuid,integer) returns json language sql as $$select null::json$$;
    create function player_my_ratings(text) returns table(target_id uuid,score integer) language sql as $$select null::uuid,0$$;
    create table games(id uuid primary key,game_date date,start_time text,end_time text,field text,max_players int default 18,
      cancelled boolean default false,series_paused boolean default false,teams jsonb,status text default 'closed',opens_at timestamptz);
    create table game_signups(game_id uuid references games on delete cascade,player_id uuid references players on delete cascade,
      queue_no bigint generated always as identity,primary key(game_id,player_id));
    create table league_declines(game_id uuid,player_id uuid,primary key(game_id,player_id));
    create table league_promotions(id uuid,game_id uuid,player_id uuid,confirmed_at timestamptz);
    create table registrations(id uuid,status text);
    create table members(id uuid,status text);
    create table app_settings(id uuid);
    create table league_series(id uuid);
    create table league_lineup_history(game_id uuid);
    create table league_lineup_versions(game_id uuid);
    create table league_teammate_choices(player_id uuid);
    create schema cron;
    create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
    set time zone 'Pacific/Honolulu';
    alter default privileges grant all on functions to anon,authenticated;
    alter default privileges grant all on tables to anon,authenticated;
    insert into players(id,full_name,phone,status) select
      ('30000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'Player '||n,'050000000'||n,'approved'
      from generate_series(1,4) n;
    with fixtures(n,hours_ago) as (values (101,8),(102,36),(103,4),(104,72)),
    times as (select n,(statement_timestamp() at time zone 'Asia/Jerusalem')-make_interval(hours=>hours_ago) as start_at from fixtures)
    insert into games(id,game_date,start_time,end_time)
      select ('30000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,start_at::date,
        to_char(start_at,'HH24:MI'),to_char(start_at+interval '2 hours','HH24:MI') from times;
    insert into game_signups(game_id,player_id) select g.id,p.id from games g cross join players p order by g.id,p.id;
  `);
  // Apply the same profile, reporting, task, digest and snapshot paths the UI calls.
  for(const name of [
    '20261219220000_half_star_ratings','20261220080000_attendance','20261220081000_private_profile',
    '20261220090000_phone_only_players','20261221170000_match_reports','20261221171000_report_impact',
    '20261222170000_four_teams','20261223090000_report_window','20261223100000_team_wins',
    '20261223110000_attendance_wins','20261225110000_kickoff_reports','20261227113000_manager_tasks',
    '20261227122000_match_digest','20261227123000_league_snapshots','20261227140000_rounds',
    '20261227141000_report_audit','20261227142000_round_operations'
  ]) await db.exec(sql(name).replace('drop trigger league_validate_teams','drop trigger if exists league_validate_teams'));
  const teams=[[1,2],[3],[4]].map(ns=>({players:ns.map(i=>({id:id(i)}))}));
  await db.query('update games set teams=$1',[JSON.stringify(teams)]);
  await db.exec(`
    insert into league_attendance(game_id,player_id,status) select game_id,player_id,'present' from game_signups;
    insert into league_match_reports(game_id,player_id,goals,assists,saves,wins,approved) values
      ('${prior}','${id(1)}',2,1,3,1,true),('${prior}','${id(2)}',50,0,0,80,false),
      ('${oldPending}','${id(1)}',93,13,67,41,false),('${later}','${id(1)}',44,22,19,7,true);
  `);
}

test('official wins and report audit share an authorized match snapshot',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await setup(db);
  const rows=async(stmt,args=[]) => (await db.query(stmt,args)).rows;
  const call=async(fn,...args)=>(await rows('select '+fn+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as result',args))[0].result;
  const role=(user=manager)=>db.exec(`reset role;set request.jwt.claim.sub='${user}';set role ${user?'authenticated':'anon'}`);
  const context=()=>call('admin_report_context',game);
  const report={goals:2,assists:0,saves:2,wins:7};
  const approve=(token,revision=1)=>call('admin_checked_report',game,id(1),report,revision,JSON.stringify(token));
  const action=(rev,cmd,round=null)=>call('admin_update_rounds',game,rev,cmd,round);
  const task=async()=> (await call('admin_match_tasks',game)).matches[0];
  const digest=()=>call('admin_match_digest',game);
  const profile=async n=>(await call('league_profile',id(n),'050000000'+n,false)).history.find(row=>row.game_id===game);

  await t.test('no role can bypass the manager gate or call the original internal functions',async()=>{
    for(const user of ['',id(98),manager]){
      await role(user);
      await assert.rejects(rows('select * from league_official_scores'),denied);
      for(const fn of ['league_digest_base','league_tasks_base'])await assert.rejects(call(fn,game),denied);
      if(user===manager)continue;
      await assert.rejects(context(),denied);
      await assert.rejects(approve([]),denied);
      await assert.rejects(digest(),denied);
      await assert.rejects(task(),denied);
    }
  });

  await t.test('history uses only earlier approved data and changing scores invalidates a checked approval',async()=>{
    await role('');
    await call('league_save_report',id(1),'0500000001',false,game,report,0);
    await role();
    const initial=await context();
    assert.deepEqual(initial.history,{[id(1)]:{goals:2,assists:1,saves:3,wins:1,n:1}});
    assert.equal(initial.rows.length,4);
    assert.equal(initial.rows.find(r=>r.player_id===id(1)).approved,false);
    assert.equal(initial.duration_minutes,120);
    assert.equal(initial.unmarked,0);
    assert.equal((await task()).results_pending,false);
    await call('league_save_report',id(1),null,true,prior,{goals:2,assists:1,saves:8,wins:1},1);
    await assert.rejects(approve(initial.token),stale);
    await call('league_save_report',id(1),null,true,prior,{goals:2,assists:1,saves:3,wins:1},2);
    const current=await context();
    await action(0,'add',{a:1,b:2,ga:0,gb:0,winner:2});
    await assert.rejects(approve(current.token),stale);
    const next=await context();
    assert.equal(next.rounds.length,1);
    assert.equal(next.finalized,false);
    assert.equal(next.rows.find(r=>r.player_id===id(1)).approved,false);
    assert.equal((await task()).results_pending,true);
    const status=await digest();
    assert.equal(status.draft,true);
    assert.equal(status.official,null);
    const result=await approve(next.token);
    assert.equal(result.history.find(r=>r.game_id===game).report.approved,true);
    await assert.rejects(approve(next.token,2),stale);
    assert.deepEqual((await digest()).wins,[7,null,null]);
    assert.equal((await profile(2)).team_wins,7);
  });

  await t.test('shootouts contribute wins but no extra goals, including teams with no individual submissions',async()=>{
    await action(1,'add',{a:2,b:3,ga:1,gb:1,winner:2});
    await action(2,'add',{a:2,b:1,ga:1,gb:2,winner:1});
    const before=await context();
    await action(3,'finalize');
    await assert.rejects(approve(before.token,2),stale);
    const finalized=await context();
    assert.equal(finalized.finalized,true);
    assert.equal(finalized.rows.find(r=>r.player_id===id(1)).wins,7);
    assert.equal(finalized.rows.find(r=>r.player_id===id(1)).conflict,true);
    const summary=await digest();
    assert.equal(summary.draft,false);
    assert.equal(summary.approved,1);
    assert.deepEqual(summary.wins,[1,2,0]);
    assert.deepEqual(summary.official,[{goals:2,played:2},{goals:2,played:3},{goals:1,played:1}]);
    assert.equal((await task()).results_pending,false);
    assert.deepEqual((await call('admin_report_context',later)).history[id(1)],{n:2,goals:2,assists:0.5,saves:2.5,wins:1});
    await role('');
    for(const [n,wins] of [[1,1],[2,1],[3,2],[4,0]]){
      const entry=await profile(n);
      assert.equal(entry.team_wins,wins);
      if(n!==1)assert.equal(entry.report,null);
    }
    await db.exec('reset role');
    const credits=await rows('select wins,goals from league_match_credits where game_id=$1 order by player_id',[game]);
    assert.deepEqual(credits,[{wins:1,goals:2},{wins:1,goals:null},{wins:2,goals:null},{wins:0,goals:null}]);
    await role();
  });

  await t.test('reopening restores the lowest approved report, and recovery preserves both old and new backups',async()=>{
    await action(4,'reopen');
    assert.deepEqual((await digest()).wins,[7,null,null]);
    assert.equal((await task()).results_pending,true);
    assert.equal((await profile(3)).team_wins,null);
    await db.exec('reset role');
    await db.exec('select league_safety.capture()');
    const copies=await rows("select payload ? 'league_rounds' as captured from league_safety.snapshots order by id");
    assert.deepEqual(copies,[{captured:false},{captured:true},{captured:true}]);
    await db.exec('begin');
    try{
      await db.exec('select * from league_safety.stage((select max(id) from league_safety.snapshots))');
      assert.deepEqual(await rows('select revision,finalized,jsonb_array_length(rounds) as n from pg_temp.restore_league_rounds'),
        [{revision:5,finalized:false,n:3}]);
    }finally{await db.exec('rollback');}
  });
});
