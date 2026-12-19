const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
test('Removing a member retains both scheduled and archived bookings', async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`create table members(id int primary key);
    create table registrations(id int primary key, member_id int references members(id),status text);
    insert into members values (1),(2);
    insert into registrations values (1,1,'approved'),(2,1,'archived'),(3,2,'pending');`);
  const path='supabase/migrations/20261219210000_member_history.sql';
  if(fs.existsSync(path))await db.exec(fs.readFileSync(path,'utf8'));
  await db.exec('delete from members where id=1');
  assert.deepEqual((await db.query('select member_id,status from registrations order by id')).rows,
    [{member_id:null,status:'approved'},{member_id:null,status:'archived'},{member_id:2,status:'pending'}]);
});
