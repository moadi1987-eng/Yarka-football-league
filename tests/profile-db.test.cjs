const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const fs=require('node:fs');
test('futsal registration, missing fields, approval and private ages',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 const exec=q=>db.exec(q);
 const one=async q=>(await db.query(q)).rows[0];
 await exec(`create role anon;create role authenticated;
 create schema auth;create function auth.uid() returns uuid language sql as $$select null::uuid$$;
 create table players(id uuid primary key default gen_random_uuid(),full_name text,phone text unique,status text,
 pos text,birth_year int,strong_foot text,approved_at timestamptz);
 create table members(phone text,status text);
 create table player_ratings(target_id uuid,rater_id uuid,score integer);
 create function yfl_norm_phone(text) returns text language sql as $$select $1$$;
 create function league_register(text,text) returns json language sql as $$select null::json$$;
 create function player_register(text,text,text,int,text) returns json language sql as $$select null::json$$;
 insert into members values ('0000000000','approved');
 insert into players(full_name,phone,status,birth_year,strong_foot) values
 ('Old member','0000000001','approved',null,null),('Legacy','0000000002','pending',1990,null),
 ('Blocked','0000000003','blocked',null,null),('Other','0000000004','approved',null,'right');`);
 await exec(fs.readFileSync('supabase/migrations/20261219214000_futsal_profiles.sql','utf8'));
 await exec('set role anon');
 const register=async (phone,age,foot,name='First Last')=>(await db.query('select league_register($1,$2,$3,$4) as p',[name,phone,age,foot])).rows[0].p;
 const identify=async phone=>(await db.query('select player_lookup($1) as p',[phone])).rows[0].p;
 assert.equal(await identify('0000000000'),null);
 for(const age of [null,-1,0,121]) await assert.rejects(register('0000000000',age,'right'),/גיל/);
 for(const foot of [null,'other','']) await assert.rejects(register('0000000000',30,foot),/רגל/);
 await assert.rejects(register('0000000000',31,'left',' '),/שם/);
 await assert.rejects(register('123',31,'left'),/טלפון/);
 await assert.rejects(one("select league_register('First Last','0000000000')"),/permission denied|does not exist/);
 const accepted=await register('0000000000',31,'both');
 assert.equal(accepted.status,'approved');
 assert.deepEqual(await identify('0000000000'),accepted);
 assert.equal(accepted.needs_age,false);assert.equal(accepted.needs_foot,false);
 assert.equal((await register('0000000005',24,'right')).status,'pending');
 assert.equal((await identify('0000000001')).needs_age,true);
 assert.equal((await identify('0000000001')).needs_foot,true);
 const original=await identify('0000000001');
 const filled=await register('0000000001',36,'left','Unwanted rename');
 assert.equal(filled.id,original.id);assert.equal(filled.full_name,'Old member');
 assert.equal(filled.needs_age,false);assert.equal(filled.needs_foot,false);
 assert.equal((await identify('0000000002')).needs_age,false);
 assert.equal((await register('0000000002',null,'both')).status,'pending');
 assert.equal((await register('0000000004',44,null)).needs_foot,false);
 assert.equal((await register('0000000003',22,'right')).status,'blocked');
 await register('0000000000',40,'left','Overwrite');
 const pub=await one("select * from players_public() where id='"+accepted.id+"'");
 assert.equal(pub.strong_foot,null);
 for(const entry of [pub,accepted,await identify('0000000000')]){
   for(const attr of ['age','age_years','age_recorded_on','birth_year','phone'])assert.ok(!(attr in entry));
 }
 await exec('reset role');
 const get=async n=>one("select full_name,age_years,age_recorded_on is not null as stamped,birth_year,strong_foot from players where phone='000000000"+n+"'");
 assert.deepEqual(await get(0),{full_name:'First Last',age_years:31,stamped:true,birth_year:null,strong_foot:'both'});
 assert.equal((await get(1)).age_years,36);
 assert.equal((await get(2)).birth_year,1990);
 assert.equal((await get(3)).age_years,null);
 assert.equal((await get(4)).strong_foot,'right');
});
