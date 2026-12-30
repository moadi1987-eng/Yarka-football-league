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
    '20261223110000_attendance_wins','20261225100000_lineup_history','20261225110000_kickoff_reports',
    '20261227113000_manager_tasks','20261227120000_lineup_versions',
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

test('manager completion is private and only covers the current version of each inbox row',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await setup(db);
  await db.exec(sql('20261227153000_task_completion'));
  const second=id(97),future=id(105);
  await db.exec(`
    insert into auth.users values ('${second}',now(),null,false);
    insert into league_rating_admins values ('${second}');
    insert into members values ('${id(50)}','pending'),('${id(51)}','pending');
    insert into registrations values ('${id(52)}','pending');
    insert into players(id,full_name,status) values ('${id(53)}','New player','pending');
    insert into games(id,game_date,start_time,end_time,max_players,status)
      values ('${future}',current_date+3,'08:00','10:00',3,'open');
    insert into game_signups(game_id,player_id) select '${future}',id from players where status='approved' order by id;
    insert into league_promotions values ('${id(54)}','${future}','${id(1)}',null);
    delete from league_attendance where game_id='${game}' and player_id='${id(4)}';
    update league_attendance set team_no=null where game_id='${game}' and player_id='${id(3)}';
  `);
  const role=(user=manager)=>db.exec(`reset role;set request.jwt.claim.sub='${user}';set role ${user?'authenticated':'anon'}`);
  const scalar=async(expr,args=[])=>(await db.query('select '+expr+' as result',args)).rows[0].result;
  const feed=()=>scalar('admin_match_tasks()');
  const focus=()=>scalar('admin_match_tasks($1)',[game]);
  const task=async(kind,gameId=null)=>(await feed()).tasks.find(v=>v.kind===kind && v.game_id===gameId);
  const save=({game_id,kind,version},done=true)=>scalar('admin_set_task_done($1,$2,$3,$4)',[game_id,kind,version,done]);
  const change=async stmt=>{await db.exec('reset role;'+stmt);await role()};

  await t.test('anonymous users and ordinary players cannot read or acknowledge tasks',async()=>{
    for(const user of ['',id(98),manager]){
      await role(user);
      await assert.rejects(scalar('league_task_feed(null)'),denied);
      await assert.rejects(db.query('select * from league_task_completions'),denied);
      await assert.rejects(db.query('delete from league_task_completions'),denied);
      if(user===manager)continue;
      await assert.rejects(feed(),denied);
      await assert.rejects(save({game_id:null,kind:'member',version:'invalid'}),denied);
    }
  });

  await t.test('all nine kinds can be completed without changing approvals, requests, or progress',async()=>{
    await scalar('admin_update_rounds($1,0,\'add\',$2)',[game,{a:1,b:2,ga:2,gb:0,winner:1}]);
    const before=await feed();
    assert.deepEqual(new Set(before.tasks.map(v=>v.kind)),new Set([
      'booking','member','player','confirmations','lineup','unmarked','unassigned','pending','results_pending'
    ]));
    assert.ok(before.tasks.every(v=>!v.done && v.version && 'game_id' in v));
    for(const entry of before.tasks)assert.equal(await save(entry),true);
    const after=await feed();
    assert.deepEqual(after.matches,before.matches);
    assert.deepEqual(after.requests,before.requests);
    assert.deepEqual(after.tasks,before.tasks.map(v=>({...v,done:true})));
    assert.equal('tasks' in await focus(),false);
    await role(second);
    assert.deepEqual((await feed()).tasks,before.tasks);
    await role();
    assert.deepEqual((await feed()).tasks,after.tasks);
  });

  await t.test('retries and reopening affect only the selected row, including a null game key',async()=>{
    const member=await task('member'), report=await task('pending',prior);
    for(const entry of [member,report]){
      for(const next of [true,false,false,true]){
        assert.equal(await save(entry,next),true);
        assert.equal((await task(entry.kind,entry.game_id)).done,next);
        assert.equal((await task('pending',oldPending)).done,true);
      }
    }
    await assert.rejects(save({...member,kind:'booking'}),stale);
    await assert.rejects(save({...report,game_id:oldPending}),stale);
    await assert.rejects(save({...report,version:null}),stale);
    await assert.rejects(save(report,null),{code:'22023'});
  });

  await t.test('equal totals cannot conceal a replacement request or corrected report',async()=>{
    const before=await feed(),member=await task('member'),report=await task('pending',prior);
    await change(`
      update members set status='approved' where id='${id(51)}';
      insert into members values ('${id(55)}','pending');
      update league_match_reports set goals=4,revision=revision+1 where game_id='${prior}' and not approved;
    `);
    const after=await feed();
    assert.deepEqual(after.requests,before.requests);
    assert.deepEqual(after.matches,before.matches);
    assert.deepEqual(after.tasks.filter(v=>!v.done).map(v=>v.kind).sort(),['member','pending']);
    await assert.rejects(save(report),stale);
    await assert.rejects(save(member,false),stale);
    await save(await task('member'));
    await save(await task('pending',prior));
    assert.ok((await feed()).tasks.every(v=>v.done));
  });

  await t.test('roster rotation, draft scores and disappearing tasks invalidate stale actions',async()=>{
    const lineup=await task('lineup',future),promo=await task('confirmations',future),sheet=await task('results_pending',game);
    await change(`
      update game_signups set queue_no=default where game_id='${future}' and player_id='${id(2)}';
      update league_promotions set confirmed_at=now() where game_id='${future}';
    `);
    await scalar('admin_update_rounds($1,1,\'add\',$2)',[game,{a:1,b:3,ga:1,gb:0,winner:1}]);
    assert.equal((await task('lineup',future)).done,false);
    assert.equal(await task('confirmations',future),undefined);
    assert.equal((await task('results_pending',game)).done,false);
    for(const entry of [lineup,promo,sheet])await assert.rejects(save(entry),stale);
  });

  await t.test('cancelling a published draw resurfaces the task even with an identical roster',async()=>{
    const entry=await task('lineup',future),teams=[1,3,4].map(n=>({players:[{id:id(n)}]}));
    await save(entry);
    await change(`update games set teams='${JSON.stringify(teams)}' where id='${future}'`);
    assert.equal(await task('lineup',future),undefined);
    await change(`update games set teams=null where id='${future}'`);
    assert.equal((await task('lineup',future)).done,false);
    await assert.rejects(save(entry),stale);
  });
});

