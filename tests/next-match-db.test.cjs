const test=require('node:test'), assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const fs=require('node:fs');

test('the public next match exposes only the upcoming active fixture and a count of approved players',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`create role anon;create role authenticated;
 create table games(id uuid primary key default gen_random_uuid(),game_date date default ((now() at time zone 'Asia/Jerusalem')::date+1),
 field text,start_time text default '08:00',end_time text default '10:00',opens_at timestamptz default now()+interval '45 minutes',
 status text default 'open',max_players integer default 18,series_paused boolean default false,cancelled boolean default false,teams jsonb);
 create table players(id int,status text,full_name text);
 create table game_signups(game_id uuid,player_id int);
 insert into games(field,cancelled,series_paused,start_time) values ('cancelled',true,false,'01:00'),('paused',false,true,'02:00'),('first',false,false,'08:00'),('second',false,false,'18:00');
 insert into games(field,game_date) values('past',(now() at time zone 'Asia/Jerusalem')::date-1);
 insert into players select i,case when i<=20 then 'approved' else 'blocked' end,'private' from generate_series(1,21)i;
 insert into game_signups select g.id,p.id from games g,players p where g.field='first';`);
 await db.exec(fs.readFileSync('supabase/migrations/20261220120100_next_match.sql','utf8'));
 const next=async()=> (await db.query('select * from public.league_next_match()')).rows;
 await db.exec('set role anon');
 const [first]=await next();
 assert.equal(first.field,'first');assert.equal(first.signup_count,20);assert.equal(first.max_players,18);
 assert.deepEqual(Object.keys(first).sort(),['id','start_time','end_time','game_date','field','max_players','signup_count','opens_at','status','server_now'].sort());
 await db.exec("reset role; update games set cancelled=true where field='first';update games set status='closed' where field='second';set role authenticated");
 const [second]=await next();assert.equal(second.status,'closed');assert.equal(second.signup_count,0);
 await db.exec("reset role; update games set series_paused=true;set role anon");assert.deepEqual(await next(),[]);
});
