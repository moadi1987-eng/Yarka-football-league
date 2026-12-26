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

  await t.test('team wins are compared by actual attendance, match and team',async t=>{
    const game=id(40), four=id(41), undrawn=id(21);
    const unassigned={code:'P2502'};
    const contact=n=>n===1?phone:n===2?'0502222222':'052'+String(n).padStart(7,'0');
    const submit=(n,data,revision=0,match=game)=>rpc('league_save_report',id(n),contact(n),false,match,data,revision);
    const approve=(n,data,revision,match=game)=>rpc('league_save_report',id(n),null,true,match,data,revision);
    const list=(match=game)=>rows('select * from admin_match_win_review() where game_id=$1 order by player_id',[match]);
    const move=(n,team,snapshot,match=game)=>rpc('admin_set_played_team',match,id(n),team,snapshot);
    const lineup=groups=>groups.map((group,i)=>({name:'Team '+(i+1),players:group.map(n=>({id:id(n)}))}));

    // This reduced fixture lacks the old lineup trigger that four_teams replaces.
    await db.exec('reset role; alter table games add column status text, add column opens_at timestamptz');
    await db.exec(migration('20261222170000_four_teams').replace('drop trigger league_validate_teams',
      'drop trigger if exists league_validate_teams'));
    await db.exec(`
      insert into players(id,full_name,phone,status) select
        ('20000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'Player '||n,'052'||lpad(n::text,7,'0'),'approved'
        from generate_series(3,8) n;
      with fixtures(id,cap) as (values ('${game}'::uuid,6),('${four}'::uuid,24)),
      times as (select (statement_timestamp() at time zone 'Asia/Jerusalem')-interval '4 hours' as kickoff)
      insert into games(id,game_date,start_time,end_time,max_players)
        select id,kickoff::date,to_char(kickoff,'HH24:MI'),to_char(kickoff+interval '2 hours','HH24:MI'),cap
        from fixtures cross join times;
      insert into game_signups(game_id,player_id)
        select g.id,p.id from games g cross join players p where g.id in ('${game}','${four}') order by g.id,p.id;
    `);
    await rows('update games set teams=$1 where id=$2',[JSON.stringify(lineup([[1,2],[3,4],[5,6]])),game]);
    await role(manager);
    // Check backfill, attendance after publication and publication after attendance.
    for(const n of [1,2,3])await mark(game,id(n),'present');
    await mark(game,id(4),'absent');
    await db.exec('reset role');
    await db.exec(migration('20261223100000_team_wins'));
    await role(manager);
    for(const n of [5,6,7])await mark(game,id(n),'present');
    for(const n of [1,2,3])await mark(four,id(n),'present');
    await db.exec('reset role');
    await rows('update games set teams=$1 where id=$2',[JSON.stringify(lineup([[3,4],[5,6],[7,8],[1,2]])),four]);
    await role(manager);

    await t.test('only managers may inspect or correct the comparison',async()=>{
      const initial=await list(), snapshot=initial[0].snapshot;
      assert.ok(typeof snapshot==='string' && snapshot.length);
      assert.ok(initial.every(r=>r.team_count===3 && r.snapshot===snapshot && r.conflict===false && r.team_wins===null));
      assert.deepEqual(initial.map(r=>[r.player_id,r.team_no]),[
        [player,1],[sub,1],[id(3),2],[id(5),3],[id(6),3],[id(7),null]
      ]);
      for(const user of ['',id(8)]){
        await role(user);
        for(const view of ['league_team_results','league_win_rows'])await assert.rejects(rows('select * from '+view),denied);
        await assert.rejects(list(),denied);
        await assert.rejects(move(7,1,snapshot),denied);
      }
      await role(manager);
      for(const team of [null,0,4])await assert.rejects(move(7,team,snapshot),invalid);
      for(const n of [4,8])await assert.rejects(move(n,1,snapshot),invalid);
      assert.deepEqual(await list(),initial);
    });

    await t.test('missing reports are distinct from zero wins and other teams may have different scores',async()=>{
      await role();
      await submit(1,stats);
      await submit(3,{...stats,wins:0});
      await submit(7,{...stats,wins:5});
      await assert.rejects(submit(4,stats),invalid);
      await assert.rejects(submit(8,stats),invalid);
      await role(manager);
      const roster=await list(), missing=roster[1];
      assert.deepEqual(roster.map(r=>r.team_wins),[3,3,0,null,null,null]);
      for(const key of ['goals','assists','saves','wins','revision','approved'])assert.equal(missing[key],null);
      assert.ok(roster.every(r=>r.conflict===false && r.approved_wins===null));
      await approve(1,stats,1);
      await approve(3,{...stats,wins:0},1);
      await assert.rejects(approve(7,{...stats,wins:5},1),unassigned);
    });

    await t.test('lowest submitted wins are compared immediately but only approved wins count in history',async()=>{
      const before=(await list())[0].snapshot;
      await role();
      const other={goals:4,assists:0,saves:1,wins:0};
      await submit(2,other);
      assert.equal(entry(await profile(),game).team_wins,3);
      await role(manager);
      const roster=await list();
      assert.deepEqual(roster.filter(r=>r.conflict).map(r=>[r.player_id,r.wins,r.approved,r.team_wins,r.approved_wins]),
        [[player,3,true,0,3],[sub,0,false,0,3]]);
      await assert.rejects(move(7,1,before),stale);
      await move(7,1,roster[0].snapshot);
      await assert.rejects(move(7,2,roster[0].snapshot),stale);
      await mark(game,id(7),'present');
      await approve(2,other,1);
      const result=await list();
      assert.deepEqual(result.filter(r=>r.team_no===1).map(r=>[
        r.player_id,r.team_wins,r.approved_wins,r.goals,r.assists,r.saves,r.wins,r.approved
      ]),[
        [player,0,0,0,2,11,3,true],[sub,0,0,4,0,1,0,true],[id(7),0,0,0,2,11,5,false]
      ]);
      assert.deepEqual([result[2].team_wins,result[2].approved_wins,result[2].conflict],[0,0,false]);
      await assert.rejects(approve(2,other,1),stale);
      await role();
      const first=entry(await profile(),game);
      assert.deepEqual([first.team,first.team_no,first.team_wins],['Team 1',1,0]);
      assert.deepEqual(first.report,{...stats,approved:true,revision:2});
      const edited=entry(await submit(2,{...other,wins:4},result[1].revision),game);
      assert.equal(edited.report.approved,false);
      assert.equal(entry(await profile(),game).team_wins,3);
      await role(manager);
      await approve(2,{...other,wins:4},edited.report.revision);
      assert.ok((await list()).filter(r=>r.team_no===1).every(r=>r.team_wins===3 && r.approved_wins===3));
    });

    await t.test('the fourth team is independent even when the same players played on the same date',async()=>{
      await role();
      await submit(1,{...stats,wins:2},0,four);
      await submit(2,{...stats,wins:1},0,four);
      await role(manager);
      const before=await list(), roster=await list(four);
      assert.deepEqual(roster.map(r=>[r.team_count,r.team_no,r.conflict]),[[4,4,true],[4,4,true],[4,1,false]]);
      await approve(1,{...stats,wins:2},1,four);
      await approve(2,{...stats,wins:1},1,four);
      assert.deepEqual((await list(four)).map(r=>[r.team_wins,r.wins,r.approved_wins]),
        [[1,2,1],[1,1,1],[null,null,null]]);
      assert.deepEqual(await list(),before);
    });

    await t.test('the rating bonus follows the lowest approved wins and attendance corrections',async()=>{
      const high={goals:0,assists:0,saves:0,wins:4}, low={...high,wins:1};
      const rating=async()=>Number((await rpc('league_profile',id(5),null,true)).rating);
      await role(manager);
      await rpc('admin_rate_player',id(5),3);
      await approve(5,high,0);
      await role();
      await submit(6,low);
      await role(manager);
      assert.equal(await rating(),3.04);
      await approve(6,low,1);
      assert.equal(await rating(),3.01);
      await mark(game,id(6),'absent');
      assert.equal(await rating(),3.04);
      assert.equal((await list()).find(r=>r.player_id===id(6)),undefined);
      await mark(game,id(6),'present');
      assert.equal(await rating(),3.04);
    });

    await t.test('correcting the team of an approved player requires a fresh review',async()=>{
      await role(manager);
      const before=await list();
      await move(3,3,before[0].snapshot);
      const moved=(await list())[2];
      assert.equal(moved.team_no,3);
      assert.equal(moved.approved,false);
      assert.ok(moved.revision>before[2].revision);
      await assert.rejects(approve(3,{...stats,wins:0},before[2].revision),stale);
      const corrected=entry(await approve(3,{...stats,wins:0},moved.revision),game);
      assert.deepEqual([corrected.team,corrected.team_no,corrected.team_wins],['Team 3',3,0]);
      assert.equal((await list()).find(r=>r.player_id===id(5)).approved_wins,0);
      await db.exec('reset role');
      const [saved]=await rows('select teams from games where id=$1',[game]);
      assert.deepEqual(saved.teams,lineup([[1,2],[3,4],[5,6]]));
    });

    await t.test('an expired game without a published lineup can still be assigned and reviewed',async()=>{
      await role(manager);
      const original=await list(undrawn);
      assert.deepEqual(original.map(r=>[r.team_no,r.wins,r.approved]),[[null,3,true],[null,3,false]]);
      await assert.rejects(approve(2,stats,original[1].revision,undrawn),unassigned);
      await move(2,2,original[0].snapshot,undrawn);
      const [,assigned]=await list(undrawn);
      await approve(2,stats,assigned.revision,undrawn);
      await role();
      await assert.rejects(submit(2,stats,assigned.revision+1,undrawn),{code:'P2402'});
    });

    await t.test('late publication refreshes missing assignments without rewriting the teams already played',async()=>{
      await role(manager);
      await mark(four,id(5),'present');
      const before=await list(four);
      await db.exec('reset role');
      await rows('update games set teams=null where id=$1',[four]);
      await role(manager);
      assert.deepEqual(await list(four),before);
      await mark(four,id(6),'present');
      await role();
      await submit(6,stats,0,four);
      await db.exec('reset role');
      await rows('update games set teams=$1 where id=$2',[JSON.stringify(lineup([[1,2],[3,4],[5,6],[7,8]])),four]);
      await role(manager);
      const after=await list(four);
      assert.deepEqual(after.slice(0,-1).map(r=>[r.team_no,r.approved,r.revision]),
        before.map(r=>[r.team_no,r.approved,r.revision]));
      const last=after.at(-1);
      assert.deepEqual([last.player_id,last.team_no,last.approved,last.revision],[id(6),3,false,2]);
      await assert.rejects(approve(6,stats,1,four),stale);
    });

    await t.test('team wins belong to every present teammate, independently of personal reports',async t=>{
      const played=id(50), high={goals:0,assists:0,saves:0,wins:4}, low={goals:1,assists:1,saves:2,wins:2};
      const history=async n=>entry(await rpc('league_profile',id(n),contact(n),false),played);
      const ratings=async()=> (await rows('select rating from players_public() where id between $1 and $2 order by id',
        [id(51),id(58)])).map(r=>Number(r.rating));
      const credits=async()=>{
        await db.exec('reset role');
        const result=await rows('select player_id,wins from league_match_credits where game_id=$1 order by player_id',[played]);
        await role(manager);
        return result.map(r=>[r.player_id,r.wins]);
      };
      // Isolate rating bonuses from prior matches. Only players 51-56 are in the draw.
      await db.exec(`
        reset role;
        insert into players(id,full_name,phone,status) select
          ('20000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'Player '||n,'052'||lpad(n::text,7,'0'),'approved'
          from generate_series(51,58) n;
        insert into games(id,game_date,start_time,end_time,max_players)
          select '${played}',game_date,start_time,end_time,6 from games where id='${game}';
        insert into game_signups(game_id,player_id)
          select '${played}',id from players where id between '${id(51)}' and '${id(58)}' order by id;
      `);
      await rows('update games set teams=$1 where id=$2',[JSON.stringify(lineup([[51,52],[53,54],[55,56]])),played]);
      await role(manager);
      for(let n=51;n<=58;n++){
        await rpc('admin_rate_player',id(n),3);
        if(n!==56)await mark(played,id(n),n===54?'absent':'present');
      }
      await approve(51,high,0,played);
      await role();
      await submit(53,low,0,played);
      await db.exec('reset role');
      await db.exec(migration('20261223110000_attendance_wins'));

      await t.test('existing approvals credit non-reporters and newly assigned substitutes without creating a report',async()=>{
        for(const user of ['',id(58),manager]){
          await role(user);
          await assert.rejects(rows('select * from league_match_credits'),denied);
        }
        assert.deepEqual(await credits(),[[id(51),4],[id(52),4]]);
        assert.deepEqual(await ratings(),[3.04,3.04,3,3,3,3,3,3]);
        await move(57,1,(await list(played))[0].snapshot,played);
        assert.deepEqual(await ratings(),[3.04,3.04,3,3,3,3,3.04,3]);
        await role();
        for(const n of [52,57]){
          const item=await history(n);
          assert.deepEqual([item.team_wins,item.report,item.can_report],[4,null,true]);
        }
        for(const n of [53,54,55,56,58])assert.equal((await history(n)).team_wins,null);
      });

      await t.test('pending stats stay private and late approval replaces the team credit exactly once',async()=>{
        await role();
        await submit(57,low,0,played);
        const pending=await history(57);
        assert.deepEqual([pending.team_wins,pending.report],[4,{...low,revision:1,approved:false}]);
        await role(manager);
        assert.deepEqual(await ratings(),[3.04,3.04,3,3,3,3,3.04,3]);
        await approve(57,low,1,played);
        assert.deepEqual(await credits(),[[id(51),2],[id(52),2],[id(57),2]]);
        assert.deepEqual(await ratings(),[3.02,3.02,3,3,3,3,3.07,3]);
        assert.equal((await history(51)).report.wins,4);
        assert.equal((await history(52)).team_wins,2);
        assert.equal((await history(52)).report,null);
      });

      await t.test('zero is a valid result and attendance changes remove ineligible credits and recalculate the minimum',async()=>{
        await role(manager);
        await approve(57,{...low,wins:0},2,played);
        assert.deepEqual(await credits(),[[id(51),0],[id(52),0],[id(57),0]]);
        assert.deepEqual(await ratings(),[3,3,3,3,3,3,3.05,3]);
        assert.equal((await history(52)).team_wins,0);
        await mark(played,id(57),null);
        assert.deepEqual(await credits(),[[id(51),4],[id(52),4]]);
        await mark(played,id(52),'absent');
        assert.deepEqual(await credits(),[[id(51),4]]);
        assert.deepEqual(await ratings(),[3.04,3,3,3,3,3,3,3]);
        assert.equal((await history(52)).team_wins,null);
        await mark(played,id(52),'present');
        await mark(played,id(51),'absent');
        assert.deepEqual(await credits(),[]);
        assert.equal((await history(52)).team_wins,null);
      });

      await t.test('a win-only result counts once per game in the average, even for an approved zero',async()=>{
        const second=id(59);
        await role(manager);
        await mark(played,id(51),'present');
        const first=(await list(played)).find(r=>r.player_id===id(51));
        await approve(51,high,first.revision,played);
        await db.exec(`reset role;
          insert into games(id,game_date,max_players) values ('${second}','2020-01-01',6);
          insert into game_signups(game_id,player_id) values ('${second}','${id(51)}'),('${second}','${id(52)}');
        `);
        await role(manager);
        for(const n of [51,52]){
          await mark(second,id(n),'present');
          await move(n,1,(await list(second))[0].snapshot,second);
        }
        assert.equal((await ratings())[1],3.04);
        await approve(51,{...high,wins:0},0,second);
        assert.equal((await ratings())[1],3.02);
        await db.exec('reset role');
        const bonusRows=await rows('select goals,assists,saves,wins from league_match_credits where player_id=$1 order by game_id',[id(52)]);
        assert.deepEqual(bonusRows,[4,0].map(wins=>({goals:null,assists:null,saves:null,wins})));
        await rows('update games set cancelled=true where id=$1',[second]);
        await role(manager);
        assert.equal((await ratings())[1],3.04);
      });
    });

    await t.test('reporting from kickoff confirms an unmarked signup in the same transaction',async t=>{
      const live=id(60),startedToday=id(61),expired=id(62),next=id(63);
      const record=async(n,match=live)=>entry(await rpc('league_profile',id(n),contact(n),false),match);
      const checkRoster=async(match=live)=>{
        await role(manager);
        const data=await rows('select * from admin_game_attendance($1)',[match]);
        await role();
        return data.map(row=>row.attendance);
      };
      await db.exec('reset role');
      await db.exec(migration('20261225110000_kickoff_reports'));
      await db.exec(`
        insert into players(id,full_name,phone,status) select
          ('20000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'Player '||n,'052'||lpad(n::text,7,'0'),'approved'
          from generate_series(71,79) n;
        with fixtures(id,elapsed) as (values ('${live}'::uuid,interval '1 hour'),
          ('${startedToday}'::uuid,interval '5 hours'),('${expired}'::uuid,interval '27 hours'),
          ('${next}'::uuid,interval '-1 hour')),
        times as (select id,(statement_timestamp() at time zone 'Asia/Jerusalem')-elapsed as kickoff from fixtures)
        insert into games(id,game_date,start_time,end_time,max_players,status)
          select id,kickoff::date,to_char(kickoff,'HH24:MI'),to_char(kickoff+interval '2 hours','HH24:MI'),6,'closed'
          from times;
        insert into game_signups(game_id,player_id)
          select g.id,p.id from games g cross join players p where g.id between '${live}' and '${next}'
          and p.id between '${id(71)}' and '${id(78)}' order by g.id,p.id;
        insert into league_declines(game_id,player_id) values ('${live}','${id(79)}');
      `);
      await rows('update games set teams=$1 where id=$2',[JSON.stringify(lineup([[71,72],[73,74],[75,76]])),live]);

      await t.test('the opening instant moves to kickoff while the closing instant remains exclusive',async()=>{
        await db.exec("set time zone 'Asia/Jerusalem'");
        const windows=await rows(`
          with periods as (select id,league_report_window(g) w from games g where id between $1 and $2)
          select to_char(lower(w) at time zone 'UTC','YYYY-MM-DD HH24:MI') as opens,
            to_char(upper(w) at time zone 'UTC','YYYY-MM-DD HH24:MI') as closes,
            array[w @> (lower(w)-interval '1 microsecond'),w @> lower(w),
                  w @> (upper(w)-interval '1 microsecond'),w @> upper(w)] as boundaries
          from periods order by id
        `,[id(30),id(33)]);
        assert.deepEqual(windows.map(w=>[w.opens,w.closes]),[
          ['2026-03-26 18:00','2026-03-27 20:00'],
          ['2026-10-24 05:00','2026-10-25 07:00'],
          ['2026-12-23 21:00','2026-12-24 23:00'],
          ['2026-12-23 18:00','2026-12-24 22:00']
        ]);
        for(const w of windows)assert.deepEqual(w.boundaries,[false,true,true,false]);
        await db.exec("set time zone 'Pacific/Honolulu'");
      });

      await t.test('reads, stale writes, invalid input, explicit absence and unavailable matches cannot mark presence',async()=>{
        await role();
        const member=await record(71),bench=await record(77),declined=await record(79);
        assert.deepEqual([member.can_report,member.state,member.report],[true,'registered',null]);
        assert.deepEqual([bench.can_report,bench.state,bench.place],[true,'waiting',1]);
        assert.deepEqual([declined.can_report,declined.state],[false,'declined']);
        assert.ok(Date.parse(member.report_opens_at)<Date.parse(member.report_server_now));
        assert.equal((await record(71,next)).can_report,false);
        assert.equal((await record(71,expired)).can_report,false);
        await assert.rejects(submit(79,stats,0,live),invalid);
        await assert.rejects(submit(71,stats,0,next),{code:'P2401'});
        await assert.rejects(submit(71,stats,0,expired),{code:'P2402'});
        await assert.rejects(submit(71,{...stats,approved:true},0,live),invalid);
        await assert.rejects(submit(71,stats,1,live),stale);
        await assert.rejects(rpc('league_save_report',id(71),contact(72),false,live,stats,0),denied);
        await assert.rejects(approve(71,stats,0,live),denied);
        await role(manager);
        await assert.rejects(approve(71,stats,0,live),invalid);
        for(const flag of ['cancelled','series_paused']){
          await db.exec(`reset role;update games set ${flag}=true where id='${live}'`);
          await role();
          await assert.rejects(submit(71,stats,0,live),invalid);
          assert.equal(await record(71),undefined);
          await db.exec(`reset role;update games set ${flag}=false where id='${live}'`);
        }
        for(const match of [live,expired,next])assert.deepEqual(await checkRoster(match),Array(8).fill(null));
        await role(manager);
        await mark(live,id(74),'absent');
        await role();
        assert.equal((await record(74)).can_report,false);
        await assert.rejects(submit(74,stats,0,live),invalid);
        assert.equal((await checkRoster())[3],'absent');
      });

      await t.test('the first report creates attendance and picks the original team without approving personal stats',async()=>{
        await role();
        const created=entry(await submit(71,stats,0,live),live);
        assert.deepEqual([created.state,created.team_no,created.team,created.report],
          ['present',1,'Team 1',{...stats,revision:1,approved:false}]);
        assert.equal((await checkRoster())[0],'present');
        await assert.rejects(submit(71,stats,0,live),stale);
        await role(manager);
        const report=(await list(live))[0];
        assert.deepEqual([report.player_id,report.approved,report.team_no],[id(71),false,1]);
        await approve(71,stats,1,live);
        await role();
        assert.equal((await record(71)).team_wins,3);
        const edited=entry(await submit(71,{...stats,goals:2},2,live),live);
        assert.deepEqual([edited.report.approved,edited.report.revision,edited.team_no],[false,3,1]);
        assert.equal((await record(72)).team_wins,null);
        const after=entry(await submit(71,stats,0,startedToday),startedToday);
        assert.deepEqual([after.state,after.report.revision],['present',1]);
      });

      await t.test('substitute self-reports need team assignment before approval and leave the queue unchanged',async()=>{
        await role();
        const created=entry(await submit(77,stats,0,live),live);
        assert.deepEqual([created.state,created.place,created.team_no,created.report.approved],['present',1,null,false]);
        assert.equal((await record(78)).place,2);
        await role(manager);
        await assert.rejects(approve(77,stats,1,live),unassigned);
        await move(77,2,(await list(live))[0].snapshot,live);
        const assigned=(await list(live)).find(p=>p.player_id===id(77));
        assert.equal(assigned.team_no,2);
        await approve(77,stats,assigned.revision,live);
        await role();
        assert.equal((await record(77)).team_wins,3);
      });

      await t.test('manager absence wins over a late edit, clearing it allows resubmission of the revised draft',async()=>{
        await role(manager);
        await mark(live,id(71),'absent');
        await role();
        const blocked=await record(71);
        assert.deepEqual([blocked.can_report,blocked.report,blocked.state],[false,null,'absent']);
        await assert.rejects(submit(71,stats,3,live),invalid);
        await role(manager);
        await mark(live,id(71),null);
        await role();
        const draft=await record(71);
        assert.deepEqual([draft.can_report,draft.report.revision,draft.report.approved,draft.state],[true,4,false,'registered']);
        await assert.rejects(submit(71,stats,3,live),stale);
        assert.equal((await checkRoster())[0],null);
        const again=entry(await submit(71,{...stats,goals:2},4,live),live);
        assert.deepEqual([again.state,again.report.approved,again.report.revision],['present',false,5]);
      });
    });
  });
});
