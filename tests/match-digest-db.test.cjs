const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {PGlite} = require('@electric-sql/pglite');
const id = n => '30000000-0000-4000-8000-'+String(n).padStart(12,'0');

test('only a manager can summarize one finished game from approved reports and actual teams',async t=>{
  const db = new PGlite();
  t.after(()=>db.close());
  const owner=id(99),game=id(10),other=id(11),future=id(12);
  const role=(user='')=>db.exec(`reset role;set request.jwt.claim.sub='${user}';set role ${user?'authenticated':'anon'}`);
  const digest=async (key=game)=>(await db.query('select admin_match_digest($1) as data',[key])).rows[0].data;
  await db.exec(`
    create role anon; create role authenticated; create schema auth;
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table auth.users(id uuid primary key,email_confirmed_at timestamptz,deleted_at timestamptz,is_anonymous boolean);
    insert into auth.users values ('${owner}',now(),null,false);
    create function yfl_norm_phone(text) returns text language sql as $$select $1$$;
    create table players(id uuid primary key,full_name text,phone text unique,status text,created_at timestamptz default now(),
      approved_at timestamptz,birth_year int,age_years int,age_recorded_on date,strong_foot text,pos text);
    create table player_ratings(rater_id uuid,target_id uuid,score int,updated_at timestamptz,primary key(rater_id,target_id));
    create function player_rate(text,uuid,integer) returns json language sql as $$select null::json$$;
    create function player_my_ratings(text) returns table(target_id uuid,score integer) language sql as $$select null::uuid,0$$;
    create table games(id uuid primary key,game_date date,start_time text default '20:00',end_time text default '22:00',
      field text,max_players int default 5,cancelled boolean default false,series_paused boolean default false,teams jsonb);
    create table game_signups(game_id uuid references games on delete cascade,player_id uuid references players on delete cascade,
      queue_no bigint generated always as identity,primary key(game_id,player_id));
    create table league_declines(game_id uuid,player_id uuid,primary key(game_id,player_id));
    alter default privileges grant execute on functions to anon,authenticated;
    set time zone 'Pacific/Honolulu';
  `);
  for(const migration of ['20261219220000_half_star_ratings','20261220080000_attendance','20261220081000_private_profile',
    '20261220090000_phone_only_players','20261221170000_match_reports','20261223090000_report_window',
    '20261223100000_team_wins','20261225110000_kickoff_reports','20261227122000_match_digest']){
    await db.exec(fs.readFileSync('supabase/migrations/'+migration+'.sql','utf8'));
  }
  await db.exec(`
    insert into games(id,game_date,max_players) values ('${game}','2020-06-26',5),('${other}','2020-06-26',24),('${future}','2099-01-01',18);
    insert into players(id,full_name,phone,status) values ${Array.from({length:8},(_,i)=>`('${id(i)}','P${i}','private${i}','approved')`).join(',')};
    insert into game_signups(game_id,player_id) select '${game}',id from players order by id;
    insert into league_attendance select '${game}',id,'present' from players where id not in ('${id(4)}','${id(7)}');
    update league_attendance set team_no=case when player_id='${id(5)}' then 2 else 1 end where player_id<>'${id(6)}';
    insert into league_match_reports(game_id,player_id,goals,assists,saves,wins,approved) values
      ('${game}','${id(0)}',3,0,0,4,true),('${game}','${id(1)}',3,2,0,2,true),
      ('${game}','${id(2)}',95,95,95,0,false),('${game}','${id(5)}',0,1,9,0,true);
  `);
  for(const who of ['',id(55)]){
    await role(who);
    await assert.rejects(digest(),{code:'42501'});
  }
  await role(owner);
  await assert.rejects(digest(future),{code:'22023'});
  const empty=await digest(other);
  assert.equal(empty.approved,0);
  assert.deepEqual(empty.wins,[null,null,null,null]);
  const before=await digest();
  assert.deepEqual(before,{
    game_date:'2020-06-26',start_time:'20:00',present:6,unmarked:1,unassigned:1,pending:1,approved:3,
    stats:{goals:{total:6,best:3,leaders:['P0','P1']},assists:{total:3,best:2,leaders:['P1']},saves:{total:9,best:9,leaders:['P5']}},
    wins:[2,0,null]
  });
  await db.exec(`reset role; update league_attendance set status='absent' where player_id='${id(5)}';
    update games set series_paused=true where id='${other}'`);
  await role(owner);
  const changed=await digest();
  assert.deepEqual(changed.stats.saves,{total:0,best:0,leaders:[]});
  assert.deepEqual(changed.wins,[2,null,null]);
  await assert.rejects(digest(other),{code:'22023'});
  await db.exec(`reset role;update games set cancelled=true where id='${game}'`);
  await role(owner);
  await assert.rejects(digest(),{code:'22023'});
});
