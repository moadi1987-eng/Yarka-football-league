const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const fs = require('node:fs');
const migration = name => fs.readFileSync('supabase/migrations/' + name + '.sql', 'utf8');

test('court reservations stay global while approvals, requests and series respect the selected club', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const sql = s => db.exec(s);
  const rows = async s => (await db.query(s)).rows;
  const value = async s => Object.values((await rows(s))[0])[0];
  const as = (actor, club) => sql(`reset role; set role ${actor === 0 ? 'anon' : 'authenticated'};
      set test.actor='${actor}';set request.headers='{"x-client-info":"supabase-js/2.121.0; platform=browser, yarka-club/${club}"}';`);
  const cron = () => sql("reset role;set test.actor='0';reset request.headers;select public.league_fill()");
  const today = "(now() at time zone 'Asia/Jerusalem')::date";
  const day = "("+today+"+2)";
  const sunday = "("+today+"-extract(dow from "+today+")::int)";
  const slot = time => "select * from club_busy_slots() where match_date="+day+" and scheduled_time='"+time+"'";
  const privateDetails = { club_name: null, club_logo: null, scheduled_field: null };
  const request = (date, dow, start, end) =>
    `select club_field_request(${date},${dow},'${start}','${end}','14:00','fixture','grass')`;
  const decide = (id, ok) => `select club_field_decide('${id}',${ok})`;

  await sql(`create role anon; create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql as $$
      select ('00000000-1111-2222-3333-' || lpad(nullif(current_setting('test.actor',true),'0'),12,'0'))::uuid
    $$;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,is_anonymous boolean);
    insert into auth.users(id,email) select ('00000000-1111-2222-3333-'||lpad(n::text,12,'0'))::uuid,
      n||'@example.org' from generate_series(1,3) n;
    create table league_rating_admins(user_id uuid primary key);
    insert into league_rating_admins select id from auth.users where email='1@example.org';
    create table app_settings(key text primary key);
    create table players(id uuid primary key, phone text,status text);
    create table members(id uuid primary key,phone text,full_name text,email text,status text,approved_at timestamptz);
    create function yfl_norm_phone(text) returns text language sql immutable as $$select $1$$;
    create table games(id uuid default gen_random_uuid() primary key,title text,game_date date not null,
      start_time text not null,field text,max_players integer,status text default 'open',teams jsonb,created_at timestamptz default now());
    create table registrations(id uuid default gen_random_uuid() primary key,team_name text not null,preferred_day text,
      preferred_time text,preferred_end_time text,preferred_field text,scheduled_day text,scheduled_time text,
      scheduled_end_time text,scheduled_field text,approved_at timestamptz,created_at timestamptz default now(),status text);
    alter table registrations add column member_id uuid references members, add column email text, add column phone text,
      add column captain_name text, add column players int, add column notes text;
    create table game_signups(game_id uuid references games,player_id uuid references players);
    create table league_task_completions(manager_id uuid,game_id uuid references games,kind text,unique(manager_id,game_id,kind));
    create table league_attendance(game_id uuid);
    create table admin_player_ratings(target_id uuid);
    create table league_match_reports(game_id uuid);
    create table league_rounds(game_id uuid);
    insert into registrations(team_name,scheduled_day,scheduled_time,scheduled_end_time,status)
      values ('existing','שבת','08:00','10:00','approved');`);
  await sql(migration('20261219211000_league').split('-- The first 18')[0] + 'select league_fill();commit;');
  const previous = await rows('select * from registrations order by id');
  // Apply the actual club header/auth functions, row policies and audit triggers.
  // The rest of the base migration references unrelated reporting and player RPCs.
  await sql(migration('20261231010000_clubs').split('create function public.club_member_lookup(')[0] + 'commit;');
  await sql(migration('20261231015000_clubs_client_info'));
  await sql(migration('20261231011000_clubs_admin'));
  await sql(`insert into clubs(name) values ('second'),('third');
    insert into club_managers(club_id,user_id)
      select left(email,1)::bigint,id from auth.users where email<>'1@example.org';`);
  await sql(migration('20261231012000_clubs_field'));
  await sql(migration('20261231022000_public_club_schedule'));
  assert.deepEqual(await rows("select * from registrations order by id"),
    previous.map(row => ({...row,club_id:1})));
  const otherSeries = await value('select id from league_series limit 1');
  await sql(`insert into registrations(club_id,team_name,match_date,scheduled_time,scheduled_end_time,status)
    select 1,'private',d,'01:20','01:50','approved'
    from unnest(array[${sunday}-1,${sunday},${today}+41,${today}+42]) d`);

  await as(0,2);
  assert.equal(await value(`select count(*) from club_busy_slots() where scheduled_time='01:20'`),2);
  assert.equal(await value(`select count(*) from club_busy_slots() where scheduled_time='01:20'
    and match_date in (${sunday},${today}+41)`),2);
  await assert.rejects(sql(request(day,null,'11:00','12:00')), /permission denied/);
  await sql("insert into registrations(team_name,match_date,preferred_time,preferred_end_time,status,notes,phone) values ('private-booking',"+day+",'13:00','14:00','pending','secret','0500000000')");
  const approveBooking = "update registrations set status='approved',scheduled_time='13:00',scheduled_end_time='14:00',scheduled_field='private-field' where team_name='private-booking' returning id";
  assert.equal(await value("select count(id) from registrations"),0);
  await as(2,3);
  await assert.rejects(sql(request(day,null,'11:00','12:00')), /הרשא/);
  await as(2,2);
  assert.equal(await value("select count(*) from registrations where status='pending'"),1);
  assert.equal((await rows(approveBooking)).length,0);
  await assert.rejects(sql("insert into registrations(team_name,match_date,scheduled_time,scheduled_end_time,status) values ('x',"+day+",'13:00','14:00','approved')"), /row-level security|permission denied/);
  await assert.rejects(sql("select league_add_series(2,'05:00','06:00','12:00','x','y')"), /הרשא|מנהל האתר/);
  await assert.rejects(sql("select league_series_active('"+otherSeries+"',false)"), /הרשא|מנהל האתר/);
  await assert.rejects(sql("select league_series_opening('"+otherSeries+"','16:00')"), /הרשא|לא נמצא/);
  await assert.rejects(sql('select league_fill()'), /permission denied/);
  await assert.rejects(sql('select club_fill_series(null)'), /permission denied/);
  await assert.rejects(sql("insert into games(game_date,start_time,end_time) values("+day+",'11:00','12:00')"), /מנהל האתר|row-level security|permission denied/);
  const id = await value(request(day,null,'11:00','12:00'));
  await assert.rejects(sql(request(day,null,'11:00','12:00')), /בקשה|duplicate/);
  const seriesRequest = await value(request(null,2,'05:00','06:00'));
  const reject = await value(request(null,3,'05:00','06:00'));
  await assert.rejects(sql(decide(id,true)), /הרשא|מנהל האתר/);
  await assert.rejects(sql("update club_field_requests set status='approved'"), /permission denied/);
  assert.equal(await value("select count(*) from games where club_id=2"),0);

  await as(0,3);
  assert.equal((await rows(slot('11:00'))).length,0);
  assert.equal((await rows(slot('13:00'))).length,0);
  await as(1,1);
  assert.equal(await value('select count(*) from club_field_requests'),0);
  assert.equal((await rows(approveBooking)).length,0);
  await assert.rejects(sql(decide(id,true)), /לא נמצאה|טופלה/);
  await as(1,2);
  assert.equal((await rows(approveBooking)).length,1);
  await sql(decide(reject,false));
  await sql(decide(id,true));
  await assert.rejects(sql(decide(id,true)), /לא נמצאה|טופלה/);
  await sql(decide(seriesRequest,true));
  assert.equal(await value("select count(*) from club_field_requests where status='approved'"),2);
  const game = await value("select id from games where series_id is null and club_id=2");
  const series = await value("select id from league_series where club_id=2");
  const g = "where id='"+game+"'";
  assert.equal(await value("select count(*) from games g join registrations r on r.game_id=g.id where g.club_id<>r.club_id"),0);
  assert.ok(await value("select count(*) from games where series_id='"+series+"' and club_id=2") >= 5);
  assert.equal(await value("select count(*) from league_series where club_id=2"),1);

  await as(2,2);
  await sql("update games set title='evening',max_players=24 "+g);
  await sql("select league_series_opening('"+series+"','11:50')");
  assert.equal(await value("select count(*) from games where series_id='"+series+"' and (opens_at at time zone 'Asia/Jerusalem')::time<>'11:50'"),0);
  for (const change of ["start_time='10:50'","cancelled=true","game_date=game_date+1","end_time='12:15'",
    "field='different'","series_paused=true","series_id='"+otherSeries+"'","club_id=1"]) {
    await assert.rejects(sql("update games set "+change+" "+g));
  }
  try {
    assert.equal((await rows("delete from games "+g+" returning id")).length,0);
  } catch (error) {
    assert.match(error.message,/מנהל האתר|row-level security|permission denied/);
  }
  assert.equal(await value("select count(*) from club_busy_slots() where match_date="+day+" and scheduled_time='11:00'"),0);
  assert.equal(await value("select count(*) from club_busy_slots() where club_name='second'"),0);
  assert.equal(await value("select team_name from registrations where game_id='"+game+"'"),'evening');
  await as(0,3);
  assert.equal(await value("select count(id) from registrations"),0);
  const dateParts = (await rows("select "+day+" as match_date,league_day("+day+") as scheduled_day"))[0];
  assert.deepEqual(await rows(slot('13:00')), [{ ...dateParts, scheduled_time:'13:00', scheduled_end_time:'14:00', ...privateDetails }]);
  const publicGame = { ...dateParts, scheduled_time:'11:00', scheduled_end_time:'12:00',
    club_name:'second', club_logo:'⚽', scheduled_field:'grass' };
  assert.deepEqual(await rows(slot('11:00')), [publicGame]);
  assert.ok(await value("select count(*) from club_busy_slots() where club_name='second' and scheduled_time='05:00'")>=5);
  assert.ok(await value("select count(*) from club_busy_slots() where club_name='ירכא ליג'")>0);

  await as(3,3);
  assert.deepEqual(await rows(slot('11:00')), [publicGame]);
  const clash = await value(request(day,null,'11:30','12:30'));
  const overlaps = await value(request(null,2,'05:30','06:30'));
  await as(1,3);
  await assert.rejects(sql("insert into registrations(team_name,game_id,status) values ('other game','"+game+"','pending')"),/לא נמצא/);
  await assert.rejects(sql(decide(clash,true)), /תפוס|conflicting/);
  await assert.rejects(sql(decide(overlaps,true)), /תפוס|conflicting/);
  assert.equal(await value("select count(*) from club_field_requests where status='pending'"),2);
  assert.equal(await value("select count(*) from games where club_id=3"),0);
  await assert.rejects(sql("select league_series_active('"+series+"',false)"));
  await assert.rejects(sql("insert into games(series_id,occurrence,game_date,start_time,end_time) values ('"+series+"',"+day+","+day+",'00:01','01:00')"));
  await as(1,2);
  await sql("update games set start_time='11:20' "+g);
  assert.equal(await value("select scheduled_time from registrations where game_id='"+game+"'"),'11:20');
  await sql("update games set cancelled=true "+g);
  await as(1,3);
  assert.equal((await rows(slot('11:20'))).length,0);
  await sql(decide(clash,true));

  await as(1,2);
  const last = await value("select id from games where series_id='"+series+"' order by occurrence desc limit 1");
  await sql("reset role;delete from registrations where game_id='"+last+"';delete from games where id='"+last+"';update clubs set frozen=true where id=2");
  const count = () => value("select count(*) from games where series_id='"+series+"'");
  const before = await count();
  await cron();
  assert.equal(await count(),before);
  await as(0,3);
  const frozen = await rows("select club_name,club_logo,scheduled_field from club_busy_slots() where scheduled_time='05:00'");
  assert.ok(frozen.length>0);
  for (const item of frozen) assert.deepEqual(item,privateDetails);
  await as(2,2);
  await assert.rejects(sql(request(null,4,'17:30','19:30')));
  assert.equal(await value("select count(*) from club_busy_slots()"),0);
  await sql("reset role;update clubs set frozen=false where id=2");
  await cron();
  assert.equal(await count(),before+1);
  assert.equal(await value("select count(*) from clubs_audit where action='club_field_requests.update' and club_id=2"),3);
  assert.equal(await value("select count(*) from games g join registrations r on r.game_id=g.id where g.club_id<>r.club_id"),0);
  await as(1,2);
  await sql("select league_series_active('"+series+"',false)");
  await as(1,3);
  assert.equal(await value("select count(*) from club_busy_slots() where scheduled_time='05:00' and match_date>"+today),0);
  await sql(decide(overlaps,true));
  await as(1,2);
  await assert.rejects(sql("select league_series_active('"+series+"',true)"), /תפוס|conflicting/);
});
