const test=require('node:test'), assert=require('node:assert/strict'),fs=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const sql=name=>fs.readFileSync('supabase/migrations/'+name+'.sql','utf8');
const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
test('private profiles, one-time codes and weighted ratings survive the upgrade', async t=>{
 const db=new PGlite();t.after(()=>db.close());
 const query=async(s,args=[])=> (await db.query(s,args)).rows;
 const call=async(fn,...args)=>(await query('select '+fn+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as v',args))[0]?.v;
 const forbidden={code:'42501'};
 await db.exec(`
 create role anon; create role authenticated; create schema auth;
 create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create table auth.users(id uuid primary key,email_confirmed_at timestamptz,deleted_at timestamptz,is_anonymous boolean);
 insert into auth.users values ('${id(7)}',now(),null,false);
 create function yfl_norm_phone(text) returns text language sql as $$select regexp_replace($1,'[^0-9]','','g')$$;
 create table players(id uuid primary key default gen_random_uuid(), full_name text,phone text unique,status text,created_at timestamptz default now(),approved_at timestamptz,birth_year int,age_years int,age_recorded_on date,strong_foot text,pos text);
 alter table players enable row level security;
 grant all on players to authenticated;
 create policy "players admin all" on players for all to authenticated using(true) with check(true);
 create table player_ratings(rater_id uuid,target_id uuid,score int,updated_at timestamptz,primary key(rater_id,target_id));
 create function player_rate(text,uuid,integer) returns json language sql as $$select null::json$$;
 create function player_my_ratings(text) returns table(target_id uuid,score integer) language sql as $$select null::uuid,0$$;
 create function league_player_history(uuid) returns jsonb language sql as $$select '[{"state":"present"}]'::jsonb$$;
 create function league_register(text,text,integer,text) returns json language sql as $$select '{}'::json$$;
 insert into players(id,full_name,phone,status,age_years,age_recorded_on,strong_foot)
 values ('${id(1)}','First','0501111111','approved',27,current_date,'left'),
 ('${id(2)}','Other','0502222222','approved',25,current_date,'right');
 insert into player_ratings values ('${id(1)}','${id(2)}',3,now());
 `);
 await db.exec(sql('20261219220000_half_star_ratings'));
 await db.exec(sql('20261220081000_private_profile'));
 const as=async n=>db.exec(`reset role;set request.jwt.claim.sub='${n?id(n):''}';set role ${n?'authenticated':'anon'}`);
 const code=async()=>{await as(7);const r=await call('admin_profile_code',id(1));assert.equal(r.phone,'0501111111');assert.match(r.code,/^\d{8}$/);await as(0);return r.code;};
 const unlock=c=>call('league_redeem_code','0501111111',c);
 await as(9);
 await assert.rejects(call('admin_profile_code',id(1)),forbidden);
 await assert.rejects(call('league_profile',id(1),null,true),forbidden);
 assert.deepEqual(await query('select * from players'),[]);
 await as(0);
 for(const fn of ['player_my_ratings','player_rate']) {
  await assert.rejects(fn==='player_rate'?call(fn,'0501111111',id(2),5):call(fn,'0501111111'),forbidden);
 }
 await assert.rejects(call('league_profile',id(1),null,false),forbidden);
 await assert.rejects(call('league_save_profile',id(1),null,false,{role:'all'}),forbidden);
 const first=await code();
 for(let i=0;i<5;i++) assert.equal(await unlock(first==='99999999'?'00000000':'99999999'),null);
 assert.equal(await unlock(first),null);
 const one=await code();
 const token=await unlock(one);assert.equal(typeof token,'string');assert.ok(token.length>=32);
 assert.equal(await unlock(one),null);
 const self=await call('league_profile',id(1),token,false);
 assert.equal(self.history[0].state,'present');assert.equal(self.rated_count,1);assert.equal(self.peer_count,1);
 assert.equal('rating' in self,false);assert.equal('ratings_count' in self,false);
 await assert.rejects(call('league_profile',id(2),token,false),forbidden);
 await assert.rejects(call('league_profile',id(1),token,true),forbidden);
 await assert.rejects(call('league_save_profile',id(1),token,false,{phone:'0503333333'}));
 for(const patch of [{age:-1},{role:'abc'},{status:'approved'},{avatar:'data:image/svg+xml;base64,AAA'},{strong_foot:'x'},{full_name:' '},{rating:5}])
  await assert.rejects(call('league_save_profile',id(1),token,false,patch));
 const saved=await call('league_save_profile',id(1),token,false,{role:'defender',full_name:'First Updated',strong_foot:'both',age:31,avatar:'data:image/jpeg;base64,/9j/2Q=='});
 assert.equal(saved.role,'defender');assert.equal(saved.age,31);assert.equal(saved.strong_foot,'both');assert.equal(saved.full_name,'First Updated');
 assert.equal((await call('league_save_profile',id(1),token,false,{avatar:null})).avatar,null);
 await assert.rejects(call('player_rate','0502222222',id(1),5,token),forbidden);
 await call('player_rate','0501111111',id(2),4.5,token);
 assert.equal(Number((await query('select score from player_my_ratings($1,$2)',['0501111111',token]))[0].score),4.5);
 assert.deepEqual(await query('select rating from players_public() where rating is not null'),[]);
 await as(7);
 await call('admin_rate_player',id(2),3);
 const other=await call('league_profile',id(2),null,true);
 assert.equal(Number(other.rating),3.5);assert.equal(other.ratings_count,2);
 assert.equal((await call('league_save_profile',id(1),null,true,{phone:'0501234567'})).phone,'0501234567');
 await as(0);await assert.rejects(call('league_profile',id(1),token,false),forbidden);
 // Upgrade a populated database. The phone now identifies the player, never the manager.
 await db.exec('reset role');
 await db.exec(sql('20261220090000_phone_only_players'));
 await as(0);
 for(const fn of ['admin_profile_code(uuid)','league_request_code(text)','league_redeem_code(text,text)','league_forget_device(text)'])
   assert.equal((await query('select to_regprocedure($1) as fn',[fn]))[0].fn,null);
 const number='0501234567';
 const after=await call('league_profile',id(1),'050-123-4567',false);
 assert.equal(after.full_name,'First Updated');assert.equal(after.role,'defender');
 assert.equal('rating' in after,false);assert.equal('ratings_count' in after,false);
 await assert.rejects(call('league_profile',id(1),token,false),forbidden);
 await assert.rejects(call('league_profile',id(1),'0501111111',false),forbidden);
 await assert.rejects(call('league_profile',id(2),number,false),forbidden);
 await assert.rejects(call('league_profile',id(1),number,true),forbidden);
 await assert.rejects(call('league_save_profile',id(1),number,false,{phone:'0505555555'}),forbidden);
 assert.equal((await call('league_save_profile',id(1),number,false,{age:32})).age,32);
 const mine=async()=>(await query('select score from player_my_ratings($1)',[number])).map(r=>Number(r.score));
 assert.deepEqual(await mine(),[4.5]);
 await call('player_rate',number,id(2),3.5);
 assert.deepEqual(await mine(),[3.5]);
 await assert.rejects(call('player_rate',number,id(1),4));
 assert.deepEqual(await query('select rating from players_public() where rating is not null'),[]);
 await as(9);
 await assert.rejects(call('league_profile',id(2),number,true),forbidden);
 await as(7);
 const adminView=await call('league_profile',id(2),null,true);
 assert.equal(adminView.ratings_count,2);
 assert.ok(Math.abs(Number(adminView.rating)-(3.5+2*3)/3)<0.001);
 for(const state of ['pending','blocked']){
   await db.exec("reset role; update players set status='"+state+"' where id='"+id(1)+"'");
   await as(0);
   await assert.rejects(call('league_profile',id(1),number,false),forbidden);
   await assert.rejects(call('player_rate',number,id(2),4));
   assert.deepEqual(await mine(),[]);
 }
});
