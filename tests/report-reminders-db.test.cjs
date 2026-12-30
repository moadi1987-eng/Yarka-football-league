const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const fs=require('node:fs');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const phone=n=>'050'+String(n).padStart(7,'0');
const browser=n=>({endpoint:'https://fcm.googleapis.com/fcm/send/test'+n,
  keys:{auth:'A'.repeat(22),p256dh:'B'.repeat(87)}});
const sql=name=>fs.readFileSync('supabase/migrations/'+name+'.sql','utf8');

async function setup(db){
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    alter default privileges grant all on tables to authenticated,anon;
    alter default privileges grant all on functions to authenticated,anon;
    set time zone 'Pacific/Honolulu';
    create schema net;
    create table net.calls(payload jsonb);
    create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int)
    returns bigint language plpgsql as $$
    begin
      if current_setting('test.network',true)='offline' then raise exception 'simulated outage'; end if;
      insert into net.calls values(body);return 1;
    end $$;
    create schema cron;
    create table cron.jobs(name text,schedule text,command text);
    create function cron.schedule(text,text,text) returns bigint language sql as $$
      insert into cron.jobs values($1,$2,$3);select 1::bigint
    $$;
    create function yfl_norm_phone(text) returns text language sql as $$select regexp_replace($1,'[^0-9]','','g')$$;
    create table league_rating_admins(user_id uuid primary key);
    create schema auth;
    create function auth.uid() returns uuid language sql as $$select null::uuid$$;
    create table admin_alerts(id uuid primary key,owner_id uuid,kind text,game_id uuid,player_id uuid,
      activity_player_id uuid,read_at timestamptz);
    create table admin_push_tokens(token uuid primary key,created_at timestamptz default now(),alert_id uuid);
    create table admin_push_devices(endpoint text primary key,owner_id uuid,subscription jsonb);
    create table games(id uuid primary key,game_date date,start_time text,end_time text,opens_at timestamptz,
      status text default 'closed',max_players int default 18,cancelled boolean default false,series_paused boolean default false);
    create table players(id uuid primary key,full_name text,phone text unique,status text);
    create table game_signups(game_id uuid,player_id uuid,queue_no bigint generated always as identity,
      primary key(game_id,player_id));
    create table league_attendance(game_id uuid,player_id uuid,status text,primary key(game_id,player_id));
    create table league_match_reports(game_id uuid,player_id uuid,approved boolean,primary key(game_id,player_id));
    create function league_checkin_due(g public.games,p_kind text) returns boolean language sql as $$select true$$;
    insert into games(id) values('${id(100)}');
    insert into players select ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,
      'Player '||i,'050'||lpad(i::text,7,'0'),'approved' from generate_series(1,26) i;
    insert into game_signups(game_id,player_id) select '${id(100)}',id from players where id<='${id(25)}' order by id;
  `);
  // Run the real opening reminder, roster, identity, reporting-window and claim paths.
  const part=async(name,start,stop)=>{
    const src=sql(name),a=src.indexOf(start),b=src.indexOf(stop,a);
    assert.ok(a>=0 && b>a,name);
    await db.exec(src.slice(a,b));
  };
  await db.exec(sql('20261220082000_game_reminders'));
  const bench='20261222130000_bench_promotions',four='20261222170000_four_teams';
  await part(bench,'create table public.league_bench_queue','alter table public.admin_alerts');
  await part(bench,'create function public.league_bench_live','create function public.league_my_promotion');
  await part(four,'create function public.league_match_capacity','-- The bench trigger');
  await part(four,'create or replace function public.league_attendance_roster','create or replace function public.league_next_match');
  await part('20261225110000_kickoff_reports','create or replace function public.league_report_window','-- Reading a profile');
  await part('20261226100000_attendance_alerts','create or replace function public.admin_push_claim','select cron.schedule');
  await db.exec(sql('20261231004000_report_reminders'));
}

test('automatic reminders for player reports',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await setup(db);
  const game=id(100);
  const rows=async(stmt,args=[])=>(await db.query(stmt,args)).rows;
  const rpc=async(name,...args)=>(await rows('select '+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as result',args))[0].result;
  const role=(name='postgres')=>db.exec('reset role;set role '+name);
  const subscribe=(player,device=player)=>rpc('league_report_subscribe',phone(player),browser(device));
  const enabled=(player,device=player)=>rpc('league_report_subscribed',phone(player),browser(device).endpoint);
  const cancel=(player,device=player)=>rpc('league_report_unsubscribe',phone(player),browser(device).endpoint);
  const clock=(minutes,fixture=game)=>rows(`
    update games set game_date=(finish-interval '2 hours')::date,
      start_time=(finish-interval '2 hours')::time::text,end_time=finish::time::text
    from (select (statement_timestamp() at time zone 'Asia/Jerusalem')-make_interval(mins=>$1) as finish) d
    where id=$2`,[minutes,fixture]);
  const old=()=>db.exec("update league_report_devices set enabled_at=statement_timestamp()-interval '4 days'");
  const dispatch=()=>rpc('league_dispatch_report_reminders');
  const calls=async()=>(await rows('select payload from net.calls')).map(({payload})=>{
    assert.deepEqual(Object.keys(payload),['token']);return payload.token;
  });
  const claim=token=>rows('select * from admin_push_claim($1)',[token]);
  const check=(name,fn)=>t.test(name,async()=>{
    await db.exec('begin');
    try {await clock(2);await fn();}finally{await db.exec('rollback');}
  });
  assert.deepEqual(await rows("select schedule from cron.jobs where name='yarka-report-reminders'"),[{schedule:'* * * * *'}]);
  assert.deepEqual(await calls(),[]);

  await check('consent is per endpoint and confirmed player, and does not notify for matches already finished',async()=>{
    await role('anon');
    await rpc('league_report_subscribe','050-000-0001',{...browser(1),phone:'ignored'});
    assert.equal(await enabled(1),true);
    assert.equal(await enabled(2,1),false);
    await cancel(2,1);assert.equal(await enabled(1),true);
    await role();
    assert.deepEqual((await rows('select subscription from league_report_devices'))[0].subscription,browser(1));
    await dispatch();assert.deepEqual(await calls(),[]);
    await old();await role('authenticated');await subscribe(2,1);
    assert.equal(await enabled(2,1),true);assert.equal(await enabled(1),false);
    await role();await dispatch();assert.deepEqual(await calls(),[]);
    await old();await dispatch();const [token]=await calls();assert.ok(token);
    await cancel(2,1);assert.deepEqual(await claim(token),[]);
    assert.equal(await rpc('league_reminders_active',browser(1).endpoint),false);
  });

  await check('only active roster and checked-in substitutes without a submitted report are contacted',async()=>{
    for(const player of [1,2,3,4,5,6,20,21,24,26])await subscribe(player);
    await old();
    await db.exec(`
      insert into league_attendance values ('${game}','${id(2)}','absent'),('${game}','${id(3)}','present'),
        ('${game}','${id(21)}','present');
      insert into league_match_reports values ('${game}','${id(4)}',true),('${game}','${id(5)}',false);
      update players set status='blocked' where id='${id(6)}';
    `);
    await dispatch();await dispatch();
    const tickets=await calls();assert.equal(tickets.length,3);
    await role('service_role');
    const delivered=[];
    for(const token of tickets){
      const [row]=await claim(token);
      assert.deepEqual(Object.keys(row).sort(),['id','kind','subscription']);
      assert.equal(row.id,game);assert.equal(row.kind,'report');
      delivered.push(row.subscription.endpoint);
      assert.deepEqual(await claim(token),[]);
    }
    assert.deepEqual(delivered.sort(),[1,3,21].map(n=>browser(n).endpoint).sort());
    await role();await dispatch();assert.deepEqual(await calls(),tickets);
    await db.exec('update games set max_players=24');await dispatch();
    assert.equal((await calls()).length,5);
  });

  await check('each device gets one reminder per game, and changing a game after delivery cannot replay it',async()=>{
    await subscribe(1);await subscribe(1,2);await old();await subscribe(1);
    await dispatch();const first=await calls();assert.equal(first.length,2);
    for(const token of first)assert.equal((await claim(token)).length,1);
    await clock(3);await dispatch();assert.deepEqual(await calls(),first);
    await db.exec(`insert into games(id) values('${id(101)}');
      insert into game_signups(game_id,player_id) values('${id(101)}','${id(1)}')`);
    await clock(1,id(101));await dispatch();assert.equal((await calls()).length,4);
  });

  await check('Israel time includes overnight games and excludes expired or unfinished fixtures',async()=>{
    await subscribe(1);await old();
    await clock(-1);await dispatch();await clock(1441);await dispatch();
    assert.deepEqual(await calls(),[]);
    await db.exec(`update games set game_date=(statement_timestamp() at time zone 'Asia/Jerusalem')::date-1,
      start_time='23:59:59.999999',end_time=(statement_timestamp() at time zone 'Asia/Jerusalem')::time::text`);
    await dispatch();assert.equal((await calls()).length,1);
  });

  for(const [reason,statement] of Object.entries({
    cancellation:'update games set cancelled=true',
    pause:'update games set series_paused=true',
    withdrawal:'delete from game_signups',
    absence:`insert into league_attendance values('${game}','${id(1)}','absent')`,
    report:`insert into league_match_reports values('${game}','${id(1)}',false)`,
    blocked:"update players set status='blocked'"
  })){
    await check(reason+' between queue and claim suppresses delivery',async()=>{
      await subscribe(1);await old();await dispatch();const [token]=await calls();assert.ok(token);
      await db.exec(statement);assert.deepEqual(await claim(token),[]);
      await dispatch();assert.deepEqual(await calls(),[token]);
    });
  }

  await check('rescheduling, expiry and failed enqueue preserve single use',async()=>{
    await subscribe(1);await old();await db.exec("set test.network='offline'");await dispatch();
    assert.deepEqual(await calls(),[]);
    await db.exec("set test.network='online'");await dispatch();const [token]=await calls();assert.ok(token);
    await clock(-2);assert.deepEqual(await claim(token),[]);
    await clock(1);await dispatch();const [,next]=await calls();assert.ok(next);
    assert.deepEqual(await claim(token),[]);
    await db.exec("update league_report_pushes set queued_at=statement_timestamp()-interval '3 minutes'");
    assert.deepEqual(await claim(next),[]);await dispatch();
    const [,,fresh]=await calls();assert.ok(fresh);
    await clock(1441);assert.deepEqual(await claim(fresh),[]);await dispatch();
    assert.deepEqual(await rows('select * from league_report_pushes'),[]);
  });

  await check('shared endpoints, previous push types and service expiry stay independent',async()=>{
    const device=browser(1);
    await subscribe(1);assert.equal(await rpc('league_reminders_active',device.endpoint),true);
    await db.exec(`
      update games set status='open',game_date=(statement_timestamp() at time zone 'Asia/Jerusalem')::date+1;
      insert into admin_alerts(id,owner_id,kind) values('${id(71)}','${id(91)}','member');
      insert into admin_push_devices values('${device.endpoint}','${id(91)}','${JSON.stringify(device)}');
      insert into admin_push_tokens(token,alert_id) values('${id(51)}','${id(71)}');
      insert into league_game_reminders values('${game}','${device.endpoint}','${JSON.stringify(device)}','${id(52)}',now());
      insert into league_promotions(id,game_id,player_id) values('${id(72)}','${game}','${id(1)}');
      insert into league_bench_devices values('${game}','${id(1)}','${device.endpoint}','${JSON.stringify(device)}','${id(53)}',now());
    `);
    await cancel(1);assert.equal(await rpc('league_reminders_active',device.endpoint),true);
    await subscribe(1);await role('service_role');
    for(const [n,kind] of [[51,'member'],[52,'reminder'],[53,'bench']]){
      assert.equal((await claim(id(n)))[0].kind,kind);
      assert.deepEqual(await claim(id(n)),[]);
    }
    await rpc('admin_push_expire',device.endpoint);await role();
    assert.equal(await enabled(1),false);assert.deepEqual(await rows('select * from admin_push_devices'),[]);
    assert.equal(await rpc('league_reminders_active',device.endpoint),false);
  });

  for(const name of ['anon','authenticated']){
    await check(name+' can opt in but cannot read devices or dispatch or claim notifications',async()=>{
      await role(name);await subscribe(1);assert.equal(await enabled(1),true);
      for(const stmt of ['select * from league_report_devices','select * from league_report_pushes',
        'select * from league_report_due','select league_dispatch_report_reminders()','select * from admin_push_claim(null)',
        'select * from league_push_claim_base(null)','select admin_push_expire(null)']){
        await db.exec('savepoint denied');
        await assert.rejects(rows(stmt),{code:'42501'});
        await db.exec('rollback to denied');
      }
    });
  }
  await check('unknown players and malformed device keys are rejected',async()=>{
    await db.exec("update players set status='pending'");await role('anon');
    await db.exec('savepoint pending');await assert.rejects(subscribe(1),{code:'42501'});
    await db.exec('rollback to pending');await role();await db.exec("update players set status='approved'");
    await role('anon');
    for(const data of [{}, {...browser(1),endpoint:'https://example.com'}, {...browser(1),keys:{}}]){
      await db.exec('savepoint malformed');
      await assert.rejects(rpc('league_report_subscribe',phone(1),data),{code:'22023'});
      await db.exec('rollback to malformed');
    }
  });
});
