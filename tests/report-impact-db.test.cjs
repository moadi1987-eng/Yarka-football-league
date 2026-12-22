const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const fs=require('node:fs');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');

test('reported performances affect only the manager rating after approval, never shared peer means',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 const rows=async(s,p=[]) => (await db.query(s,p)).rows;
 const rpc=async(name,...p)=>(await rows('select '+name+'('+p.map((_,i)=>'$'+(i+1)).join(',')+') as value',p))[0].value;
 const as=n=>db.exec("reset role; set request.jwt.claim.sub='"+(n?id(n):'')+"';set role "+(n?'authenticated':'anon'));
 await db.exec(`
 create role anon;create role authenticated;create schema auth;
 create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create table auth.users(id uuid primary key,email_confirmed_at timestamptz,deleted_at timestamptz,is_anonymous boolean);
 insert into auth.users values ('${id(9)}',now(),null,false);
 create function yfl_norm_phone(text) returns text language sql as $$select $1$$;
 create table players(id uuid primary key,full_name text,phone text unique,status text,created_at timestamptz default now(),
  approved_at timestamptz,birth_year int,age_years int,age_recorded_on date,strong_foot text,pos text);
 create table games(id uuid primary key,game_date date,start_time text,end_time text,field text,max_players int default 18,
   cancelled boolean default false,series_paused boolean default false,teams jsonb);
 create table game_signups(game_id uuid references games,player_id uuid references players,queue_no bigserial,primary key(game_id,player_id));
 create table league_declines(game_id uuid,player_id uuid);
 create table player_ratings(rater_id uuid,target_id uuid,score int,updated_at timestamptz,primary key(rater_id,target_id));
 create function player_rate(text,uuid,integer) returns json language sql as $$select null::json$$;
 create function player_my_ratings(text) returns table(target_id uuid,score integer) language sql as $$select null::uuid,0$$;
 create function league_register(text,text,integer,text) returns json language sql as $$select '{}'::json$$;
 insert into players(id,full_name,phone,status) values
  ('${id(1)}','אורי','0501111111','approved'),('${id(2)}','אורי','0502222222','approved'),
  ('${id(3)}','רמי','0503333333','approved'),('${id(4)}','דני','0504444444','blocked');
 insert into games(id,game_date,start_time,end_time,field) values
  ('${id(5)}',current_date-2,'20:00','22:00','מגרש'),('${id(6)}',current_date-3,'08:00','10:00','מגרש');
 insert into game_signups(game_id,player_id) select g.id,p.id from games g,players p;
 insert into player_ratings values ('${id(1)}','${id(2)}',3,now()),('${id(4)}','${id(2)}',1,now());
 `);
 for(const file of ['20261219220000_half_star_ratings','20261220080000_attendance','20261220081000_private_profile',
     '20261220090000_phone_only_players','20261220120000_peer_rating_share','20261221170000_match_reports','20261221171000_report_impact']){
  await db.exec(fs.readFileSync('supabase/migrations/'+file+'.sql','utf8'));
 }
 await as(9);
 const rating=async n=>(await rows('select rating, ratings_count from players_public() where id=$1',[id(n)]))[0];
 const queue=()=>rows('select * from admin_pending_match_reports()');
 const peer=()=>rows('select * from admin_team_peer_averages() order by player_id');
 const group=()=>rows('select * from admin_peer_rating_table()');
 await rpc('admin_rate_player',id(2),4.5);
 assert.equal(Number((await rating(2)).rating),4);
 const raw=await peer(), initial=await group();
 assert.deepEqual(raw.map(x=>[x.player_id,x.peer_average===null?null:Number(x.peer_average)]),[[id(1),null],[id(2),3],[id(3),null]]);
 for(const n of [5,6])await rpc('admin_set_attendance',id(n),id(2),'present');
 const sample={goals:1,assists:1,saves:4,wins:1};
 const save=(manager,game,stats,rev,n=2)=>rpc('league_save_report',id(n),manager?null:'0502222222',manager,id(game),stats,rev);
 await as(0);
 const mine=await save(false,5,sample,0);
 assert.equal(mine.history[0].report.approved,false);
 assert.ok(!Object.hasOwn(mine,'rating'));
 for(const role of [0,8]){
   await as(role);
   await assert.rejects(peer(),{code:'42501'});
   await assert.rejects(queue(),{code:'42501'});
   assert.deepEqual(await rating(2),{rating:null,ratings_count:0});
 }
 await as(9);
 const [pending]=await queue();
 assert.equal(pending.player_id,id(2));assert.equal(pending.revision,1);
 assert.equal(Number((await rating(2)).rating),4);
 const approved=await save(true,5,sample,1);
 assert.equal(Number(approved.rating),4.07);
 assert.equal((await queue()).length,0);
 assert.equal((await rating(2)).ratings_count,2);
 await save(true,6,{goals:90,assists:90,saves:90,wins:90},0);
 assert.equal(Number((await rating(2)).rating),4.085);
 await as(0);
 await save(false,5,{...sample,wins:2},2);
 await as(9);
 assert.equal(Number((await rating(2)).rating),4.1);
 await assert.rejects(save(true,5,sample,2),{code:'40001'});
 await rpc('admin_set_attendance',id(5),id(2),'absent');
 assert.equal((await queue()).length,0);
 await rpc('admin_set_attendance',id(5),id(1),'present');
 await save(true,5,sample,0,1);
 assert.equal((await rating(1)).rating,null,'stats alone must not create a vote');
 await rpc('admin_rate_player',id(1),5);
 assert.equal(Number((await rating(1)).rating),5);
 assert.deepEqual(await peer(),raw);
 assert.deepEqual(await group(),initial);
 await db.exec("reset role; update games set cancelled=true;set role authenticated");
 assert.equal(Number((await rating(2)).rating),4);
});