test('lineup edits synchronize played teams, reviews, credit and player history',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await setup(db);
  await db.exec(sql('20261227153000_task_completion'));
  await db.exec(sql('20261231003000_lineup_report_sync'));
  const teams=groups=>groups.map(ns=>({players:ns.map(n=>({id:id(n)}))}));
  const original=teams([[1,2],[3],[4]]),swapped=teams([[3,2],[1],[4]]);
  const rows=async (stmt,args=[]) => (await db.query(stmt,args)).rows;
  const call=async(fn,...args)=>(await rows('select '+fn+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as result',args))[0].result;
  const edit=(action,from,to)=>call('admin_change_lineup',game,action,from && JSON.stringify(from),to && JSON.stringify(to));
  const context=(fixture=game)=>call('admin_report_context',fixture);
  const review=()=>rows('select * from admin_match_win_review() where game_id=$1 order by player_id',[game]);
  const profile=async n=>(await call('league_profile',id(n),'050000000'+n,false)).history.find(e=>e.game_id===game);
  const assign=async(n,team)=>call('admin_set_played_team',game,id(n),team,(await review())[0].snapshot);
  const stats={goals:2,assists:1,saves:4,wins:2};
  const run=async(name,scenario)=>t.test(name,async()=>{
    await db.exec(`begin; set local request.jwt.claim.sub='${manager}'; set local role authenticated;`);
    try{await scenario();}finally{await db.exec('rollback');}
  });

  await run('swaps preserve reported values and only reopen moved reports',async()=>{
    await call('league_save_report',id(1),null,true,game,stats,0);
    await call('league_save_report',id(2),null,true,game,{...stats,wins:5},0);
    await call('league_save_report',id(3),'0500000003',false,game,{...stats,wins:6},0);
    const before=await context(),other=await context(prior);
    assert.equal((await profile(2)).team_wins,2);
    await edit('edit',original,swapped);
    const after=await context(),list=await review();
    assert.deepEqual(list.map(r=>r.team_no),[2,1,1,3]);
    assert.deepEqual(list.map(r=>[r.approved,r.revision]),[[false,2],[true,1],[false,2],[null,null]]);
    assert.deepEqual(after.rows.toSorted((a,b)=>a.player_id.localeCompare(b.player_id)),
      list.map(r=>({...r,game_date:r.game_date.toISOString().slice(0,10)})));
    assert.deepEqual((await profile(1)).report,{...stats,approved:false,revision:2});
    assert.equal((await profile(1)).team_no,2);
    assert.equal((await profile(3)).team_wins,5);
    assert.deepEqual((await call('admin_match_digest',game)).wins,[5,null,null]);
    assert.equal((await call('admin_match_tasks',game)).matches[0].pending,2);
    assert.deepEqual((await context(prior)).rows,other.rows);
    await assert.rejects(call('admin_checked_report',game,id(2),stats,1,JSON.stringify(before.token)),stale);
  });

  await run('clearing preserves attendance and reports, restoring an archived lineup moves them back',async()=>{
    await edit('edit',original,swapped);
    await call('league_save_report',id(1),null,true,game,stats,0);
    const before=await review();
    await edit('clear',swapped,null);
    assert.deepEqual(await review(),before);
    const version=(await call('admin_lineup_versions',game)).find(v=>v.version_id===1);
    assert.equal(version.can_restore,true);
    await call('admin_restore_lineup_version',game,null,version);
    assert.deepEqual((await review()).map(r=>r.team_no),[1,1,2,3]);
    assert.deepEqual((await profile(1)).report,{...stats,approved:false,revision:2});
    await edit('restore',original,swapped);
    assert.deepEqual((await review()).map(r=>r.team_no),[2,1,1,3]);
  });

  await run('a manager assignment survives edits and absent players stay outside reviews',async()=>{
    await assign(1,3);
    await call('league_save_report',id(1),null,true,game,stats,0);
    await call('admin_set_attendance',game,id(3),'absent');
    await edit('edit',original,swapped);
    const list=await review();
    assert.deepEqual(list.map(r=>[r.player_id,r.team_no]),[[id(1),3],[id(2),1],[id(4),3]]);
    assert.deepEqual((await profile(1)).report,{...stats,approved:true,revision:1});
    assert.equal((await profile(3)).state,'absent');
    await call('admin_set_attendance',game,id(3),'present');
    assert.equal((await profile(3)).team_no,1);
  });

  await run('a roster change unassigns a removed automatic player but keeps a manual substitute',async()=>{
    await call('league_save_report',id(4),null,true,game,stats,0);
    await edit('clear',original,null);
    await db.exec('reset role');
    const reduced=teams([[1],[2],[3]]);
    await db.query('update games set max_players=3,teams=$2 where id=$1',[game,JSON.stringify(reduced)]);
    await db.exec('set local role authenticated');
    const substitute=await profile(4);
    assert.equal(substitute.state,'present');
    assert.equal(substitute.place,1);
    assert.equal(substitute.team_no,null);
    assert.deepEqual(substitute.report,{...stats,approved:false,revision:2});
    await assign(4,2);
    await edit('edit',reduced,teams([[2],[1],[3]]));
    assert.equal((await profile(4)).team_no,2);
  });
});
