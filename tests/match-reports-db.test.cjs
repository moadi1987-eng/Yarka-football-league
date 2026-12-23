const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const id = n => '20000000-0000-4000-8000-' + String(n).padStart(12,'0');
const migration = name => fs.readFileSync('supabase/migrations/' + name + '.sql','utf8');

test('per-game reports in private player history', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const rows = async (sql,args=[]) => (await db.query(sql,args)).rows;
  const rpc = async (fn,...args) => (await rows('select ' + fn + '(' + args.map((_,i)=>'$'+(i+1)).join(',') + ') as v',args))[0].v;
  const manager = id(99), past = id(10), future = id(11), previous = id(12);
  const player = id(1), sub = id(2), phone = '0501111111';
  const stats = {goals:0,assists:2,saves:11,wins:3};
  const denied = {code:'42501'}, invalid = {code:'22023'}, stale = {code:'40001'};
  const role = (user='') => db.exec(`reset role;set request.jwt.claim.sub='${user}';set role ${user?'authenticated':'anon'}`);
  const mark = (game,who,status) => rpc('admin_set_attendance',game,who,status);
  const profile = () => rpc('league_profile',player,phone,false);
  const entry = (profile,game=past) => profile.history.find(h=>h.game_id===game);
  const save = (data,revision,game=past) => rpc('league_save_report',player,phone,false,game,data,revision);
  const review = (data,revision,who=player) => rpc('league_save_report',who,null,true,past,data,revision);
  await db.exec(`
    create role anon; create role authenticated; create role unrelated;
    create schema auth;
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table auth.users(id uuid primary key,email_confirmed_at timestamptz,deleted_at timestamptz,is_anonymous boolean);
    insert into auth.users values ('${manager}',now(),null,false);
    create function yfl_norm_phone(text) returns text language sql as $$select regexp_replace($1,'[^0-9]','','g')$$;
    create table players(id uuid primary key,full_name text,phone text unique,status text,created_at timestamptz default now(),
      approved_at timestamptz,birth_year int,age_years int,age_recorded_on date,strong_foot text,pos text);
    create table player_ratings(rater_id uuid,target_id uuid,score int,updated_at timestamptz,primary key(rater_id,target_id));
    create function player_rate(text,uuid,integer) returns json language sql as $$select null::json$$;
    create function player_my_ratings(text) returns table(target_id uuid,score integer) language sql as $$select null::uuid,0$$;
    create table games(id uuid primary key,game_date date,start_time text default '20:00',end_time text default '22:00',
      field text,max_players int default 1,cancelled boolean default false,series_paused boolean default false,teams jsonb);
    create table game_signups(game_id uuid references games on delete cascade,player_id uuid references players on delete cascade,
      queue_no bigint generated always as identity,primary key(game_id,player_id));
    create table league_declines(game_id uuid,player_id uuid,primary key(game_id,player_id));
    insert into players(id,full_name,phone,status) values
      ('${player}','First','${phone}','approved'),('${sub}','Sub','0502222222','approved');
    insert into games(id,game_date) values ('${past}','2020-01-03'),('${previous}','2020-01-01'),('${future}','2099-01-02');
    insert into game_signups(game_id,player_id) values ('${past}','${player}'),('${past}','${sub}'),
      ('${previous}','${player}'),('${future}','${player}');
    set time zone 'Pacific/Honolulu';
    alter default privileges grant all on tables to anon,authenticated;
    alter default privileges grant all on functions to anon,authenticated;
  `);
  for(const name of ['20261219220000_half_star_ratings','20261220080000_attendance','20261220081000_private_profile',
    '20261220090000_phone_only_players','20261221170000_match_reports']) await db.exec(migration(name));

  await t.test('roles, profile access, active game, kickoff and actual attendance are enforced',async()=>{
    assert.equal((await rows("select relrowsecurity from pg_class where relname='league_match_reports'"))[0].relrowsecurity,true);
    for(const user of ['',id(8),manager]){
      await role(user);
      for (const table of ['league_match_reports','league_eligible_reports']) {
        await assert.rejects(rows('select * from '+table),denied);
        assert.equal((await rows("select has_table_privilege($1,'DELETE') as allowed",[table]))[0].allowed,false);
      }
      await assert.rejects(rows('delete from league_match_reports'),denied);
      await assert.rejects(rpc('league_player_history',player),denied);
      if(user!==manager)await assert.rejects(review(stats,0),denied);
    }
    await db.exec('reset role; set role unrelated');
    await assert.rejects(save(stats,0),denied);
    await role();
    await assert.rejects(rpc('league_save_report',sub,phone,false,past,stats,0),denied);
    await assert.rejects(rpc('league_save_report',player,phone,null,past,stats,0),denied);
    await assert.rejects(save(stats,0),invalid);
    await assert.rejects(save(stats,0,future),invalid);
    const p = await profile();
    assert.equal(p.history.length,3);
    assert.ok(p.history.every(h=>h.can_report===false && h.report===null));
    await role(manager);
    await mark(past,player,'absent');
    await assert.rejects(review(stats,0),invalid);
    await mark(past,player,'present');
    await mark(past,sub,'present');
    await mark(previous,player,'present');
    await role();
    assert.equal(entry(await profile()).can_report,true);
  });

  await t.test('requires all four integers and refuses client-supplied approval or revision',async()=>{
    for (const value of [-1,100,3.2,'1',true,null,[],{}]) {
      for(const field of Object.keys(stats))await assert.rejects(save({...stats,[field]:value},0),invalid);
    }
    for(const bad of [null,{},[stats],{goals:1},{...stats,approved:true},{...stats,revision:23}])
      await assert.rejects(save(bad,0),invalid);
    for(const revision of [null,-1])await assert.rejects(save(stats,revision),invalid);
    await assert.rejects(save(stats,1),stale);
  });

  await t.test('one report per game, manager approval and safe edits across devices',async()=>{
    const created = await save(stats,0);
    assert.ok(!('rating' in created));
    assert.deepEqual(entry(created).report,{...stats,approved:false,revision:1});
    assert.equal(entry(created,previous).report,null);
    await assert.rejects(save(stats,0),stale);
    await role(manager);
    const approved = await review(stats,1);
    assert.deepEqual(entry(approved).report,{...stats,approved:true,revision:2});
    assert.ok('rating' in approved);
    const bench = entry(await review({...stats,saves:99},0,sub));
    assert.equal(bench.place,1);
    assert.equal(bench.can_report,true);
    assert.equal(bench.report.saves,99);
    assert.equal(bench.report.approved,true);
    await role();
    await assert.rejects(save({...stats,wins:4},1),stale);
    assert.deepEqual(entry(await save(stats,2)).report,entry(approved).report);
    const edited = await save({...stats,wins:4},2);
    assert.deepEqual(entry(edited).report,{...stats,wins:4,approved:false,revision:3});
    const two = await save({...stats,wins:6},0,previous);
    assert.equal(entry(two,previous).report.wins,6);
    assert.equal(entry(two).report.wins,4);
    await role(manager);
    await assert.rejects(review(stats,2),stale);
    assert.deepEqual(entry(await review(stats,3)).report,{...stats,approved:true,revision:4});
    await db.exec('reset role');
    assert.equal((await rows('select * from league_match_reports')).length,3);
  });

  await t.test('only active participants contribute and corrected attendance invalidates approval',async()=>{
    const eligible = async () => {
      await db.exec('reset role');
      return rows('select player_id from league_eligible_reports where approved order by player_id');
    };
    assert.deepEqual(await eligible(),[{player_id:player},{player_id:sub}]);
    for(const flag of ['cancelled','series_paused']){
      await db.exec(`update games set ${flag}=true where id='${past}'`);
      await role();
      await assert.rejects(save(stats,4),invalid);
      assert.equal(entry(await profile()),undefined);
      assert.deepEqual(await eligible(),[]);
      await db.exec(`update games set ${flag}=false where id='${past}'`);
    }
    await db.exec(`update players set status='blocked' where id='${player}'`);
    await role();
    await assert.rejects(save(stats,4),denied);
    assert.deepEqual(await eligible(),[{player_id:sub}]);
    await db.exec(`update players set status='approved' where id='${player}'`);
    for(const status of ['absent',null]){
      await role(manager);
      const before = entry(await profile()).report;
      await mark(past,player,status);
      const hidden = entry(await profile());
      assert.equal(hidden.can_report,false);
      assert.equal(hidden.report,null);
      assert.deepEqual(await eligible(),[{player_id:sub}]);
      await role(manager);
      await mark(past,player,'present');
      const restored = entry(await profile()).report;
      assert.equal(restored.approved,false);
      assert.equal(restored.revision,before.revision+1);
      await assert.rejects(review(stats,before.revision),stale);
      await review(stats,restored.revision);
    }
    await db.exec(`reset role;delete from game_signups where player_id='${player}' and game_id='${past}'`);
    assert.deepEqual(await eligible(),[{player_id:sub}]);
    assert.equal((await rows('select * from league_match_reports')).length,2);
  });

  await t.test('the player reporting window runs for 24 hours after the final whistle',async t=>{
    const live=id(20), played=id(21), expired=id(22);
    const benchSave=(data,revision)=>rpc('league_save_report',sub,'0502222222',false,played,data,revision);
    const approve=(data,revision)=>rpc('league_save_report',player,null,true,played,data,revision);
    const closed={code:'P2402'};
    await db.exec('reset role');
    await db.exec(migration('20261221171000_report_impact'));
    await db.exec(migration('20261223090000_report_window'));

    await t.test('exact boundaries, overnight fixtures and missing end times use the Israeli match date',async()=>{
      // Use Israel as the session timezone here so a calendar day would differ
      // from 24 elapsed hours on each side of the two clock changes.
      await db.exec(`
        set time zone 'Asia/Jerusalem';
        insert into games(id,game_date,start_time,end_time) values
          ('${id(30)}','2026-03-26','20:00','22:00'),
          ('${id(31)}','2026-10-24','08:00','10:00'),
          ('${id(32)}','2026-12-23','23:00','01:00'),
          ('${id(33)}','2026-12-23','20:00',null);
      `);
      const windows=await rows(`
        with periods as (select id,league_report_window(g) w from games g where g.id >= $1)
        select to_char(lower(w) at time zone 'UTC','YYYY-MM-DD HH24:MI') as opens,
          to_char(upper(w) at time zone 'UTC','YYYY-MM-DD HH24:MI') as closes,
          array[w @> (lower(w)-interval '1 microsecond'), w @> lower(w),
                w @> (upper(w)-interval '1 microsecond'), w @> upper(w)] as boundaries
        from periods order by id
      `,[id(30)]);
      assert.deepEqual(windows.map(w=>[w.opens,w.closes]),[
        ['2026-03-26 20:00','2026-03-27 20:00'],
        ['2026-10-24 07:00','2026-10-25 07:00'],
        ['2026-12-23 23:00','2026-12-24 23:00'],
        ['2026-12-23 22:00','2026-12-24 22:00']
      ]);
      for(const w of windows)assert.deepEqual(w.boundaries,[false,true,true,false]);
      await db.exec("set time zone 'Pacific/Honolulu'");
    });

    await db.exec(`
      reset role;
      with fixtures(id,finish) as (values ('${live}'::uuid,interval '2 hours'),
        ('${played}'::uuid,interval '-2 hours'),('${expired}'::uuid,interval '-26 hours')),
      local_times as (select id,(statement_timestamp() at time zone 'Asia/Jerusalem')+finish as ends from fixtures)
      insert into games(id,game_date,start_time,end_time)
        select id,(ends-interval '4 hours')::date,to_char(ends-interval '4 hours','HH24:MI'),
               to_char(ends,'HH24:MI') from local_times;
      insert into game_signups(game_id,player_id) values ('${live}','${player}'),('${played}','${player}'),
        ('${played}','${sub}'),('${expired}','${player}');
    `);

    await t.test('kickoff alone is too early and late attendance does not restart the clock',async()=>{
      await role(manager);
      for(const game of [live,expired])await mark(game,player,'present');
      await role();
      const p=await profile();
      const before=entry(p,live), late=entry(p,expired);
      assert.equal(before.started,true);
      assert.equal(before.can_report,false);
      assert.ok(Date.parse(before.report_server_now)<Date.parse(before.report_opens_at));
      assert.equal(late.can_report,false);
      assert.ok(Date.parse(late.report_server_now)>=Date.parse(late.report_closes_at));
      await assert.rejects(save(stats,0,live),{code:'P2401'});
      await assert.rejects(save(stats,0,expired),closed);
      await assert.rejects(save(stats,0,played),invalid);
      await assert.rejects(rpc('league_save_report',player,null,true,expired,stats,0),denied);
      for(const user of ['',id(8),manager]){
        await role(user);
        const [access]=await rows("select has_function_privilege('league_report_window(games)','EXECUTE') as allowed");
        assert.equal(access.allowed,false);
      }
    });

    await t.test('present players and substitutes can enter and revise a report while open',async()=>{
      await role(manager);
      await mark(played,player,'present');
      await mark(played,sub,'present');
      await rpc('admin_rate_player',player,3);
      await role();
      const current=entry(await profile(),played);
      assert.equal(current.can_report,true);
      const starts=Date.parse(current.report_opens_at), ends=Date.parse(current.report_closes_at);
      const server=Date.parse(current.report_server_now);
      assert.equal(ends-starts,86400000);
      assert.ok(starts<=server && server<ends);
      await assert.rejects(rpc('league_save_report',sub,phone,false,played,stats,0),denied);
      const bench=entry(await benchSave(stats,0),played);
      assert.equal(bench.place,1);
      assert.equal(bench.can_report,true);
      assert.equal(bench.report.approved,false);
      await save(stats,0,played);
      const edited=entry(await save({...stats,wins:4},1,played),played);
      assert.deepEqual(edited.report,{...stats,wins:4,approved:false,revision:2});
      await assert.rejects(save(stats,1,played),stale);
    });

    await t.test('expiry preserves pending reports, manager review and the approved rating bonus',async()=>{
      // Move the match back instead of waiting for client clocks or a scheduler.
      await db.exec(`reset role;update games set game_date=game_date-2 where id='${played}'`);
      await role();
      const pending=entry(await profile(),played);
      assert.equal(pending.can_report,false);
      assert.equal(pending.state,'present');
      assert.deepEqual(pending.report,{...stats,wins:4,approved:false,revision:2});
      await assert.rejects(save(stats,2,played),closed);
      await assert.rejects(benchSave({...stats,goals:1},1),closed);
      await role(id(8));
      await assert.rejects(approve(stats,2),denied);
      await role(manager);
      await assert.rejects(save(stats,2,played),closed);
      const queue=await rows('select player_id from admin_pending_match_reports() where game_id=$1 order by player_id',[played]);
      assert.deepEqual(queue,[{player_id:player},{player_id:sub}]);
      await assert.rejects(approve(stats,1),stale);
      const reviewed=await approve({...stats,wins:4},2);
      assert.equal(Number(reviewed.rating),3.1);
      assert.equal(entry(reviewed,played).report.approved,true);
      const corrected=entry(await approve(stats,3),played);
      assert.deepEqual(corrected.report,{...stats,approved:true,revision:4});
      await role();
      await assert.rejects(save({...stats,wins:7},4,played),closed);
      const persisted=entry(await profile(),played);
      assert.equal(persisted.can_report,false);
      assert.deepEqual(persisted.report,corrected.report);
    });
  });
});
