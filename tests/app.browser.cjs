const fs=require('node:fs'),path=require('node:path'),{test}=require('node:test'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
function simulatedData(){
const date=new Date();const today=[date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
const event={id:'11111111-1111-4111-8111-111111111111',game_date:'2099-01-23',end_time:'22:00',opens_at:null,series_id:'s',title:'משחק דוגמה',start_time:'20:00',max_players:18,status:'open',field:'מגרש לדוגמה'};
const players=Array.from({length:15},(_,i)=>({id:'p'+i,full_name:'שחקן '+(i+1),age_years:23+(i%3)*6,age_recorded_on:'2098-05-01',pos:['GK','DEF','MID','ATT','ATT','DEF','MID'][i%7],status:'approved',rating:2+(i%4),ratings_count:2,strong_foot:'right'}));
const db=window.testdb={games:[event,{...event,id:"second",game_date:"2099-01-24"}],league_series:[],league_declines:[],players,game_signups:players.slice(0,12).map(t=>({game_id:event.id,player_id:t.id})),members:[],registrations:[{id:'reg',team_name:'קבוצת ניסיון',captain_name:'קפטן',preferred_day:'שלישי',scheduled_day:'שלישי',scheduled_time:'20:00',scheduled_end_time:'22:00',status:'approved',match_date:today,created_at:new Date().toISOString()}],app_settings:[{key:'open_registration',value:true}]};
const state=window.scenario={admin:false,today,updates:[],votes:{},managerVotes:{},writes:[],broken:false,callbacks:{},member:players[12]};
if(sessionStorage.getItem('incomplete')){
 state.member={...state.member,needs_age:true,needs_foot:true};
 sessionStorage.removeItem('incomplete');
}
state.alerts=[];
if(window.startAsManager){state.admin=true;state.alerts=window.startAsManager;}
if(window.benchFixture)window.benchFixture(state,db);
const getSession=()=>({data:{session:state.admin?{user:{id:'local-admin'}}:null}});
db.club_field_requests=window.fieldRequestRows||[];
window.supabase={createClient(url,key,options){state.scope=options.global.headers['x-client-info'];
 if(window.sessionFixture)window.sessionFixture(state,options.auth);
 return {
auth:{getSession:async()=>getSession(),onAuthStateChange(cb){state.userEvent=cb;return {data:{subscription:{unsubscribe(){}}}}},
 async signInWithOtp({options}){state.loginRedirect=options.emailRedirectTo;return {error:null};},
 async signOut(args){state.signOutCalls=(state.signOutCalls||0)+1;state.signOutScope=args?.scope;
   state.admin=false;state.userEvent('SIGNED_OUT',null);return {error:null};},
 async setSession(){state.admin=true;const session=getSession().data.session;state.userEvent('SIGNED_IN',session);return {data:{session}};}},
functions:{async invoke(name,{body}){
 state.deviceCalls=(state.deviceCalls||0)+1;
 if(name!=='club-device'||body.club!==LeagueClub.current().id||body.ticket!==state.expectedDevice||body.phone!=='0501234567')return {error:true};
 return {data:{access_token:'fixture',refresh_token:'fixture'}};
}},
channel:()=>({on(ev,f,cb){state.callbacks[f.table]=cb;return this},subscribe(){return this}}),removeChannel(){},
from(table){
 if(table==='club_field_requests'){
   const filter={};
   return {
     select(columns){(state.requestColumns||=[]).push(columns);return this;},
     eq(k,v){filter[k]=v;return this;},order(){return this;},limit(){return this;},
     then(res){return Promise.resolve({data:db[table].filter(r=>Object.entries(filter).every(([k,v])=>r[k]===v))
       .slice(0,window.pageSize).map(r=>({...r})),error:null}).then(res);}
   };
 }
 if(table==='app_settings')state.rawSettings=(state.rawSettings||0)+1;
 async function upsert(row,opts){
   state.settingWrite={table,row,opts};
   db[table]=db[table].filter(s=>s.key!==row.key).concat(row);
   return {error:null};
 }
 let action='',args;return {upsert,select(){return this},eq(){return this},is(){return this},single(){return this},order(){return this},limit(){return this},gte(){return this},in(){return this},lte(){return this},range(){return this},update(x){action='update';args=x;return this},then(res){if(action==='update'){state.updates.push({table,num:args.teams?.map(t=>t.players.length)});Object.assign(db[table][0],args)}return Promise.resolve({data:JSON.parse(JSON.stringify(db[table])),error:null}).then(res)}}},
async rpc(name,args){
 if(window.pairFixture&&['request_club_device','club_device_request_status'].includes(name))return window.pairFixture(name,args);
 if(name==='set_owner_captain' && window.captainFixture)return window.captainFixture(args);
 if(name==='club_booking_options'){
   state.bookingReads=(state.bookingReads||0)+1;
   return {data:db.app_settings.filter(s=>['open_registration','field_name','teams'].includes(s.key))};
 }
 if(name==='owner_home_clubs'||name==='admin_clubs')state.clubAdminQueries=(state.clubAdminQueries||0)+1;
 if(name==='club_context')return {data:window.clubFixture?.(args) || {id:1,owner:state.admin,manager:state.admin,name:'ירכא ליג',logo:'⚽',color:'#bbf76a',frozen:false}};
 if(name==='owner_home_clubs')return {data:window.homeClubs || [LeagueClub.current()]};
 if(name==='admin_clubs' && state.clubReadError)return {error:{message:'offline'}};
 if(name==='admin_clubs')return {data:{owner:LeagueClub.current().owner,clubs:[{...LeagueClub.current(),...state.editedClub,players:15,games:2,
   requests:db.club_field_requests.filter(row=>row.status==='pending').length,managers:[]}]}};
 if(name==='admin_save_club'){
   if(state.saveFailure)return {error:{code:'40001'}};
   state.editedClub={name:args.p_name,logo:args.p_logo,color:args.p_color};
   return {data:args.p_club};
 }
 if(name==='club_field_decide'){
   (state.decisions||=[]).push(args);
   const request=db.club_field_requests.find(r=>r.id===args.p_id);
   request.status=args.p_approve?'approved':'rejected';
   for(const row of state.alerts)if(row.target_id===request.id)row.status=request.status;
   return {error:null};
 }
 if(name==='claim_club_management')return {data:0};
 if(name==='club_member_lookup')return {data:db.members.find(row=>row.phone===args.p_phone)||null};
 if(name==='club_busy_slots')return {data:window.busySlots||[]};
 if(name==='league_reminder_key')return {data:btoa(String.fromCharCode(4)+'x'.repeat(64)).replace(/=/g,'')};
 if(['league_report_subscribed','league_report_subscribe','league_report_unsubscribe'].includes(name)){
   if(args.p_phone!=='0501234567'||(args.p_endpoint||args.p_subscription?.endpoint)!=='https://fcm.googleapis.com/mock')return {error:{code:'42501'}};
   if(name==='league_report_subscribed')return {data:sessionStorage.getItem('mock-report')==='enabled'};
   if(name==='league_report_subscribe')sessionStorage.setItem('mock-report','enabled');
   else sessionStorage.removeItem('mock-report');
   return {data:true};
 }
 if(name==='league_next_match'){
   state.matchCalls=(state.matchCalls||0)+1;
   if(state.noMatchData)return {error:{message:'Lost connection'}};
   const g=db.games.find(g=>!g.cancelled&&!g.series_paused);
   return {data:g?[{...g,signup_count:db.game_signups.filter(s=>s.game_id===g.id).length,server_now:new Date().toISOString()}]:[]};
 }
 if(name==='admin_recent_alerts')return {data:state.alerts.filter(a=>!args?.p_id||a.id===args.p_id).map(a=>({...a}))};
 if(name==='admin_device_test_status')return {data:null};
 if(name==='admin_device_test'&&state.admin&&args.p_endpoint==='fixture'){
   state.testRequests=(state.testRequests||0)+1;
   return {data:{id:'demo',due_at:new Date(Date.now()+20000).toISOString(),state:'scheduled'}};
 }
 if(name==='admin_game_promotions')return state.admin?{data:state.promotions||[]}:{error:{code:'42501'}};
 if(name==='admin_match_tasks'){
   if(!state.admin)return {error:{code:'42501'}};
   if(state.tasksFailed)return {error:{code:'503'}};
   const matches=(state.tasks||[]).filter(g=>!args.p_game||args.p_game===g.id);
   return {data:structuredClone(args.p_game?{matches}:{matches,requests:state.requests||[],tasks:state.taskRows||[]})};
 }
 if(name==='admin_set_task_done'){
   if(!state.admin)return {error:{code:'42501'}};
   (state.taskWrites??=[]).push(structuredClone(args));
   if(state.taskWriteFails)return {error:{code:'503'}};
   const task=state.taskRows?.find(r=>r.kind===args.p_kind&&r.game_id===args.p_game);
   if(!task||task.version!==args.p_version)return {error:{code:'40001'}};
   task.done=args.p_done;
   sessionStorage.setItem('mock-task-rows',JSON.stringify(state.taskRows));
   return {data:true};
 }
 if(name==='admin_snapshot_status')return {data:{latest:'2026-12-27T01:20:00Z',fresh:true}};
 if(name==='admin_match_digest')return {data:state.digest};
 if(name==='admin_game_attendance'||name==='admin_set_attendance'||name==='admin_mark_roster_present'){
   if(!state.admin)return {error:{code:'42501'}};
   const marks=(state.marks??={})[args.p_game]??={};
   const game=db.games.find(g=>g.id===args.p_game);
   const registered=db.game_signups.filter(s=>s.game_id===game.id);
   if(name==='admin_mark_roster_present'){
     state.bulk=args;
     for(const id of args.p_expected)marks[id]='present';
     const info=state.tasks.find(g=>g.id===game.id);
     info.unmarked=0;
     info.present+=args.p_expected.length;
     return {data:{marked:args.p_expected.length}};
   }
   if(name==='admin_set_attendance'){
     marks[args.p_player]=args.p_status;
     return {data:{ok:true}};
   }
   return {data:registered.map(({player_id:id},i)=>({id,full_name:players.find(p=>p.id===id).full_name,
     bench:i>=game.max_players,attendance:marks[id]??null}))};
 }
 if(name==='league_my_promotion')return {data:state.promotion||null};
 if(name==='league_answer_promotion'){
   if(!state.promotion || args.p_promotion!==state.promotion.id || args.p_phone!=='0501234567' || args.p_game!==event.id)
     return {error:{code:'22023'}};
   state.answer=args;
   if(args.p_accept)state.promotion.confirmed=true;
   else {
     state.promotion=null;
     db.game_signups=db.game_signups.filter(x=>x.player_id!==state.member.id);
   }
   return {data:true};
 }
 if(name==='admin_alerts_read'){
   for(const a of state.alerts)if(args.p_ids.includes(a.id))a.read_at=new Date().toISOString();
   return {data:null};
 }
 if(name==='club_device_ready'&&window.deviceReadyFixture)return window.deviceReadyFixture(args);
 if(name==='club_device_ready')return {data:!!state.expectedDevice && args.p_device===state.expectedDevice};
 if(name==='league_register'||name==='league_register_device'){
   const {p_device,...signup}=args;state.sent=signup;state.registeredDevice=p_device;
   state.member={...(state.memberForSignup||players[12]),needs_age:false,needs_foot:false};
   return {data:{...state.member,device_bound:!!state.bindDevice}};
 }
 if(['league_redeem_code','league_request_code','league_forget_device','admin_profile_code'].includes(name))throw Error('Obsolete player code RPC');
 if(name==='admin_team_peer_averages'){
   state.teamPeerCalls=(state.teamPeerCalls||0)+1;
   return {error:{message:'Team sharing must not depend on a second rating source'}};
 }
 if(name==='admin_rounds'){
   state.roundReads=(state.roundReads||0)+1;
   return {data:{game_id:args.p_game,team_count:3,rounds:[],queue:[1,2,3],revision:0,finalized:false,started:true,ended:true}};
 }
 if(name==='admin_report_context'){
   if(!state.admin)return {error:{code:'42501'}};
   const rows=(await this.rpc('admin_match_win_review')).data.filter(r=>r.game_id===args.p_game);
   return {data:{rows,team_count:3,rounds:[],finalized:false,history:{},elapsed_minutes:120,duration_minutes:120,
     unmarked:state.reviewRows?0:2,token:['v',1],...state.auditData}};
 }
 if(name==='admin_checked_report'){
   if(!state.admin)return {error:{code:'42501'}};
   state.checked=args;
   if(state.reviewRows){
     const row=state.reviewRows.find(r=>r.player_id===args.p_player && r.game_id===args.p_game);
     row.approved=true;row.revision++;
     return {data:{id:args.p_player}};
   }
   const {p_token,...rest}=args;
   return this.rpc('league_save_report',{...rest,p_admin:true,p_access:null});
 }
 if(name==='admin_match_win_review'){
   if(!state.admin)return {error:{code:'42501'}};
   state.reviewReads=(state.reviewReads||0)+1;
   if(state.reviewRows)return {data:structuredClone(state.reviewRows)};
   const g=state.history?.[0];
   return {data:g?.report?[{player_id:state.member.id,full_name:state.member.full_name,...g,...g.report,
     team_no:1,team_count:3,conflict:false,team_wins:g.report.wins,approved_wins:g.report.approved?g.report.wins:null,
     snapshot:'test-'+g.report.revision}]:[]};
 }
 if(['league_profile','league_save_profile','league_save_report'].includes(name)){
   if(args.p_admin?!state.admin:args.p_access!=='0501234567')return {error:{code:'42501'}};
   if(name==='league_profile')state.profileReads=(state.profileReads||0)+1;
   if(name==='league_save_profile')state.patch=args.p_patch;
   if(name==='league_save_report'){
     state.lastSave=args;
     const g=state.history?.find(t=>t.game_id===args.p_game);
     if(!g||!['registered','waiting','present'].includes(g.state)||(args.p_admin&&g.state!=='present'))return {error:{code:'22023'}};
     if(!args.p_admin&&!g.can_report)return {error:{code:'P2402',message:'private-error'}};
     if(args.p_revision!==(g.report?.revision||0))return {error:{code:'40001'}};
     g.state='present';g.report={...args.p_stats,approved:args.p_admin,revision:args.p_revision+1};
   }
   const profile={...players.find(t=>t.id===args.p_player),created_at:'2026-05-03',age:29,phone:'0501234567',history:structuredClone(state.history||[]),peer_count:14,rated_count:2,...state.patch};
   if(!args.p_admin){delete profile.rating;delete profile.ratings_count;}
   return {data:profile};
 }
 if(name==='admin_peer_rating_table'){
   if(!state.admin)return {error:{code:'42501'}};
   return {data:players.map(({id,full_name})=>({full_name,peer_average:state.votes[id]??null,peer_count:state.votes[id]?1:0}))};
 }
 if(name==='admin_rating_progress'){
   state.progressCalls=(state.progressCalls||0)+1;
   if(!state.admin)return {error:{code:'42501'}};
   return {data:players.map(({id,full_name})=>({id,full_name,rated_ids:id===state.member?.id?Object.keys(state.votes):[]}))};
 }
 if(name==='player_my_ratings'||name==='admin_my_ratings'){
   if(name==='player_my_ratings' && 'p_access' in args)return {error:{code:'42501'}};
   const ratings=name==='admin_my_ratings'?state.managerVotes:state.votes;
   return {data:Object.entries(ratings).map(([target_id,score])=>({target_id,score}))};
 }
 if(name==='admin_rate_player'||name==='player_rate'){
   const admin=name==='admin_rate_player';
   state.writes.push([name,args]);
   if(state.noSave||admin&&!state.admin)return {error:{message:'לא נשמר'}};
   (admin?state.managerVotes:state.votes)[args.p_target]=args.p_score;
   return {data:{ok:true}};
 }
 if(name==='league_teammate_match'){
   if(args.p_access!=='0501234567'||args.p_player!==state.member.id)return {error:{code:'42501'}};
   const queue=db.game_signups.filter(s=>s.game_id===event.id).map(s=>s.player_id);
   return {data:{game_id:event.id,game_date:event.game_date,start_time:event.start_time,registered:queue.includes(args.p_player),
     players:players.filter(p=>queue.includes(p.id)&&p.id!==args.p_player).map(({id,full_name})=>({id,full_name,bench:false}))}};
 }
 if(name==='league_teammate_preferences'||name==='league_save_teammate_preferences'){
   if(args.p_access!=='0501234567'||args.p_player!==state.member.id)return {error:{code:'42501'}};
   if(args.p_selected)state.preferred=args.p_selected;
   return {data:{choices:players.filter(p=>p.id!==state.member.id).map(({id,full_name})=>({id,full_name})),
     selected:state.preferred||[]}};
 }
 if(name==='admin_lineup_versions')return {data:state.versions||[]};
 if(name==='admin_restore_lineup_version'){
   const g=db.games.find(g=>g.id===args.p_game);
   const saved=state.versions.find(v=>v.version_id===args.p_teams.version_id);
   if(!saved || !saved.can_restore || args.p_teams.head_id!==saved.head_id)return {error:{code:'40001'}};
   state.restore=args;
   g.teams=structuredClone(saved.teams);
   state.afterLineup?.(g);
   return {data:true};
 }
 if(name==='admin_previous_lineup'||name==='admin_change_lineup'){
   if(!state.admin)return {error:{code:'42501'}};
   const {p_game,p_action,p_expected,p_teams}=args;
   const game=db.games.find(g=>g.id===p_game);
   if(!game)return {error:{code:'22023'}};
   const current=game.teams??null;
   const history=state.lineupHistory??={};
   const previous=history[p_game]??null;
   const json=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
     ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
   const same=(a,b)=>json(a)===json(b);
   const roster=db.game_signups.filter(s=>s.game_id===p_game).slice(0,game.max_players).map(s=>s.player_id).sort();
   const fits=teams=>teams?.length===(game.max_players===24?4:3)&&
     same(teams.flatMap(t=>t.players.map(m=>m.id)).sort(),roster);
   if(name==='admin_previous_lineup')return {data:{
     teams:same(current,previous)?null:structuredClone(previous),can_restore:!same(current,previous)&&fits(previous)
   }};
   if(!same(current,p_expected)||
      !(p_action==='clear'&&current&&p_teams===null||p_action==='edit'&&current&&fits(p_teams)||
        p_action==='restore'&&same(previous,p_teams)&&fits(previous)))return {error:{code:'40001'}};
   if(current)history[p_game]=structuredClone(current);
   game.teams=structuredClone(p_teams);
   state.afterLineup?.(game);
   (state.lineupChanges??=[]).push(p_action);
   return {data:true};
 }
 if(name==='admin_select_balanced_lineup'){
   if(!state.admin)return {error:{code:'42501'}};
   state.lineupChoices=args.p_lineups;
   const scores=args.p_lineups.map(groups=>{
     const team=groups.find(g=>g.includes(state.member.id));
     return (state.preferred||[]).filter(id=>team?.includes(id)).length;
   });
   return {data:scores.indexOf(Math.max(...scores))};
 }
 if(name==='players_public')return state.broken?{error:{message:'simulated network failure'}}:
   {data:players.map(({age_years,age_recorded_on,strong_foot,...rest})=>{
     const x=state.votes[rest.id],y=state.managerVotes[rest.id];
     if(!state.admin)return {...rest,rating:null,ratings_count:0};
     return !x&&!y?rest:{...rest,rating:((x||0)+2*(y||0))/((x?1:0)+(y?2:0)),ratings_count:(x?1:0)+(y?1:0)};
   })};
 if(name==='player_lookup')return {data:state.member};if(name==='game_join'){db.game_signups.push({game_id:event.id,player_id:state.member.id});return {data:{ok:true,bench:0}}}if(name==='game_leave'){db.game_signups=db.game_signups.filter(x=>x.player_id!==state.member.id);return {data:{ok:true}}}return {data:[]}}
}}}
}

const base='https://league.example/';
async function routeFixture(p){
 await p.route('**/*',route=>{
 const u=new URL(route.request().url());
 if (u.hostname==='cdn.jsdelivr.net'){
   if(u.pathname.includes('supabase')) return route.fulfill({contentType:'application/javascript',body:'('+simulatedData.toString()+')()'});
   const lib=u.pathname.includes('react-dom')?'react-dom':'react';
   return route.fulfill({path:path.join(path.dirname(require.resolve(lib)),'umd',lib+'.production.min.js')});
 }
 if (u.origin+'/'===base && /^\/[\w.-]*$/.test(u.pathname))return route.fulfill({path:path.resolve(u.pathname==='/'?'index.html':u.pathname.slice(1))});
 return route.abort();
 });
}
const mainId='11111111-1111-4111-8111-111111111111';
test('captain armbands follow club identity, allow only owner to link a player and never follow names',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH}); t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:330,height:760}});p.setDefaultTimeout(4800);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await routeFixture(p);
 await p.addInitScript(()=>{
   window.startAsManager=[];
   window.benchFixture=(_,db)=>{db.players[0].full_name=db.players[1].full_name;};
   window.clubFixture=()=>{
     const id=LeagueClub.current().id;
     return {id,manager:true,owner:id===1,name:'מועדון '+id,logo:'⚽',color:'#bdf775',frozen:false,
       captains:id===1?(window.badges||{p1:'manager'}):{p0:'manager'}};
   };
   window.captainFixture=({p_player})=>{
     if(window.failCaptain)return {error:{code:'42501'}};
     window.badges=p_player?{p1:'manager',[p_player]:'owner'}:{p1:'manager'};
     return {data:null};
   };
 });
 const click=name=>p.getByRole('button',{name}).first().click();
 const openPlayer=async()=>{
   await click(/^שחקנים ודירוגים$/);await click(/כרטיסי שחקנים/);
   await p.locator('#league-player-p0').getByRole('button',{name:/כרטיס שחקן/}).click();
   await p.locator('.yfp-identity').waitFor();
 };
 await p.goto(base);
 await p.locator('.yfc-active .yfc-captain-owner').waitFor();
 assert.equal(await p.locator('.yfc-active .yfc-captain-manager').count(),0);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await click(/ניהול$/);await openPlayer();
 const band=p.locator('.yfp-identity .yfc-captain-owner');
 assert.equal(await band.count(),0);
 p.on('dialog',d=>d.accept());
 await p.evaluate(()=>window.failCaptain=true);
 await click(/שיוך סרט זהב/);
 await p.locator('.yfc-captain-settings [role=alert]').waitFor();
 assert.equal(await band.count(),0);
 await p.evaluate(()=>window.failCaptain=false);
 await click(/שיוך סרט זהב/);
 await band.waitFor();await click(/^חזרה$/);
 await p.locator('#league-player-p0 .yfc-captain-owner').waitFor();
 await p.locator('#league-player-p1 .yfc-captain-manager').waitFor();
 assert.equal(await p.locator('[id^="league-player-p"] .yfc-captain').count(),2);
 await p.locator('#league-player-p0').getByRole('button',{name:/כרטיס שחקן/}).click();
 await click(/הסרת סרט הזהב/);await band.waitFor({state:'detached'});
 await p.goto(base+'?club=2&manage=1');
 await p.locator('.yfc-active .yfc-captain-manager').waitFor();
 await openPlayer();
 await p.locator('.yfp-identity .yfc-captain-manager').waitFor();
 assert.equal(await p.locator('.yfc-captain-owner,.yfc-captain-settings').count(),0);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 assert.deepEqual(errors,[]);
});
test('one phone registers in a second club independently and switches back via a fresh player link',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:330,height:760}});p.setDefaultTimeout(5500);
 await routeFixture(p);
 await p.addInitScript(()=>{
   window.clubFixture=()=>{
     const id=LeagueClub.current().id;
     return {id,name:'מועדון '+id,logo:'⚽',color:'#bbf76a',manager:false,owner:false};
   };
   window.benchFixture=(state,db)=>{
     if(new URLSearchParams(location.search).get('club')==='2'){
       state.member=null;state.memberForSignup={...db.players[12],id:'new',status:'pending',full_name:'שחקן חדש'};
     }
   };
 });
 const click=re=>p.getByRole('button',{name:re}).first().click();
 const picker=p.getByRole('combobox',{name:/הקבוצות שלי/});
 const active=p.locator('.yfc-active');
 async function checkPlayerClub(id){
   await picker.waitFor();
   assert.equal(await picker.inputValue(),String(id));
   assert.equal(await picker.evaluate(el=>el.selectedOptions[0].label),'מועדון '+id);
   assert.equal(await active.locator('.yfh-club .yfh-tools select').count(),1);
   assert.equal(await active.locator('.yfh-logo').textContent(),'⚽');
   assert.equal(await active.locator('strong,button,a,.yfh-invite').count(),0);
   assert.doesNotMatch(await active.textContent(),/מנהל|וואטסאפ/);
   assert.ok((await active.boundingBox()).height<=54);
   assert.equal(await p.evaluate(()=>scenario.clubAdminQueries||0),0);
   assert.equal(await p.evaluate(()=>LeagueClub.current().manager||LeagueClub.current().owner),false);
 }
 await p.goto(base+'?club=1');
 await active.locator('strong').waitFor();
 assert.equal(await picker.count(),0);
 await click(/הרשמה לליגה/);
 await p.locator('#player-phone-input').fill('+972 50-1234567');await click(/המשך/);
 await p.getByText(/שלום שחקן 13/).first().waitFor();
 await p.goto(base+'?club=2');
 await click(/הרשמה לליגה/);
 await p.locator('#player-phone-input').fill('0501234567');await click(/המשך/);
 await p.locator('#new-player-name').fill('שחקן חדש');
 await p.locator('#new-player-age').fill('34');
 await click(/^שתיהן$/);await click(/^שלח הרשמה$/);
 await p.getByText(/ממתין לאישור.*מועדון 2/).waitFor();
 assert.equal(await p.evaluate(()=>scenario.sent.p_phone),'0501234567');
 await p.goto(base+'?club=2');
 await checkPlayerClub(2);
 assert.match(await picker.textContent(),/מועדון 1/);
 assert.doesNotMatch(await picker.textContent(),/0501234567|שחקן חדש/);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await picker.selectOption('1');
 await p.waitForURL(base+'?club=1');
 await checkPlayerClub(1);
 assert.equal(await p.evaluate(()=>scenario.scope),'yarka-club/1');
 assert.match(await picker.textContent(),/מועדון 2/);
 await click(/הרשמה לליגה/);
 await p.getByText(/שלום שחקן 13/).first().waitFor();
 assert.equal(await p.getByText(/ממתין לאישור.*מועדון 2/).count(),0);
});
test('player switcher rechecks remembered identity after another person uses the same device',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage();p.setDefaultTimeout(4500);
 await routeFixture(p);
 await p.addInitScript(()=>{
   localStorage.setItem('ym_player_phone','0501234567');
   localStorage.setItem('ym_player_phone:club:2','0501234567');
   localStorage.setItem('ym_player_phone:club:3','0500000000');
 });
 await p.goto(base);
 const picker=p.getByRole('combobox',{name:/הקבוצות שלי/});
 await picker.waitFor();
 assert.equal(await picker.locator('option[value="2"]').textContent(),'קבוצה 2');
 assert.equal(await picker.locator('option[value="3"]').count(),0);
 await p.evaluate(()=>localStorage.setItem('ym_player_phone:club:2','0500000000'));
 await picker.selectOption('2');
 await picker.waitFor({state:'hidden'});
 assert.equal(await p.locator('.yfc-active strong').textContent(),'ירכא ליג');
 assert.equal(p.url(),base);
 await p.reload();
 await picker.waitFor();
 await p.evaluate(()=>{
   localStorage.setItem('ym_player_phone','0500000000');
   window.dispatchEvent(new StorageEvent('storage',{key:'ym_player_phone'}));
 });
 await picker.waitFor({state:'hidden'});
});
test('the weekly schedule shows other clubs to visitors without exposing registration controls',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:360,height:780},timezoneId:'Asia/Jerusalem'});p.setDefaultTimeout(6000);
 await routeFixture(p);
 await p.addInitScript(()=>{
   window.benchFixture=(state,db)=>{
     const slot={match_date:state.today,scheduled_day:'שלישי',scheduled_time:'18:00',scheduled_end_time:'19:00'};
     window.busySlots=[{...slot,club_name:'כדורגל אורח',club_logo:'🦁',scheduled_field:'מגרש הדשא'},
       {...slot,scheduled_time:'19:00',scheduled_end_time:'20:00',club_name:null}];
     db.registrations[0].game_id=db.games[0].id;
   };
 });
 await p.goto(base);
 await p.getByText('לוח המשחקים השבועי').waitFor();
 const list=p.locator('.league-list');
 const other=list.getByRole('button',{name:/כדורגל אורח/});
 await other.waitFor();
 assert.equal(await other.isDisabled(),true);
 assert.match(await other.innerText(),/מגרש הדשא/);
 assert.match(await other.innerText(),/18:00/);
 assert.equal(await list.getByRole('button',{name:/המגרש תפוס/}).isDisabled(),true);
 assert.equal(await list.getByRole('button',{name:/פרטים והרשמה/}).isEnabled(),true);
 assert.equal(await p.getByRole('combobox',{name:'מעבר בין קבוצות'}).count(),0);
});
test('site owner changes clubs directly from home with a fresh scoped calendar, no management redirect',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:330,height:760}});p.setDefaultTimeout(5500);
 await routeFixture(p);
 await p.addInitScript(()=>{
   window.startAsManager=[];
   localStorage.setItem('ym_player_phone','0501234567');
   localStorage.setItem('ym_player_phone:club:2','0501234567');
   window.homeClubs=[1,2].map(id=>({id,name:'מועדון '+id,logo:'⚽',color:'#bbf76a',frozen:false}));
   window.clubFixture=()=>({...homeClubs[LeagueClub.current().id-1],manager:true,owner:true});
 });
 await p.goto(base);
 const picker=p.getByRole('combobox',{name:'מעבר בין קבוצות'});
 await picker.selectOption('2');
 await p.waitForURL(base+'?club=2');
 await picker.waitFor();
 assert.equal(await picker.evaluate(el=>el.selectedOptions[0].label),'מועדון 2');
 assert.equal(await p.locator('.yfc-active button').count(),0);
 assert.equal(await p.getByRole('combobox',{name:/הקבוצות שלי/}).count(),0);
 assert.equal(p.url(),base+'?club=2');
 assert.equal(await p.evaluate(()=>scenario.scope),'yarka-club/2');
 await p.getByRole('button',{name:'הרשמה לליגה'}).waitFor();
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await picker.selectOption('1');
 await p.waitForURL(base+'?club=1');
 await picker.waitFor();
 assert.equal(await picker.evaluate(el=>el.selectedOptions[0].label),'מועדון 1');
 assert.equal(await p.evaluate(()=>scenario.scope),'yarka-club/1');
});
test('a manager readiness check in progress does not swallow a tap on Managers after appointment',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:355,height:790}});p.setDefaultTimeout(5000);
 await routeFixture(p);
 await p.addInitScript(ticket=>{
   localStorage.setItem('ym_player_phone:club:2','0501234567');
   localStorage.setItem('ym_player_registration_device:club:2',ticket);
   window.clubFixture=()=>({id:2,manager:scenario.admin,owner:false,name:'קבוצת הדגמה',logo:'⚽',color:'#bbf76a'});
   window.deviceReadyFixture=({p_device})=>window.finishOldCheck
     ? {data:p_device===scenario.expectedDevice}
     : new Promise(resolve=>{window.finishOldCheck=()=>resolve({data:false});});
 },mainId);
 await p.goto(base+'?club=2');
 await p.waitForFunction(()=>!!window.finishOldCheck);
 await p.evaluate(ticket=>{scenario.expectedDevice=ticket;},mainId);
 await p.getByRole('button',{name:/מנהלים$/}).first().click();
 await p.evaluate(()=>window.finishOldCheck());
 await p.locator('.yfc-active .yfc-captain-manager').waitFor();
 await p.getByRole('heading',{name:'פאנל ניהול'}).waitFor();
 assert.equal(await p.evaluate(()=>scenario.deviceCalls),1);
 assert.equal(await p.evaluate(()=>LeagueRemember(window).player.device()),null);
});

test('a failed manager activation can retry a temporary network error on the original device',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:340,height:740}});p.setDefaultTimeout(5000);
 await routeFixture(p);
 await p.addInitScript(ticket=>{
   localStorage.setItem('ym_player_phone:club:2','0501234567');
   localStorage.setItem('ym_player_registration_device:club:2',ticket);
   window.clubFixture=()=>({id:2,manager:scenario.admin,owner:false,name:'קבוצת הדגמה',logo:'⚽',color:'#bbf76a'});
   window.deviceReadyFixture=()=>scenario.networkDown?{error:{message:'offline'}}:{data:true};
 },mainId);
 await p.goto(base+'?club=2');
 const retry=p.getByRole('button',{name:'בדיקת המינוי מחדש'});
 await retry.waitFor();
 assert.equal(await p.evaluate(()=>scenario.admin),false);
 assert.equal(await p.evaluate(()=>LeagueRemember(window).player.device()),mainId);
 await p.evaluate(()=>{scenario.networkDown=true;});
 await retry.click();
 await p.getByText(/לא ניתן לבדוק את המינוי/).waitFor();
 assert.equal(await p.evaluate(()=>scenario.deviceCalls),1);
 await p.evaluate(ticket=>{scenario.networkDown=false;scenario.expectedDevice=ticket;},mainId);
 await retry.click();
 await p.locator('.yfc-active .yfc-captain-manager').waitFor();
 assert.equal(await retry.count(),0);
 assert.equal(await p.evaluate(()=>scenario.deviceCalls),2);
});

test('the appointed player gets management only in the original registration browser using no email',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:355,height:790}});p.setDefaultTimeout(6500);
 await routeFixture(p);
 await p.addInitScript(()=>{
  window.clubFixture=()=>({id:2,manager:scenario.admin,owner:false,name:'קבוצת הדגמה',logo:'⚽',color:'#bbf76a'});
 });
 await p.goto(base+'?club=2');
 const click=re=>p.getByRole('button',{name:re}).first().click();
 await click(/הרשמה לליגה/);
 await p.evaluate(()=>{scenario.member=null;scenario.bindDevice=true;});
 await p.locator('#player-phone-input').fill('0501234567');await click(/המשך/);
 await p.locator('#new-player-name').fill('שחקן לדוגמה');
 await p.locator('#new-player-age').fill('34');
 await click(/^שתיהן$/);await click(/^שלח הרשמה$/);
 await p.waitForFunction(()=>!!window.scenario?.registeredDevice);
 const original=await p.evaluate(()=>scenario.registeredDevice);
 assert.match(original,/^[0-9a-f-]{36}$/);
 assert.equal(await p.evaluate(()=>LeagueRemember(window).player.device()),original);
 assert.equal(await p.evaluate(()=>scenario.deviceCalls||0),0);
 await p.reload();
 await p.locator('.yfc-active').waitFor();
 await p.evaluate(ticket=>{scenario.expectedDevice=ticket;window.dispatchEvent(new Event('focus'));},original);
 await p.locator('.yfc-active').getByText(/מנהל קבוצה/).waitFor();
 assert.equal(await p.evaluate(()=>scenario.deviceCalls),1);
 assert.equal(await p.evaluate(()=>LeagueRemember(window).player.device()),null);
 await click(/ניהול$/);await click(/הגדרות הקבוצה/);
 await p.getByText('הזמנת שחקנים לקבוצה').click();
 assert.equal(await p.getByLabel('קישור להצטרפות שחקנים').inputValue(),base+'?club=2');
 assert.equal(await p.getByText(/מינוי מנהל מתוך/).count(),0);
 assert.equal(await p.locator('input[type=email]').count(),0);
});

async function newDevicePage(t){
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>browser.close());
 const p=await browser.newPage({viewport:{width:330,height:760}});p.setDefaultTimeout(5200);
 await routeFixture(p);
 await p.addInitScript(()=>{
   window.clubFixture=()=>({id:2,manager:scenario.admin,owner:false,name:'מועדון לדוגמה',color:'#bbf76a',logo:'⚽'});
   window.pairFixture=(name,args)=>{
     if(name==='request_club_device'){
       scenario.request=args;
       return {data:{reference:'E18FA2',expires_at:new Date(Date.now()+900000).toISOString()}};
     }
     scenario.statusArgs=args;
     return scenario.offline?{error:true}:{data:scenario.decision||'pending'};
   };
 });
 await p.goto(base+'?club=2&manage=1');
 await p.getByRole('button',{name:'בקשת חיבור למכשיר הזה'}).click();
 await p.getByLabel('מספר הטלפון שנרשמת איתו').fill('+972 50-123-4567');
 await p.getByRole('button',{name:'שליחת בקשת חיבור'}).click();
 await p.getByText('E18FA2').waitFor();
 return p;
}

test('new device request survives refresh privately and needs owner approval to sign in',async t=>{
 const p=await newDevicePage(t);
 const proof=await p.evaluate(()=>scenario.request);
 assert.equal(proof.p_phone,'0501234567');
 assert.match(proof.p_device,/^[0-9a-f-]{36}$/);
 assert.equal(await p.evaluate(()=>scenario.deviceCalls||0),0);
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 assert.ok(!p.url().includes(proof.p_device));
 assert.ok(!(await p.evaluate(()=>JSON.stringify(localStorage))).includes(proof.p_device));
 await p.reload();
 await p.getByText('E18FA2').waitFor();
 await p.waitForFunction(()=>scenario.statusArgs);
 assert.deepEqual(await p.evaluate(()=>scenario.statusArgs),proof);
 await p.evaluate(()=>{scenario.offline=true;window.dispatchEvent(new Event('focus'));});
 await p.getByText(/לא הצלחנו לבדוק/).waitFor();
 await p.evaluate(ticket=>{scenario.offline=false;scenario.decision='approved';scenario.expectedDevice=ticket;
   window.dispatchEvent(new Event('online'));},proof.p_device);
 await p.getByRole('heading',{name:'פאנל ניהול'}).waitFor();
 assert.equal(await p.evaluate(()=>scenario.deviceCalls),1);
 assert.ok(!(await p.evaluate(()=>JSON.stringify(sessionStorage))).includes(proof.p_device));
});

test('new device request cannot sign in after rejection or expiry',async t=>{
 const p=await newDevicePage(t);
 for(const status of ['rejected','expired']){
   if(status==='expired'){
     await p.getByRole('button',{name:'שליחת בקשת חיבור'}).click();
     await p.getByText('E18FA2').waitFor();
   }
   await p.evaluate(state=>{scenario.decision=state;window.dispatchEvent(new Event('focus'));},status);
   await p.getByText(status==='rejected'?/הבקשה נדחתה/:/פג תוקף הבקשה/).waitFor();
   assert.equal(await p.evaluate(()=>scenario.deviceCalls||0),0);
   assert.ok(!(await p.evaluate(()=>JSON.stringify(sessionStorage))).includes('E18FA2'));
   await p.evaluate(()=>{scenario.decision=null;});
 }
});

test('a club manager can cancel an accidental sign out and deliberately leave this browser only',async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>browser.close());
 const p=await browser.newPage({viewport:{width:350,height:760}});p.setDefaultTimeout(4300);
 await routeFixture(p);
 await p.addInitScript(()=>{
   window.startAsManager=[];
   window.clubFixture=()=>({id:2,manager:scenario.admin,owner:false,name:'קבוצת ניסיון',color:'#bbf76a',logo:'⚽'});
 });
 await p.goto(base+'?club=2&manage=1');
 const panel=p.getByRole('heading',{name:'פאנל ניהול'});
 await panel.waitFor();
 let asked=false;
 p.once('dialog',async d=>{asked=true;await d.dismiss()});
 await p.locator('header button').filter({hasText:'🚪'}).first().click();
 assert.ok(asked,'logout requires explicit confirmation before disconnecting this manager');
 assert.ok(await panel.isVisible());
 assert.equal(await p.evaluate(()=>scenario.signOutCalls),undefined);
 p.once('dialog',d=>d.accept());
 await p.getByRole('button',{name:'יציאה מניהול במכשיר הזה'}).click();
 await p.locator('.yfc-active .yfc-captain-manager').waitFor({state:'detached'});
 assert.equal(await p.evaluate(()=>scenario.signOutCalls),1);
 assert.equal(await p.evaluate(()=>scenario.signOutScope),'local');
 assert.equal(await panel.count(),0);
});

test('a private replacement link needs a phone and explicit activation, never consumes on preview or on an owner device',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage();p.setDefaultTimeout(5200);await routeFixture(p);
 const link=base+'?club=1&manage=1#activate='+mainId;
 await p.goto(link);
 await p.getByText('הפעלת ניהול במכשיר הזה').waitFor();
 assert.ok(!p.url().includes(mainId));
 assert.equal(await p.evaluate(()=>scenario.deviceCalls||0),0);
 await p.evaluate(ticket=>{scenario.expectedDevice=ticket;},mainId);
 await p.getByLabel('מספר הטלפון של השחקן').fill('0501234568');
 await p.getByRole('button',{name:'הפעלת ניהול',exact:true}).click();
 await p.getByRole('alert').waitFor();
 assert.equal(await p.evaluate(()=>scenario.admin),false);
 await p.addInitScript(()=>{window.startAsManager=[];});
 await p.goto(base+'?club=1');
 await p.goto(link);
 await p.getByRole('heading',{name:'פאנל ניהול'}).waitFor();
 assert.equal(await p.evaluate(()=>scenario.deviceCalls||0),0);
});
test('club routing keeps player phones and cached calendar separate and follows a legacy game link',async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>browser.close());
 const p=await browser.newPage({viewport:{width:340,height:760}});p.setDefaultTimeout(6000);
 await routeFixture(p);
 await p.addInitScript(()=>{
   localStorage.setItem('ym_player_phone','0501234567');
   window.clubFixture=(args)=>{
     const id=LeagueClub.current().id;
     return args.p_game && id!==2 ? {redirect:2} : {id,manager:false,owner:false,name:'מועדון '+id,color:'#bbf76a',logo:'⚽'};
   };
 });
 await p.goto(base+'?game='+mainId);
 await p.locator('.yfc-active').getByText('מועדון 2').waitFor();
 assert.equal(await p.evaluate(()=>scenario.scope),'yarka-club/2');
 assert.equal(await p.evaluate(()=>LeagueRemember(window).player.read()),'');
 await p.evaluate(()=>LeagueRemember(window).player.save('0509999999'));
 await p.goto(base);
 await p.locator('.yfc-active').getByText('מועדון 2').waitFor();
 assert.equal(await p.evaluate(()=>LeagueRemember(window).player.read()),'0509999999');
 await p.goto(base+'?club=1');
 await p.locator('.yfc-active').getByText('מועדון 1').waitFor();
 assert.equal(await p.evaluate(()=>LeagueRemember(window).player.read()),'0501234567');
 assert.equal(await p.evaluate(()=>LeagueClub.scope('cache')),'cache');
});

test('manager enters another club as a player without carrying a manager session or signing out',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:355,height:740}});p.setDefaultTimeout(4500);
 await routeFixture(p);
 await p.addInitScript(()=>{
   window.sessionFixture=(state,auth)=>{
     state.storageKey=auth.storageKey||'primary';
     state.admin=state.storageKey==='primary';
   };
   window.clubFixture=()=>{
     const id=LeagueClub.current().id;
     if(scenario.admin && id!==1)return {denied:true,home:1};
     return {id,manager:scenario.admin,owner:false,name:'מועדון '+id,logo:'⚽',color:'#bbf76a'};
   };
 });
 for(const id of [2,3]){
   await p.goto(base+'?club='+id);
   await p.locator('.yfc-active').getByText('מועדון '+id).waitFor();
   assert.equal(await p.evaluate(()=>LeagueClub.current().manager),false);
   assert.equal(await p.evaluate(()=>scenario.storageKey),'yfl-club-session-'+id);
   await p.getByRole('button',{name:/הרשמה לליגה/}).first().click();
   await p.locator('#player-phone-input').waitFor();
 }
 await p.goto(base+'?club=1&manage=1');
 await p.getByRole('heading',{name:'פאנל ניהול'}).waitFor();
 assert.equal(await p.evaluate(()=>scenario.storageKey),'primary');
 await p.evaluate(()=>{
   localStorage.setItem('ym_player_phone','0501234567');
   localStorage.setItem('ym_player_phone:club:2','0501234567');
   localStorage.setItem('ym_player_club_label:club:2','מועדון 2');
 });
 const picker=p.getByRole('combobox',{name:/הקבוצות שלי/});
 await p.goto(base+'?club=1');
 await picker.waitFor();
 assert.equal(await picker.inputValue(),'1');
 assert.equal(await p.locator('.yfc-active .yfh-invite').count(),0);
 await picker.selectOption('2');
 await p.waitForURL(base+'?club=2');
 await picker.waitFor();
 assert.equal(await picker.inputValue(),'2');
 assert.equal(await p.evaluate(()=>LeagueClub.current().manager),false);
 assert.equal(await p.locator('.yfc-active a,.yfa-dashboard').count(),0);
 assert.equal(await p.evaluate(()=>scenario.clubAdminQueries||0),0);
 await picker.selectOption('1');
 await p.waitForURL(base+'?club=1');
 await picker.waitFor();
 assert.equal(await p.evaluate(()=>LeagueClub.current().manager),true);
 assert.equal(await p.evaluate(()=>scenario.storageKey),'primary');
});
test('club one stays selected when a different tab changes the last visited club',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage();p.setDefaultTimeout(4000);await routeFixture(p);
 await p.addInitScript(()=>{
   window.clubFixture=()=>({id:LeagueClub.current().id,manager:false,owner:false,
      name:'מועדון '+LeagueClub.current().id,logo:'⚽',color:'#bbf76a'});
 });
 await p.goto(base);
 await p.locator('.yfc-active strong').waitFor();
 await p.evaluate(()=>localStorage.setItem('yfl_active_club','2'));
 await p.reload();
 await p.locator('.yfc-active strong').waitFor();
 assert.equal(await p.evaluate(()=>LeagueClub.current().id),1);
});
test('club manager on a phone sees only local controls and can request, never approve, a game',async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>browser.close());
 const p=await browser.newPage({viewport:{width:340,height:760}});p.setDefaultTimeout(6000);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await routeFixture(p);
 await p.addInitScript(()=>{
   window.startAsManager=[];
   window.clubFixture=()=>({id:2,manager:true,owner:false,name:'קבוצת ניסיון',color:'#bbf76a',logo:'⚽'});
 });
 await p.goto(base+'?club=2&manage=1');
 const click=name=>p.getByRole('button',{name}).first().click();
 await p.getByRole('heading',{name:'פאנל ניהול'}).waitFor();
 assert.equal(await p.getByText(/הגדרות מערכת|רישום פתוח לאורחים|איפוס ידני של הלוח/).count(),0);
 assert.equal(await p.evaluate(()=>scenario.rawSettings||0),0);
 assert.ok(await p.evaluate(()=>scenario.bookingReads>0 && !scenario.callbacks.app_settings));
 await click(/הגדרות הקבוצה/);
 await p.getByRole('button',{name:/עריכת פרטי הקבוצה/}).waitFor();
 assert.equal(await p.getByText(/קבוצה חדשה|ניהול קבוצות|בקשות למגרש לאישור|הקפאת הקבוצה|מינוי מנהל לפי/).count(),0);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await click(/כל המשחקים והוספת משחק/);
 await click(/בקשה למשחק חדש/);
 await p.getByRole('button',{name:/שליחה לאישור/}).waitFor();
 assert.equal(await p.getByRole('button',{name:/פתח לרישום/}).count(),0);
 assert.deepEqual(errors,[]);
});

for (const role of ['manager','owner']) test('renaming the active club in place keeps the '+role+' on the same panel',async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>browser.close());
 const p=await browser.newPage({viewport:{width:340,height:760}});p.setDefaultTimeout(5500);
 const errors=[],documents=[];
 p.on('pageerror',err=>errors.push(err.message));
 p.on('request',req=>{if(req.resourceType()==='document')documents.push(req.url());});
 await routeFixture(p);
 await p.addInitScript(owner=>{
   window.startAsManager=[];
   window.clubFixture=()=>{
     if(!owner && scenario.editedClub)throw new TypeError('context unavailable after save');
     return {id:2,manager:true,owner,name:'קבוצת ניסיון',color:'#bbf76a',logo:'⚽',...scenario.editedClub};
   };
 },role==='owner');
 const start=base+'?club=2&manage=1&entry=panel';
 await p.goto(start);
 const click=name=>p.getByRole('button',{name}).first().click();
 const panel=p.locator('.ycl-root h2 button');
 await panel.click();
 await click(/עריכת פרטי הקבוצה/);
 const field=p.getByLabel('שם הקבוצה',{exact:true});
 await field.fill('שם חדש');
 await click(/בחירת סמל 🏆/);
 await click(/בחירת צבע #ffd459/);
 await p.evaluate(()=>{scenario.saveFailure=true;});
 await click(/^שמירת שינויים$/);
 await p.locator('.ycl-body [role=alert]').filter({hasText:'הנתונים השתנו'}).waitFor();
 assert.equal(await field.inputValue(),'שם חדש');
 assert.equal(await p.evaluate(()=>LeagueClub.current().name),'קבוצת ניסיון');
 await p.evaluate(failRead=>{scenario.saveFailure=false;scenario.clubReadError=failRead;},role==='manager');
 await click(/^שמירת שינויים$/);
 if(role==='manager'){
   // The change was saved, but the list read timed out. Retry only the list.
   await p.locator('.ycl-body [role=alert]').filter({hasText:'טעינת הקבוצות נכשלה'}).waitFor();
   assert.equal(await panel.getAttribute('aria-expanded'),'true');
   assert.equal(await p.evaluate(()=>LeagueClub.current().name),'קבוצת ניסיון');
   await p.evaluate(()=>{scenario.clubReadError=false;});
   await click(/^רענון הרשימה$/);
 }
 await p.getByRole('button',{name:/עריכת פרטי הקבוצה/}).waitFor();
 assert.deepEqual(documents,[start]);
 assert.equal(p.url(),start);
 await p.locator('.yfc-active').filter({hasText:'שם חדש'}).waitFor();
 assert.equal(await panel.getAttribute('aria-expanded'),'true');
 assert.match(await panel.innerText(),/🏆 שם חדש/);
 assert.equal(await p.locator('.ycl-card .ycl-brand b').textContent(),'שם חדש');
 assert.deepEqual(await p.evaluate(()=>{
   const {id,name,logo,color,manager,owner}=LeagueClub.current();
   return {id,name,logo,color,manager,owner};
 }),{id:2,name:'שם חדש',logo:'🏆',color:'#ffd459',manager:true,owner:role==='owner'});
 assert.equal(await p.getByRole('heading',{name:'פאנל ניהול'}).count(),1);
 if(role==='manager'){
   // Updating display fields cannot grant access or suppress a later session denial.
   await p.evaluate(()=>{
     window.clubFixture=()=>({denied:true});
     scenario.userEvent('TOKEN_REFRESHED',{user:{id:'local-admin'}});
   });
   await p.getByText(/לחשבון הזה אין הרשאת ניהול/).waitFor();
   assert.equal(await p.locator('.ycl-root').count(),0);
 }
 assert.deepEqual(errors,[]);
});

test('only the site owner opens and saves system settings for the selected club',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:340,height:740}});p.setDefaultTimeout(5500);
 await routeFixture(p);
 await p.addInitScript(()=>{
   window.startAsManager=[];
   window.clubFixture=()=>({id:2,owner:true,manager:true,name:'קבוצה שנייה',color:'#bbf76a',logo:'⚽'});
 });
 await p.goto(base+'?club=2&manage=1');
 await p.getByRole('button',{name:/הגדרות מערכת/}).click();
 await p.getByText(/איפוס ידני של הלוח/).waitFor();
 await p.getByPlaceholder('לדוגמה: מגרש סינטטי').fill('מגרש ביתי');
 await p.getByRole('button',{name:'שמור',exact:true}).click();
 await p.waitForFunction(()=>scenario.settingWrite);
 const write=await p.evaluate(()=>scenario.settingWrite);
 assert.equal(write.table,'app_settings');
 assert.equal(write.row.key,'field_name');
 assert.equal(write.row.value,'מגרש ביתי');
 assert.equal(write.opts.onConflict,'club_id,key');
 assert.equal(await p.evaluate(()=>scenario.scope),'yarka-club/2');
});
test('the public booking form works without direct access to system settings',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage();p.setDefaultTimeout(5000);
 await routeFixture(p);
 await p.addInitScript(()=>{window.benchFixture=(_,db)=>{
   db.app_settings.push({key:'field_name',value:'מגרש לדוגמה'}, {key:'teams',value:['קבוצה קודמת']});
 };});
 await p.goto(base);
 await p.locator('.yfc-active').waitFor();
 await p.waitForFunction(()=>scenario.bookingReads>0);
 await p.evaluate(()=>{testdb.app_settings.find(row=>row.key==='teams').value=['קבוצת בדיקה'];});
 await p.locator('[data-nav=book]').click();
 await p.locator('main input').first().waitFor();
 assert.equal(await p.evaluate(()=>scenario.rawSettings||0),0);
 assert.ok(await p.evaluate(()=>scenario.bookingReads>=2 && !scenario.callbacks.app_settings));
 assert.match(await p.locator('main').textContent(),/קבוצת בדיקה/);
});
test('a frozen club blocks player data but keeps a sign-in route for the site owner',async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>browser.close());
 const p=await browser.newPage();p.setDefaultTimeout(6000);
 await routeFixture(p);
 await p.addInitScript(()=>{window.clubFixture=()=>({denied:true});});
 await p.goto(base+'?club=1');
 await p.getByRole('button',{name:/כניסת מנהל האתר/}).click();
 await p.getByRole('button',{name:/שליחת קישור כניסה למייל/}).waitFor();
 assert.equal(await p.locator('.yfc-active,.yfa-dashboard').count(),0);
 assert.deepEqual(await p.evaluate(()=>Object.keys(scenario.callbacks)),[]);
});
test('the device test link opens the private bell after login and sends only on click',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:360,height:750}});
 p.setDefaultTimeout(5000);
 await routeFixture(p);
 const target=base+'?pushTest=1';
 await p.goto(target);
 await p.locator('input[type=password]').waitFor();
 assert.equal(await p.locator('.ypt').count(),0);
 await p.addInitScript(()=>{window.startAsManager=[]});
 await p.goto(target);
 const button=p.getByRole('button',{name:'הפעלת התראות ובדיקה במכשיר הזה'});
 await button.waitFor();
 await p.evaluate(()=>{LeaguePush.prepareTest=async()=>({state:'on',endpoint:'fixture'})});
 assert.equal(await p.evaluate(()=>scenario.testRequests),undefined);
 await button.click();
 await p.getByText('אפשר לסגור את האתר עכשיו').waitFor();
 assert.equal(await p.evaluate(()=>scenario.testRequests),1);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});

test('private promotion test opens a safe WhatsApp draft and never changes the roster',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:360,height:760}});
 p.setDefaultTimeout(5000);
 const external=[],errors=[];
 p.on('request',r=>{if(r.url().includes('whatsapp.com'))external.push(r.url())});
 p.on('pageerror',e=>errors.push(e.message));
 const row={id:'fe121766-1601-4f41-9461-d783189a6b15',kind:'promotion_test',target_id:mainId,
   game_date:'2099-01-23',start_time:'20:00',created_at:new Date().toISOString()};
 await routeFixture(p);
 const target=base+'?alert='+row.id;
 await p.goto(target);
 await p.locator('input[type=password]').waitFor();
 assert.equal(await p.locator('.yfb-test').count(),0);
 await p.addInitScript(row=>{
   window.startAsManager=[row];
   window.benchFixture=(_,db)=>{window.beforeRoster=JSON.stringify(db.game_signups)};
 },row);
 await p.goto(target);
 await p.waitForFunction(()=>scenario.alerts[0].read_at);
 for(const reload of [false,true]){
   if(reload)await p.reload();
   const draft=p.locator('.yfb-test a[href*="whatsapp.com"]');
   await draft.waitFor();
   const wa=new URL(await draft.getAttribute('href'));
   assert.equal(wa.hostname,'api.whatsapp.com');
   assert.equal(wa.searchParams.has('phone'),false);
   const text=wa.searchParams.get('text');
   assert.match(text,/בדיקה/);
   assert.match(text,/ספסל/);
   assert.doesNotMatch(text,/[?&](game|alert)=/);
   assert.equal(await p.evaluate(()=>JSON.stringify(testdb.game_signups)===beforeRoster &&
     !scenario.answer && !scenario.updates.length && !scenario.writes.length),true);
 }
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
});
test('a manager push opens the private WhatsApp action, its link lets only the substitute confirm',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>b.close());
 const row={id:'7f080206-1132-4cd9-b3e6-d8ab6a558fe5',kind:'promotion',target_id:mainId,
   game_date:'2099-01-23',start_time:'20:00',name:'שחקן 13 במקום שחקן 1',created_at:new Date().toISOString()};
 const errors=[],external=[];
 async function load(manager,url){
   const p=await b.newPage({viewport:{width:360,height:760}});
   await routeFixture(p);
   p.setDefaultTimeout(5000);p.on('pageerror',e=>errors.push(e.message));
   p.on('request',r=>{if(r.url().includes('whatsapp.com'))external.push(r.url())});
   await p.addInitScript(({manager,row})=>{
     if(manager)window.startAsManager=[row];
     else localStorage.setItem('ym_player_phone','0501234567');
     window.benchFixture=(s,db)=>{
       const g=db.games[0];g.status='closed';g.max_players=12;
       db.game_signups[0].player_id=s.member.id;
       s.promotion={id:'fresh',confirmed:false};
       if(manager)s.promotions=[{...s.promotion,player_id:s.member.id,full_name:s.member.full_name,phone:'0501234567'}];
     };
   },{manager,row});
   await p.goto(url);
   return p;
 }
 const admin=await load(true,base+'?alert='+row.id);
 const action=admin.getByRole('link',{name:/שליחת הודעה בוואטסאפ אל שחקן 13/});
 await action.waitFor();
 await admin.waitForFunction(()=>scenario.alerts[0].read_at);
 assert.equal(await admin.locator('.yfa-opening').count(),0);
 assert.equal(await admin.locator('[data-game-id]').count(),1);
 assert.equal(await admin.getByText('טרם אישר הגעה').count(),1);
 const wa=new URL(await action.getAttribute('href'));
 assert.equal(wa.hostname,'api.whatsapp.com');
 assert.equal(wa.searchParams.get('phone'),'972501234567');
 const message=wa.searchParams.get('text');
 assert.doesNotMatch(message,/alert=|0501234567|fresh|שחקן 1 במקום/);
 assert.equal(message.split('\n').at(-1),base+'?game='+mainId);
 await admin.reload();
 await action.waitFor();
 const player=await load(false,message.split('\n').at(-1));
 const accept=player.getByRole('button',{name:'אישור הגעה',exact:true});
 await accept.waitFor();
 assert.equal(await player.locator('a[href*="972501234567"]').count(),0);
 assert.equal(await player.evaluate(()=>scenario.answer),undefined);
 await accept.click();
 await player.getByText(/אישרת הגעה אחרי/).waitFor();
 assert.equal(await player.evaluate(()=>scenario.answer.p_accept),true);
 assert.equal(await player.locator('.yfb-offer').count(),0);
 const refuse=await load(false,base+'?game='+mainId);
 refuse.on('dialog',d=>d.accept());
 await refuse.getByRole('button',{name:'ויתור על המקום'}).click();
 await refuse.getByText('סימנת שלא תגיע').waitFor();
 assert.equal(await refuse.evaluate(()=>scenario.answer.p_accept),false);
 assert.deepEqual(external,[]); assert.deepEqual(errors,[]);
});
test('a game link, returning player, rating, cancellation and dashboard work together',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:375,height:812},timezoneId:'America/New_York'});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 p.setDefaultTimeout(2300);p.on('dialog',dialog=>dialog.accept());
 await routeFixture(p);
 const click=async pat=>p.getByRole('button',{name:pat}).first().click();
 await p.goto(base);await click(/הרשמה לליגה/);
 await p.locator('#player-phone-input').waitFor();
 assert.equal(await p.locator('[data-game-id]').count(),0);
 await p.evaluate(()=>{scenario.member=null});
 await p.locator('#player-phone-input').fill('0000000000');await click(/המשך/);
 await p.getByText('הרשמת שחקן').first().waitFor();
 assert.doesNotMatch(await p.locator('main').innerText(),/עמדה|תפקיד|שוער/);
 await p.locator('#new-player-name').fill('שחקן בדיקה');
 await click(/^שלח הרשמה$/);
 assert.equal(await p.evaluate(()=>scenario.sent),undefined);
 await p.locator('#new-player-age').fill('30');
 await click(/^שלח הרשמה$/);
 assert.equal(await p.evaluate(()=>scenario.sent),undefined);
 await p.getByRole('button',{name:'שתיהן',exact:true}).click();
 await click(/^שלח הרשמה$/);
 await p.getByText('רוצה לדרג את שאר השחקנים?').waitFor();
 assert.deepEqual(await p.evaluate(()=>scenario.sent),{p_full_name:'שחקן בדיקה',p_phone:'0000000000',p_age:30,p_strong_foot:'both'});
 assert.equal(await p.locator('[data-game-id]').count(),0);
 await click(/דירוג שחקנים/);
 await p.locator('button[aria-label*="מתוך 5"]').first().waitFor();
 assert.equal(await p.locator('[data-game-id]').count(),0);
 await p.evaluate(()=>sessionStorage.setItem('incomplete','yes'));
 await p.goto(base+'?game='+mainId);
 await p.locator('#new-player-age').waitFor();
 assert.equal(await p.locator('#new-player-name').count(),0);
 assert.equal(await p.locator('article[data-game-id]').count(),0);
 await p.locator('#new-player-age').fill('32');
 await click(/^שמאל$/);await click(/שמירת פרטים/);
 await p.getByRole('button',{name:'אני מגיע',exact:true}).waitFor();
 assert.equal(await p.evaluate(()=>scenario.sent.p_strong_foot),'left');
 assert.equal(await p.evaluate(()=>scenario.sent.p_age),32);
 await click(/לא אתה/);

 await p.goto(base+'?game='+mainId);await p.waitForTimeout(300);
 assert.deepEqual(errors,[]);
 assert.equal(await p.locator('article[data-game-id]').count(),0,'only the invitation summary is shown before identification');
 assert.equal(await p.locator('[data-game-id]').count(),1,'open only the shared match');
 assert.equal(await p.locator('[data-game-id]').getAttribute('data-game-id'),mainId);
 await p.locator('#player-phone-input').fill('0000000000');await click(/המשך/);
 await p.getByText(/שלום שחקן/).first().waitFor();
 await p.reload();await p.getByText(/שלום שחקן/).first().waitFor();
 assert.equal(await p.locator('article[data-game-id]').count(),1);
 assert.equal(await p.getByRole('button',{name:'משחקים',exact:true}).count(),0);
 await click(/^אני מגיע$/);
 await p.getByText(/ביטול הגעה/).first().waitFor();
 await click(/דירוג שחקנים/);
 await p.locator('button[aria-label*="מתוך 5"]').first().waitFor();
 await click(/חזרה למשחק/);await click(/ביטול הגעה/);await click(/^לא מגיע$/);
 await p.getByText(/✓ לא מגיע/).first().waitFor();
 await p.evaluate(()=>{
   // players_public exposes (2 + 2 × 4.5) / 3 to the manager only.
   for(const {player_id} of testdb.game_signups){
     scenario.votes[player_id]=2;
     scenario.managerVotes[player_id]=4.5;
   }
 });
 await p.evaluate(()=>{scenario.admin=true;scenario.userEvent('SIGNED_IN',{user:{id:'test'}})});
 await click(/ניהול$/);await p.getByText('משחקים קבועים',{exact:true}).waitFor();
 await click(/כל המשחקים והוספת משחק/);
 await p.getByRole('link',{name:'שלח סקר בוואטסאפ'}).first().waitFor();
 const card=p.locator('#game-'+mainId);
 await card.locator('summary').first().click();
 assert.ok(decodeURIComponent(await card.getByRole('link',{name:'שלח סקר בוואטסאפ'}).first().getAttribute('href')).includes('/?game='+mainId));
 await card.getByRole('button',{name:/חלוקה ל/}).click();
 await p.getByRole('dialog').waitFor();
 const preview=p.getByRole('dialog');
 await preview.getByText('למנהל בלבד').waitFor();
 assert.equal(await preview.locator('.yfpitch-team').count(),3);
 assert.equal(await preview.locator('.yfpitch-team .yfpitch-stats').filter({hasText:/גיל ממוצע\s*29\.0/}).count(),3);
 const draft=new URL(await preview.getByRole('link',{name:/טיוטה עם ממוצעים/}).getAttribute('href')).searchParams.get('text');
 assert.match(draft,/טיוטה/);
 const verifyWeighted=async(root,text)=>{
   assert.deepEqual(await root.locator('.yfm-shared-scores strong').allTextContents(),Array(3).fill('3.67'));
   assert.equal(await root.locator('.yfpitch-team .yfpitch-stats').filter({hasText:/3\.67/}).count(),3);
   assert.equal(text.match(/3\.67/g)?.length,3);
   assert.match(text,/דירוג משוקלל/);
   assert.match(text,/פער בדירוג הממוצע[^\n]*0\.00/);
   assert.doesNotMatch(text,/דירוגי השחקנים בלבד|29\.0|4\.50|2\.00|0501234567/);
 };
 await verifyWeighted(preview,draft);
 assert.equal(await p.evaluate(()=>scenario.updates.length),0);
 await p.getByRole('button',{name:/שמור ונעל/}).click();
 await p.getByRole('dialog').waitFor({state:'hidden'});
 assert.deepEqual(await p.evaluate(()=>scenario.updates.at(-1).num),[4,4,4]);
 const lineup=new URL(await card.getByRole('link',{name:'שתף קבוצות בוואטסאפ'}).first().getAttribute('href')).searchParams.get('text');
 assert.match(lineup,/גיל.*דירוג/);
 assert.match(lineup,/לפי סדר האלף־בית/);
 const withMeans=new URL(await card.getByRole('link',{name:/קבוצות עם ממוצעים/}).getAttribute('href')).searchParams.get('text');
 await verifyWeighted(card,withMeans);
 assert.doesNotMatch(withMeans,/טיוטה/);
 assert.doesNotMatch(lineup,/3\.67|פער בדירוג|ממוצע הקבוצה/);
 assert.equal(await p.evaluate(()=>scenario.teamPeerCalls||0),0);
 assert.equal(await p.evaluate(()=>testdb.games[0].status),'open');
 assert.doesNotMatch(lineup,/3\.50|29\.0|★/);
 assert.deepEqual(errors,[]);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});

test('peer half-stars stay private and an admin can rate independently of a remembered phone', async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:320,height:760},timezoneId:'Asia/Jerusalem'});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(3500);
 await routeFixture(p);
 const click=async pattern=>p.getByRole('button',{name:pattern}).first().click();
 await p.goto(base);await click(/הרשמה לליגה/);
 await p.locator('#player-phone-input').fill('0000000000');await click(/המשך/);
 await click(/דירוג שחקנים/);
 const row=p.locator('[data-rating-id="p0"]');
 const score=n=>row.locator('button[aria-label="דירוג '+n+' מתוך 5"]');
 await score(3.5).click();
 await p.waitForFunction(()=>scenario.votes.p0===3.5);
 assert.deepEqual(await p.evaluate(()=>scenario.writes.at(-1)),['player_rate',{p_phone:'0000000000',p_target:'p0',p_score:3.5}]);
 assert.equal(await row.locator('[data-average]').count(),0);
 assert.equal(await p.locator('.yfps').count(),0);
 assert.equal(await p.locator('[data-rating-id="p12"]').count(),0);
 await click(/חזרה לרישום/);await click(/לא אתה/);
 await p.evaluate(()=>{scenario.member=null;scenario.admin=true;scenario.userEvent('SIGNED_IN',{user:{id:'admin'}})});
 await click(/ניהול$/);await click(/כל המשחקים והוספת משחק/);await click(/^דירוג$/);
 await p.getByText(/משקל כפול/).first().waitFor();
 await p.getByText('מה אומר כל ציון?').click();
 await p.getByText('מעל הממוצע',{exact:true}).waitFor();
 await p.getByText('מה אומר כל ציון?').click();
 assert.equal(await score(3.5).getAttribute('aria-checked'),'false');
 await score(4.5).click();
 await row.locator('[data-average]').filter({hasText:'4.17'}).waitFor();
 assert.deepEqual(await p.evaluate(()=>scenario.writes.at(-1)),['admin_rate_player',{p_target:'p0',p_score:4.5}]);
 await p.evaluate(()=>{scenario.noSave=true});
 await score(3).click();
 await p.waitForFunction(()=>scenario.writes.length===3);
 await row.locator('button[aria-label="דירוג 4.5 מתוך 5"][aria-checked=true]').waitFor();
 assert.equal(await p.evaluate(()=>scenario.managerVotes.p0),4.5);
 await click(/טבלת דירוגים לשיתוף/);
 const share=p.locator('.yfps');
 const draft=new URL(await share.getByRole('link',{name:'שיתוף בוואטסאפ'}).getAttribute('href')).searchParams.get('text');
 assert.equal(await share.locator('tbody tr').count(),15);
 assert.match(draft,/שחקן 1 · 3\.50/);
 assert.match(draft,/שחקן 15 · טרם דורג/);
 assert.doesNotMatch(draft,/4\.17|4\.5|0501234567/);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await click(/^משחקים$/);await click(/^דירוג$/);
 await row.locator('button[aria-label="דירוג 4.5 מתוך 5"][aria-checked=true]').waitFor();
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 assert.deepEqual(errors,[]);
});

test('admin receives and opens registrations once, real-time across screens, and stops on sign out',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:340,height:760},timezoneId:'Asia/Jerusalem'});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4000);
 await routeFixture(p);await p.goto(base);
 const bell=p.getByRole('button',{name:/התראות מנהלים/});
 const pop=p.locator('.yfa-message');
 const click=name=>p.getByRole('button',{name}).first().click();
 await p.waitForFunction(()=>!!window.scenario?.userEvent);
 assert.equal(await bell.count(),0);
 assert.equal(await p.evaluate(()=>!!scenario.callbacks.admin_alerts),false);
 await p.evaluate(()=>{scenario.admin=true;scenario.userEvent('SIGNED_IN',{user:{id:'admin'}})});
 await bell.waitFor();
 await p.waitForFunction(()=>!!scenario.callbacks.admin_alerts);
 const receive=async (kind,target_id,id)=>p.evaluate(({kind,target_id,id})=>{
   const row={id,kind,name:'בדיקת ליגה',target_id,status:'pending',game_date:'2099-01-23',start_time:'20:00',created_at:new Date().toISOString()};
   if(kind==='member')testdb.members.push({id:target_id,status:'pending',full_name:'בדיקת ליגה',phone:'0000000000'});
   if(kind==='booking')testdb.registrations.push({id:target_id,status:'pending',team_name:'בדיקת ליגה',phone:'0000000000',match_date:scenario.today,created_at:row.created_at});
   scenario.alerts.unshift(row);
   scenario.callbacks.admin_alerts({eventType:'INSERT',new:row});
 },{kind,target_id,id});
 await receive('player','p1','alert1');await pop.waitFor();
 assert.match(await pop.innerText(),/שחקן/);
 assert.match(await pop.innerText(),/בדיקת ליגה/);
 await click('פתיחת ההתראה');
 await p.locator('#league-player-p1').waitFor();await p.waitForFunction(()=>scenario.alerts[0].read_at);
 await receive('signup',mainId,'alert2');
 await pop.waitFor();assert.match(await pop.innerText(),/20:00/);await click('פתיחת ההתראה');
 await p.locator('.yfm-panes [aria-pressed=true]').filter({hasText:'סגל'}).waitFor();
 await p.locator('#game-'+mainId+' .yfm-participants').first().waitFor();
 await receive('member','m1','alert3');await pop.waitFor();await click('פתיחת ההתראה');
 await p.locator('#league-member-m1').waitFor();
 await receive('booking','r1','alert4');await pop.waitFor();await click('סגירת ההתראה');
 await p.evaluate(()=>scenario.callbacks.admin_alerts({eventType:'INSERT',new:scenario.alerts[0]}));
 await p.waitForTimeout(250);assert.equal(await pop.count(),0);
 await bell.click();await p.locator('.yfa-event').first().click();await p.locator('#league-booking-r1').waitFor();
 await receive('member','m2','alert5');await pop.waitFor();await bell.click();await click('סימון הכול כנקרא');
 await p.waitForFunction(()=>scenario.alerts.every(a=>!!a.read_at));
 await p.keyboard.press('Escape');await pop.waitFor({state:'hidden'});
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await p.evaluate(()=>{scenario.admin=false;scenario.userEvent('SIGNED_OUT',null)});
 await bell.waitFor({state:'detached'});assert.equal(await pop.count(),0);assert.deepEqual(errors,[]);
});

test('manager alerts distinguish roster and bench activity and open the matching game',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:360,height:760},timezoneId:'Asia/Jerusalem'});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(5000);
 await routeFixture(p);await p.addInitScript(()=>{window.startAsManager=[]});await p.goto(base);
 await p.waitForFunction(()=>!!window.scenario?.callbacks.admin_alerts);
 const pop=p.locator('.yfa-toast');
 const receive=(kind,target_id,name,status)=>p.evaluate(({kind,target_id,name,status})=>{
   const game=testdb.games.find(g=>g.id===target_id);
   const row={id:kind+scenario.alerts.length,kind,target_id,name,status,game_date:game.game_date,start_time:'20:00:00',created_at:new Date().toISOString()};
   scenario.alerts.unshift(row);scenario.callbacks.admin_alerts({eventType:'INSERT',new:row});
 },{kind,target_id,name,status});
 for(const [kind,title,id] of [
   ['signup','הרשמה חדשה למשחק',mainId],
   ['bench_signup','הרשמה חדשה לספסל','second'],
   ['withdrawal','ביטול הרשמה למשחק',mainId],
   ['bench_withdrawal','ביטול הרשמה לספסל','second']
 ]){
   await receive(kind,id,'דני',null);
   await pop.waitFor();
   assert.equal(await pop.locator('strong').innerText(),title);
   assert.equal(await pop.locator('p').innerText(),'דני · '+(id===mainId?'23':'24')+'/01 · 20:00');
   await pop.getByRole('button',{name:'פתיחת ההתראה'}).click();
   await p.locator('#game-'+id).waitFor();
   await p.waitForFunction(()=>scenario.alerts[0].read_at);
   assert.equal(await p.locator('[data-game-id]').count(),1);
 }
 await p.evaluate(()=>{
   scenario.promotions=[{id:'next',player_id:'p1',full_name:'אורי מיכאל לוי',phone:'0501234567',confirmed:false}];
 });
 const names='דניאל אברהם כהן ביטל · אורי מיכאל לוי נכנס מהספסל';
 await receive('replacement',mainId,names,'pending');
 await pop.waitFor();
 assert.match(await pop.locator('strong').innerText(),/ביטול.*מחליף/);
 assert.equal(await pop.locator('p').innerText(),names+' · 23/01 · 20:00');
 assert.ok(await pop.locator('p').evaluate(el=>el.scrollHeight<=el.clientHeight+1),'Both names and the game time should fit the mobile popup');
 await pop.getByRole('button',{name:/וואטסאפ/}).click();
 const action=p.getByRole('link',{name:'שליחת הודעה בוואטסאפ אל אורי מיכאל לוי'});
 await action.waitFor();
 assert.equal(new URL(await action.getAttribute('href')).searchParams.get('phone'),'972501234567');
 await p.locator('.yfa-bell').click();
 const event=p.locator('.yfa-event').filter({hasText:names});
 assert.equal(await event.count(),1);assert.match(await event.innerText(),/וואטסאפ/);
 await p.keyboard.press('Escape');
 await p.evaluate(()=>{scenario.promotions[0].confirmed=true});
 await receive('replacement',mainId,names,'confirmed');
 await pop.waitFor();assert.match(await pop.innerText(),/אישר הגעה/);
 assert.doesNotMatch(await pop.innerText(),/וואטסאפ/);
 await pop.getByRole('button',{name:'פתיחת ההתראה'}).click();
 await p.getByText('✓ אישר הגעה',{exact:true}).waitFor();
 assert.equal(await action.count(),0);
 // A refusal while the popup is visible changes its action without replaying it.
 await receive('replacement',mainId,names,'pending');
 await pop.getByRole('button',{name:/וואטסאפ/}).waitFor();
 await p.evaluate(()=>{
   const row=scenario.alerts[0];
   Object.assign(row,{kind:'withdrawal',status:'approved',name:'דניאל אברהם כהן'});
   scenario.callbacks.admin_alerts({eventType:'UPDATE',new:row});
 });
 await pop.getByRole('button',{name:'פתיחת ההתראה'}).waitFor();
 assert.match(await pop.innerText(),/ביטול הרשמה למשחק/);
 assert.doesNotMatch(await pop.innerText(),/וואטסאפ|אורי מיכאל לוי/);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 assert.deepEqual(errors,[]);
});

test('field request alerts refresh the owner queue and lead to a single explicit decision',async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>browser.close());
 const p=await browser.newPage({viewport:{width:320,height:710}});p.setDefaultTimeout(4500);
 await routeFixture(p);
 await p.addInitScript(()=>{
   window.startAsManager=[];
   window.clubFixture=()=>({id:2,owner:true,manager:true,name:'קבוצה שנייה',color:'#bbf76a',logo:'⚽'});
 });
 await p.goto(base+'?club=2&manage=1');
 const requests=p.getByRole('button',{name:/בקשות למשחקים/});
 await requests.click();
 await p.getByText('אין בקשות ממתינות.').waitFor();
 await p.getByRole('button',{name:/ניהול קבוצות/}).click();
 const count=p.locator('.ycl-stats div').filter({hasText:'בקשות למגרש בהמתנה'}).locator('dd').first();
 await count.waitFor();assert.equal(await count.innerText(),'0');
 const id='dddddddd-0000-4000-8000-000000000002';
 await p.evaluate(id=>{
   const row={id,club_id:2,game_date:'2099-03-27',weekday:5,start_time:'18:10',end_time:'19:20',opening_time:'12:00',status:'pending',title:'משחק ערב'};
   testdb.club_field_requests.push({...row,id:'other',title:'משחק אחר'},row);
   const event={...row,id:'a0000000-0000-4000-8000-000000000002',kind:'field_request',name:'קבוצה שנייה',target_id:id,created_at:new Date().toISOString()};
   scenario.alerts.unshift(event);
   scenario.callbacks.admin_alerts({});
 },id);
 const pop=p.locator('.yfa-toast');
 await pop.waitFor();
 assert.match(await pop.innerText(),/בקשת שריון.*קבוצה שנייה.*27\/03\/2099.*18:10–19:20/s);
 await p.getByText('בקשות למשחקים (2)').waitFor();
 await count.filter({hasText:'2'}).waitFor();
 assert.ok(await pop.locator('p').evaluate(el=>el.scrollHeight<=el.clientHeight+1));
 await pop.getByRole('button',{name:'לבדיקת הבקשה'}).click();
 const card=p.locator('#league-field-request-'+id);
 await card.waitFor();
 await p.waitForFunction(id=>document.activeElement?.id==='league-field-request-'+id,id);
 assert.equal(await requests.getAttribute('aria-expanded'),'true');
 assert.match(await card.innerText(),/משחק ערב/);
 assert.equal(await p.evaluate(()=>scenario.decisions?.length||0),0);
 assert.equal(await p.getByText(/משחק ערב/).count(),1);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 p.once('dialog',d=>d.dismiss());
 await card.getByRole('button',{name:'אישור ושריון'}).click();
 assert.equal(await p.evaluate(()=>scenario.decisions?.length||0),0);
 p.once('dialog',d=>d.accept());
 await card.getByRole('button',{name:'אישור ושריון'}).click();
 await card.getByText('אושרה',{exact:true}).waitFor();
 assert.deepEqual(await p.evaluate(()=>scenario.decisions),[{p_id:id,p_approve:true}]);
 await p.locator('.yfa-bell').click();
 const item=p.locator('.yfa-event').filter({hasText:'קבוצה שנייה'});
 await item.getByText('לצפייה בהחלטה',{exact:false}).waitFor();
 await item.click();
 await card.getByText('אושרה',{exact:true}).waitFor();
 assert.equal(await card.locator('button').count(),0);
});

test('field request push after login opens the exact request in the selected club, never decides it',async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>browser.close());
 const p=await browser.newPage({viewport:{width:360,height:760}});p.setDefaultTimeout(4500);
 await routeFixture(p);
 const id='a0000000-0000-4000-8000-000000000002',request='b0000000-0000-4000-8000-000000000002';
 await p.addInitScript(({id,request})=>{
   window.clubFixture=()=>({id:2,owner:scenario.admin,manager:scenario.admin,name:'מועדון שני',color:'#bbf76a',logo:'⚽'});
   const entry={id:request,club_id:2,game_date:null,weekday:6,start_time:'08:00',end_time:'10:00',opening_time:'12:00',title:'אימון בוקר',status:'pending'};
   window.fieldRequestRows=[entry];
   window.pendingAlert={...entry,id,kind:'field_request',target_id:request,name:'מועדון שני',created_at:new Date().toISOString()};
 },{id,request});
 await p.goto(base+'?club=2&alert='+id);
 await p.locator('input[type=password]').waitFor();
 assert.equal(await p.locator('#ys-requests-content').count(),0);
 assert.equal(new URL(p.url()).searchParams.get('alert'),id);
 await p.locator('input[type=email]').fill('local-owner@example.invalid');
 await p.getByRole('button',{name:'שליחת קישור כניסה למייל'}).click();
 const loginLink=new URL(await p.evaluate(()=>scenario.loginRedirect));
 assert.equal(loginLink.searchParams.get('alert'),id);
 assert.equal(loginLink.searchParams.get('club'),'2');
 await p.goto(loginLink.href);
 await p.locator('input[type=password]').waitFor();
 await p.evaluate(()=>{
   scenario.admin=true;scenario.alerts=[pendingAlert];scenario.userEvent('SIGNED_IN',{user:{id:'local-admin'}});
 });
 const card=p.locator('#league-field-request-'+request);
 await card.waitFor();
 await card.getByRole('button',{name:'דחייה'}).waitFor();
 assert.match(await card.innerText(),/כל שבת.*08:00–10:00/s);
 assert.equal(await p.evaluate(()=>scenario.scope),'yarka-club/2');
 assert.equal(new URL(p.url()).searchParams.has('alert'),false);
 assert.ok(await p.evaluate(()=>scenario.alerts[0].read_at));
 assert.equal(await p.evaluate(()=>scenario.decisions?.length||0),0);
});

test('field decisions open read-only from push and bell, including older requests outside the first page',async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>browser.close());
 for(const [status,title] of [['approved','אושרה'],['rejected','נדחתה']]){
   const p=await browser.newPage({viewport:{width:320,height:710}});p.setDefaultTimeout(4500);
   await routeFixture(p);
   const id='a0000000-0000-4000-8000-000000000002',request='b0000000-0000-4000-8000-000000000002';
   await p.addInitScript(({id,request,status})=>{
     window.clubFixture=()=>({id:2,owner:false,manager:true,name:'קבוצה שנייה',color:'#bbf76a',logo:'⚽'});
     const entry={id:request,club_id:2,game_date:null,weekday:3,start_time:'20:00',end_time:'22:00',opening_time:'12:00',title:'רביעי מיוחד',status};
     window.fieldRequestRows=[...Array.from({length:12},(_,i)=>({...entry,id:'old'+i,title:'אחר '+i})),entry];
     if(status==='rejected')window.pageSize=10;
     window.startAsManager=[{...entry,id,kind:'field_'+status,name:'קבוצה שנייה',target_id:request,created_at:new Date().toISOString()}];
   },{id,request,status});
   await p.goto(base+'?club=2&alert='+id);
   const card=p.locator('#league-field-request-'+request);
   await card.waitFor();await card.getByText(title,{exact:true}).waitFor();
   assert.match(await card.innerText(),/רביעי מיוחד/);
   assert.equal(await card.locator('button').count(),0);
   assert.equal(await p.evaluate(()=>scenario.decisions?.length||0),0);
   await p.locator('.yfa-bell').click();
   const event=p.locator('.yfa-event');
   assert.match(await event.innerText(),new RegExp(title+'.*קבוצה שנייה.*כל יום רביעי.*20:00–22:00','s'));
   await event.click();
   await p.waitForFunction(id=>document.activeElement?.id==='league-field-request-'+id,request);
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   assert.ok(await p.evaluate(()=>scenario.requestColumns.every(cols=>!cols.includes('*')&&!cols.includes('requested_by'))));
   await p.close();
 }
});

test('a device alert link resolves only for an authenticated administrator',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:375,height:812},timezoneId:'Asia/Jerusalem'});p.setDefaultTimeout(4500);
 await routeFixture(p);
 const id='ac080206-1132-4cd9-b3e6-d8ab6a558fe5';
 await p.goto(base+'?alert='+id);
 await p.locator('input[type=password]').waitFor();
 assert.equal(await p.locator('.yfa-bell').count(),0);
 await p.addInitScript(id=>{window.startAsManager=[{id,kind:'player',name:'בדיקה',target_id:'p2',status:'approved',created_at:new Date().toISOString()}]},id);
 await p.goto(base+'?alert='+id);
 await p.locator('#league-player-p2').waitFor();
 await p.waitForFunction(()=>scenario.alerts[0].read_at);
 assert.equal(new URL(p.url()).searchParams.has('alert'),false);
 assert.equal(await p.locator('.yfa-message').count(),0);
});

test('league ratings work without a game for 42 players, with search, saved edits and a private manager report',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:320,height:760},timezoneId:'Asia/Jerusalem'});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(5000);
 await routeFixture(p);
 const click=async pattern=>p.getByRole('button',{name:pattern}).first().click();
 await p.goto(base+'?ratings=1');
 await p.getByRole('heading',{name:'דירוג שחקנים',exact:true}).waitFor();
 await p.evaluate(()=>{
   testdb.game_signups.length=0;testdb.games.length=0;
   for(let i=15;i<42;i++)testdb.players.push({...testdb.players[0],id:'p'+i,full_name:'שחקן '+(i+1)});
   scenario.votes.p0=3.5;
 });
 await p.locator('#player-phone-input').fill('0000000000');await click(/המשך/);
 await p.getByText('דירגת 1 מתוך 41',{exact:true}).waitFor();
 const rows=p.locator('[data-rating-id]');
 assert.equal(await rows.count(),41);
 assert.equal(await p.locator('[data-rating-id=p12],[data-game-id],[data-average]').count(),0);
 await click(/נותרו לדירוג/);
 assert.equal(await rows.count(),40);
 const search=p.getByRole('searchbox');
 await search.fill('שחקן 42');
 assert.equal(await rows.count(),1);
 await rows.locator('button[aria-label="דירוג 4.5 מתוך 5"]').click();
 await p.getByText('דירגת 2 מתוך 41',{exact:true}).waitFor();
 assert.equal(await rows.count(),0);
 await search.fill('');await click(/כבר דירגתי/);
 assert.equal(await rows.count(),2);
 await p.locator('[data-rating-id=p0] button[aria-label="דירוג 4 מתוך 5"]').click();
 await p.waitForFunction(()=>scenario.votes.p0===4);
 await click(/סיום הדירוג/);
 assert.equal(p.url(),base);
 await p.locator('button[data-nav=ratings]').click();
 await p.getByText('דירגת 2 מתוך 41',{exact:true}).waitFor();
 assert.equal(p.url(),base+'?ratings=1');
 assert.equal(await p.locator('[data-rating-id=p0] [aria-checked=true]').getAttribute('aria-label'),'דירוג 4 מתוך 5');
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 assert.deepEqual(await p.evaluate(()=>[testdb.game_signups.length,scenario.progressCalls||0,scenario.votes]),[0,0,{p0:4,p41:4.5}]);
 await p.evaluate(()=>{scenario.admin=true;scenario.userEvent('SIGNED_IN',{user:{id:'admin'}})});
 await click(/ניהול$/);await click(/^שחקנים ודירוגים$/);await click(/מעקב דירוגים/);
 await p.getByRole('button',{name:/שחקן 13 · דירג 2 מתוך 41/}).waitFor();
 const share=new URL(await p.locator('a[href*="whatsapp.com"]').first().getAttribute('href'));
 assert.ok(share.searchParams.get('text').includes(base+'?ratings=1'));
 assert.ok(!share.searchParams.get('text').includes('game='));
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await p.evaluate(()=>{scenario.admin=false;scenario.userEvent('SIGNED_IN',{user:{id:'other'}})});
 await p.getByText(/אין הרשאת ניהול בקבוצה שנבחרה/).waitFor();
 assert.equal(await p.locator('.yfpr-player').count(),0);
 assert.equal(await p.locator('.yfa-dashboard').count(),0);
 await p.evaluate(()=>{scenario.admin=true;scenario.userEvent('SIGNED_IN',{user:{id:'admin'}})});
 await click(/ניהול$/);await click(/^שחקנים ודירוגים$/);await click(/מעקב דירוגים/);
 await p.getByRole('button',{name:/שחקן 13 · דירג 2 מתוך 41/}).waitFor();
 await click(/חזרה לניהול/);
 await p.getByRole('heading',{name:'פאנל ניהול'}).waitFor();
 assert.deepEqual(errors,[]);
});

test('league ratings wait for player approval and never sign anyone up for a game',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage();p.setDefaultTimeout(4000);await routeFixture(p);await p.goto(base);
 await p.evaluate(()=>{scenario.member.status='pending';testdb.game_signups.length=0});
 await p.locator('button[data-nav=ratings]').click();
 await p.locator('#player-phone-input').fill('0000000000');await p.getByRole('button',{name:/המשך/}).first().click();
 const refresh=p.getByRole('button',{name:/בדוק שוב/});await refresh.waitFor();
 assert.equal(await p.locator('[data-rating-id]').count(),0);
 await p.evaluate(()=>{scenario.member={...scenario.member,status:'approved'}});await refresh.click();
 await p.locator('[data-rating-id]').first().waitFor();
 assert.equal(await p.evaluate(()=>testdb.game_signups.length),0);
 await p.goBack();await p.locator('button[data-nav=ratings]').waitFor();
 await p.goForward();await p.locator('[data-rating-id]').first().waitFor();
});

test('a first-time player can complete league ratings and later rate only a new peer',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:375,height:760}});
 p.setDefaultTimeout(4500);await routeFixture(p);await p.goto(base+'?ratings=1');
 const click=name=>p.getByRole('button',{name}).first().click();
 await p.evaluate(()=>{
   scenario.member=null;testdb.games.length=0;testdb.game_signups.length=0;
   scenario.memberForSignup=testdb.players[12];
   testdb.players.splice(1,14,scenario.memberForSignup);
 });
 await p.locator('#player-phone-input').fill('0000000000');await click(/המשך/);
 await p.locator('#new-player-name').fill('שחקן בדיקה');
 await p.locator('#new-player-age').fill('31');await click(/^ימין$/);await click(/^שלח הרשמה$/);
 await p.getByText('דירגת 0 מתוך 1',{exact:true}).waitFor();
 await p.getByRole('radio',{name:'דירוג 3.5 מתוך 5',exact:true}).click();
 await p.getByText(/דירגת את כולם!/).waitFor();
 await click(/נותרו לדירוג/);
 assert.equal(await p.locator('[data-rating-id]').count(),0);
 await p.evaluate(()=>{
   testdb.players.push({...testdb.players[0],id:'new',full_name:'שחקן חדש'});
   window.dispatchEvent(new Event('focus'));
 });
 await p.getByText('דירגת 1 מתוך 2',{exact:true}).waitFor();
 assert.equal(await p.locator('[data-rating-id]').count(),1);
 assert.equal(await p.locator('[data-rating-id]').getAttribute('data-rating-id'),'new');
 assert.deepEqual(await p.evaluate(()=>[scenario.votes,testdb.game_signups.length]),[{p0:3.5},0]);
});

test('Yarka League phone-only profile and voting with a private manager-only WhatsApp action',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:360,height:780},timezoneId:'Asia/Jerusalem'});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4000);
 const click=name=>p.getByRole('button',{name}).first().click();
 await routeFixture(p);await p.goto(base);
 assert.match(await p.title(),/ירכא ליג/);await p.getByText('YARKA LEAGUE',{exact:true}).first().waitFor();

 await click(/הפרופיל שלי/);assert.equal(p.url(),base+'?profile=1');
 await p.locator('#player-phone-input').fill('\u200e+972 50-1234567\u200e');await click(/המשך/);
 await p.getByRole('button',{name:/עריכת פרופיל/}).waitFor();
 assert.equal(await p.locator('.yfp-average,.yfp-share,.yfp-code').count(),0);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await p.reload();await p.getByRole('button',{name:/עריכת פרופיל/}).waitFor();
 assert.equal(await p.locator('[autocomplete=one-time-code]').count(),0);
 await click(/החלפת שחקן/);await p.locator('#player-phone-input').waitFor();
 await p.goto(base+'?ratings=1');
 await p.locator('#player-phone-input').fill('0501234567');await click(/המשך/);
 await p.locator('[data-rating-id=p0]').waitFor();
 assert.equal(await p.locator('[autocomplete=one-time-code],.yfp-share,[data-average]').count(),0);
 await p.locator('[data-rating-id=p0] button[aria-label="דירוג 3.5 מתוך 5"]').click();
 await p.waitForFunction(()=>scenario.votes.p0===3.5);
 assert.equal(await p.evaluate(()=>Object.hasOwn(scenario.writes[0][1],'p_access')),false);
 await p.evaluate(()=>{scenario.admin=true;scenario.userEvent('SIGNED_IN',{user:{id:'admin'}})});
 await p.evaluate(()=>{testdb.players[0].phone='0501234567';testdb.players[1].phone='0521234567'});
 await click(/ניהול$/);await click(/^שחקנים ודירוגים$/);await click(/כרטיסי שחקנים/);
 await p.getByRole('searchbox',{name:'חיפוש לפי שם או טלפון'}).fill('+972 50-123-4567');
 assert.equal(await p.locator('[id^="league-player-p"]').count(),1);
 await p.locator('#league-player-p0').getByRole('button',{name:/כרטיס שחקן/}).click();
 const wa=new URL(await p.locator('.yfp-share').getAttribute('href'));
 assert.equal(wa.searchParams.get('phone'),'972501234567');
 assert.ok(wa.searchParams.get('text').includes('מתוך 5'));
 assert.equal(await p.locator('[data-code-draft],.yfp-code').count(),0);
 assert.doesNotMatch(await p.locator('main').innerText(),/קוד כניסה|בקשת קוד/);
 await p.evaluate(()=>{scenario.patch={phone:'0521234567'};window.dispatchEvent(new Event('focus'))});
 await p.locator('.yfp-share[href*="972521234567"]').waitFor();
 await click(/^חזרה$/);
 await p.getByRole('searchbox',{name:'חיפוש לפי שם או טלפון'}).fill('שחקן 15');
 assert.equal(await p.locator('[id^="league-player-p"]').count(),1);
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 assert.deepEqual(errors,[]);
});

test('opening alert keeps WhatsApp manual, opens the right game and rechecks availability',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:320,height:750},timezoneId:'America/New_York'});
 const errors=[],external=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4000);
 p.on('request',r=>{if(r.url().includes('whatsapp.com'))external.push(r.url())});
 const row={id:'ba080206-1132-4cd9-b3e6-d8ab6a558fe5',kind:'opening',target_id:mainId,
  game_date:'2099-01-23',start_time:'20:00',name:'משחק דוגמה',created_at:new Date().toISOString()};
 await routeFixture(p);
 await p.goto(base+'?alert='+row.id);
 await p.locator('input[type=password]').waitFor();
 assert.equal(await p.locator('.yfa-opening').count(),0);
 await p.addInitScript(row=>{window.startAsManager=[row]},row);
 await p.goto(base+'?alert='+row.id);
 const box=p.locator('.yfa-opening');
 const share=box.getByRole('link',{name:'שליחה לקבוצה בוואטסאפ'});
 await share.waitFor();
 await p.waitForFunction(()=>scenario.alerts[0].read_at);
 assert.equal(new URL(p.url()).searchParams.has('alert'),false);
 const url=new URL(await share.getAttribute('href'));
 assert.equal(url.hostname,'api.whatsapp.com');
 assert.deepEqual([...url.searchParams.keys()],['text']);
 const text=url.searchParams.get('text');
 assert.ok(text.includes(base+'?game='+mainId+'&invite=1'));
 assert.match(text,/ההרשמה פתוחה עכשיו/);
 assert.doesNotMatch(text,/alert=|0501234567/);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 const change=async patch=>p.evaluate(patch=>{
  Object.assign(testdb.games[0],patch);scenario.callbacks.games({eventType:'UPDATE'});
 },patch);
 await change({max_players:12});
 await p.waitForFunction(()=>new URL(document.querySelector('.yfa-opening a').href).searchParams.get('text').includes('הסגל מלא'));
 await change({opens_at:'2099-01-22T10:00:00Z'});
 await box.getByText(/מועד הפתיחה השתנה/).waitFor();
 assert.equal(await share.count(),0);
 await change({opens_at:null,status:'closed'});
 await box.getByText(/ההרשמה סגורה/).waitFor();
 assert.equal(await share.count(),0);
 await change({status:'open',cancelled:true});
 await box.waitFor({state:'detached'});
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
});

test('live opening toast and bell both open the manager WhatsApp draft',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:340,height:750}});p.setDefaultTimeout(4000);
 await routeFixture(p); await p.addInitScript(()=>{window.startAsManager=[]});await p.goto(base);
 await p.waitForFunction(()=>!!window.scenario?.callbacks.admin_alerts);
 await p.evaluate(target_id=>{
  const row={id:'alert-open',kind:'opening',name:'משחק בדיקה',game_date:'2099-01-23',start_time:'20:00',target_id,created_at:new Date().toISOString()};
  scenario.alerts.unshift(row);scenario.callbacks.admin_alerts({eventType:'INSERT',new:row});
 },mainId);
 const pop=p.locator('.yfa-toast');
 await pop.waitFor();assert.match(await pop.innerText(),/ההרשמה נפתחה/);assert.match(await pop.innerText(),/20:00/);
 await pop.getByRole('button',{name:/וואטסאפ/}).click();
 const link=p.locator('.yfa-opening a');await link.waitFor();
 await p.getByRole('button',{name:/^← חזרה$/}).first().click();
 await link.waitFor({state:'detached'});
 await p.locator('.yfa-bell').click();
 await p.locator('.yfa-event').filter({hasText:/וואטסאפ/}).click();await link.waitFor();
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});

test('private opening test offers a truthful scheduled WhatsApp draft and leaves the real game untouched',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:375,height:800}});p.setDefaultTimeout(3400);
 const row={id:'ab080206-1132-4cd9-b3e6-d8ab6a558fe5',kind:'opening_test',target_id:mainId,
  game_date:'2099-01-23',start_time:'20:00',created_at:new Date().toISOString()};
 await routeFixture(p);
 await p.addInitScript(row=>{
  window.startAsManager=[row];
  Object.defineProperty(window,'testdb',{set(v){v.games[0].opens_at='2099-01-22T10:00:00Z';this._fixture=v},get(){return this._fixture}});
 },row);
 await p.goto(base+'?alert='+row.id);
 const box=p.locator('.yfa-opening');
 await box.getByText(/בדיקת התראה/).waitFor();
 const url=new URL(await box.getByRole('link',{name:'שליחה לקבוצה בוואטסאפ'}).getAttribute('href'));
 assert.equal(url.hostname,'api.whatsapp.com');
 assert.match(url.searchParams.get('text'),/פתיחת ההרשמה/);
 assert.doesNotMatch(url.searchParams.get('text'),/ההרשמה פתוחה עכשיו|alert=/);
 assert.ok(url.searchParams.get('text').includes(mainId));
 assert.equal(await p.evaluate(()=>scenario.updates.length),0);
 await p.reload();await box.getByText(/בדיקת התראה/).waitFor();
 assert.equal(new URL(p.url()).searchParams.has('alert'),false);
 assert.equal(await p.evaluate(()=>scenario.updates.length),0);
});

async function reloadPage(t,manager=false){
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>browser.close());
 const ctx=await browser.newContext({viewport:{width:360,height:640},timezoneId:'Asia/Jerusalem'});
 const p=await ctx.newPage();
 const errors=[];p.on('pageerror',e=>errors.push(e.message));t.after(()=>assert.deepEqual(errors,[]));
 p.setDefaultTimeout(4500);await routeFixture(p);
 if(manager)await p.addInitScript(()=>{if(!sessionStorage.getItem('signedOut'))window.startAsManager=[]});
 await p.goto(base);await p.waitForFunction(()=>!!window.scenario?.userEvent);
 return [p,pattern=>p.getByRole('button',{name:pattern}).first().click()];
}

test('automatic report audit needs no live scores and checks again before accepting an anomaly',async t=>{
 const [p,click]=await reloadPage(t,true);
 await p.setViewportSize({width:340,height:820});
 await p.clock.setFixedTime(new Date('2026-12-26T13:00:00Z'));
 await p.evaluate(()=>{
   const g=testdb.games[0];testdb.games=[g];
   Object.assign(g,{game_date:'2026-12-26',start_time:'08:00',end_time:'10:00',status:'closed'});
   scenario.reviewRows=testdb.players.slice(0,12).map((r,i)=>({
     player_id:r.id,full_name:r.full_name,game_id:g.id,game_date:g.game_date,start_time:g.start_time,
     team_no:Math.floor(i/4)+1,team_count:3,conflict:false,team_wins:1,approved_wins:null,
     goals:i===0?7:0,assists:0,wins:1,saves:i===0?11:0,revision:1,snapshot:'test',approved:false
   }));
   scenario.auditData={history:{p0:{n:5,saves:1}}};
 });
 await click(/ניהול$/);await click(/^ניהול משחק$/);await click(/^דיווחים$/);
 await p.locator('.yl-audit').getByText(/אומדן של 3/).waitFor();
 const team=p.locator('.yl-review-team[data-team="1"]');
 await p.locator('.yl-check-links').getByRole('button',{name:/קבוצה ג.*לא נמצאה סתירה/}).click();
 assert.equal(await p.evaluate(()=>document.activeElement.dataset.team),'3');
 await p.locator('.yl-check-links').getByRole('button',{name:/קבוצה א.*סתירה בנתונים/}).click();
 assert.equal(await p.evaluate(()=>document.activeElement.dataset.team),'1');
 await team.locator('.yl-check[data-level=error]').first().waitFor();
 await team.getByText(/גבוה מהרגיל.*הצלות/).waitFor();
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 const approve=team.getByRole('button',{name:'אישור הדיווח'}).first();
 const warnings=[];
 p.once('dialog',d=>{warnings.push(d.message());return d.dismiss()});
 await approve.click();
 await p.locator('.yl-reviews [role=alert]').filter({hasText:/ללא שינוי/}).waitFor();
 assert.match(warnings[0],/הצלות/);assert.match(warnings[0],/דווחו 7/);
 assert.equal(await p.evaluate(()=>!!scenario.checked),false);
 p.once('dialog',d=>d.accept());await approve.click();
 await p.waitForFunction(()=>scenario.reviewRows[0].approved);
 assert.deepEqual(await p.evaluate(()=>scenario.checked.p_token),['v',1]);
 assert.equal(await p.evaluate(()=>scenario.roundReads||0),0);
 await p.locator('.yrb-optional > summary').click();
 await p.waitForFunction(()=>scenario.roundReads===1);
 await p.locator('.yrb-standings').waitFor();
});

test('manager date list runs newest to oldest, marks only finished games and keeps all tools accessible',async t=>{
 const [p,click]=await reloadPage(t,true);
 await p.setViewportSize({width:320,height:740});
 await p.clock.install({time:new Date('2026-12-26T07:59:40Z')});
 await p.evaluate(()=>{
   const game=testdb.games[0];
   Object.assign(game,{game_date:'2026-12-26',start_time:'08:00',end_time:'10:00'});
   testdb.games=[
     {...game,id:'past',game_date:'2026-12-23'},game,
     {...game,id:'next',start_time:'19:00',end_time:'21:00'},
     {...game,id:'cancelled',cancelled:true},
     {...game,id:'later',game_date:'2026-12-30'},
     {...game,id:'paused',series_paused:true}
   ];
 });
 await click(/ניהול$/);
 const selected=p.locator('.yfm-picker-current'),choices=p.locator('.yfm-picker-options button');
 await selected.waitFor();
 assert.match(await selected.innerText(),/מתנהל עכשיו/);
 assert.equal(await p.getByText(/ניהול משחק בודד/).count(),0);
 assert.ok(await p.locator('.yfa-section-toggle').count()>=7);
 assert.equal(await p.locator('.yfa-section-toggle[aria-expanded=true]').count(),0);
 await selected.click();
 assert.deepEqual(await choices.evaluateAll(rows=>rows.map(b=>b.dataset.fixture)),
  ['later','next','11111111-1111-4111-8111-111111111111','past']);
 const ended=p.locator('.yfm-picker-options .yfm-finished');
 assert.equal(await ended.count(),1);
 assert.match(await ended.innerText(),/הסתיים/);
 assert.equal(await ended.evaluate(b=>getComputedStyle(b).backgroundColor),'rgb(217, 249, 157)');
 await p.clock.fastForward(35000);
 await p.locator('.yfm-picker-current.yfm-finished').waitFor();
 assert.equal(await ended.count(),2);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await p.keyboard.press('Escape');
 assert.equal(await choices.count(),0);
 await selected.click();await choices.last().click();
 assert.match(await selected.innerText(),/23\/12/);
 await click(/^ניהול משחק$/);
 await p.locator('#game-past.yfm-finished').waitFor();
 assert.equal(await p.locator('.yfm-panes button').count(),5);
 await click(/כל המשחקים והוספת משחק/);
 await p.locator('.league-tabs').waitFor();
 await p.locator('.league-past > summary').click();
 await p.locator('#game-past.yfm-finished').waitFor();
 assert.deepEqual(await p.locator('article[data-game-id]').evaluateAll(rows=>rows.map(b=>b.dataset.gameId)),
   ['later','next',mainId,'past']);
 assert.equal(await p.evaluate(()=>scenario.updates.length+scenario.writes.length),0);
});

test('admin groups keep user selections on refresh and can open the game creator with an empty schedule',async t=>{
 const [p,click]=await reloadPage(t,true);
 await p.evaluate(()=>{testdb.games=[]});
 await click(/ניהול$/);
 await p.getByText('אין משחקים לבחירה').waitFor();
 await p.getByRole('button',{name:/כל המשחקים והוספת משחק/}).waitFor();
 await click(/^שחקנים ודירוגים$/);await click(/משחקים קבועים/);
 await p.reload();
 await p.getByRole('button',{name:/כרטיסי שחקנים/}).waitFor();
 await p.locator('#ys-schedule-content').waitFor();
 await click(/משחקים קבועים/);await click(/^שחקנים ודירוגים$/);
 assert.equal(await p.locator('.yfa-section-toggle[aria-expanded=true]').count(),0);
 await p.evaluate(()=>{testdb.games=[]});
 await click(/כל המשחקים והוספת משחק/);
 await p.getByText('אין משחקים קרובים').waitFor();
 await p.getByRole('button',{name:/משחק חדש/}).waitFor();
});

test('an explicit manager date persists on reload and a booking can be opened independently',async t=>{
 const [p,click]=await reloadPage(t,true);
 await click(/ניהול$/);
 const current=p.locator('.yfm-picker-current');
 await current.click();
 await p.locator('[data-fixture=second]').click();
 await click(/שריונים חד־פעמיים שאושרו/);
 await p.locator('#league-booking-reg').waitFor();
 await p.reload();
 await p.locator('#league-booking-reg').waitFor();
 await current.waitFor();
 assert.match(await current.innerText(),/24\/1/);
 assert.equal(await p.locator('.yfa-section-toggle[aria-expanded=true]').count(),1);
 await click(/^ניהול משחק$/);
 await p.locator('#game-second').waitFor();
 assert.equal(await p.evaluate(()=>scenario.updates.length+scenario.writes.length),0);
});

test('reload restores manager games, open panels, position and ratings without replaying changes',async t=>{
 const [p,click]=await reloadPage(t,true);
 await click(/ניהול$/);await click(/כל המשחקים והוספת משחק/);
 const card=p.locator('#game-'+mainId);
 await card.locator('summary').first().click();
 await card.locator('.yfm-admin[open]').waitFor();
 await p.evaluate(()=>window.scrollTo(0,740));await p.waitForTimeout(130);
 const y=await p.evaluate(()=>scrollY);assert.ok(y>=500);
 await p.reload();
 await card.locator('.yfm-admin[open]').waitFor();
 await p.waitForFunction(y=>Math.abs(scrollY-y)<=3,y);
 assert.equal(await p.evaluate(()=>scenario.updates.length+scenario.writes.length),0);
 await click(/^דירוג$/);
 await p.locator('[data-rating-id=p0]').waitFor();
 await click(/נותרו לדירוג/);
 await p.reload();await p.locator('[data-rating-id=p0]').waitFor();
 assert.match(await p.locator('.league-tab.current').innerText(),/דירוג/);
 await click(/מעקב דירוגים/);await click(/דירוגים שקיבלו/);
 await p.locator('.yfpr-player button').first().click();
 await p.reload();await p.locator('.yfpr-details').waitFor();
 assert.equal(await p.getByRole('button',{name:/דירוגים שקיבלו/}).getAttribute('aria-pressed'),'true');
 assert.equal(await p.evaluate(()=>scenario.progressCalls),1);
 await p.evaluate(()=>sessionStorage.setItem('signedOut','yes'));
 await p.reload();await p.locator('input[type=password]').waitFor();
 assert.equal(await p.locator('.yfpr-player').count(),0);
 assert.equal(await p.evaluate(()=>scenario.progressCalls||0),0);
});

test('reload restores the manager player card, not the directory search, and cannot grant a new tab access',async t=>{
 const [p,click]=await reloadPage(t,true);
 await click(/ניהול$/);await p.reload();await click(/^שחקנים ודירוגים$/);await click(/כרטיסי שחקנים/);
 const search=p.getByRole('searchbox',{name:/חיפוש לפי שם או טלפון/});
 await search.fill('שחקן 15');
 await p.locator('#league-player-p14 .yfl-player-link').click();await p.locator('.yfp-profile').waitFor();
 await p.reload();await p.locator('.yfp-profile').waitFor();
 assert.match(await p.locator('.yfp-profile').innerText(),/שחקן 15/);
 assert.doesNotMatch(await p.evaluate(()=>JSON.stringify(history.state)),/שחקן 15|0501234567|rating":|password/);
 await click(/^חזרה$/);await search.waitFor();assert.equal(await search.inputValue(),'');
 await p.reload();await search.waitFor();
 const other=await p.context().newPage();await routeFixture(other);await other.goto(base);
 await other.locator('.league-week').waitFor();assert.equal(await other.locator('.yfl-player-link').count(),0);
});

test('reload restores the chosen week, field booking, public enrollment and rating within a game',async t=>{
 const [p,click]=await reloadPage(t);
 const week=p.locator('.league-week bdi');
 await click(/^הבא$/);const date=await week.innerText();await p.reload();assert.equal(await week.innerText(),date);
 await p.locator('[data-nav=book]').click();await p.locator('main input').first().waitFor();
 await p.reload();await p.locator('main input').first().waitFor();
 assert.equal(await p.locator('[data-nav=book]').count(),0);
 await p.goto(base);await p.locator('[data-nav=players]').click();await p.locator('#player-phone-input').waitFor();
 await p.reload();await p.locator('#player-phone-input').waitFor();
 await p.goto(base+'?game='+mainId);await p.locator('#player-phone-input').fill('0501234567');await click(/המשך/);
 await click(/^אני מגיע$/);await click(/דירוג שחקנים/);
 await p.locator('[data-rating-id=p0]').waitFor();await p.reload();await p.locator('[data-rating-id=p0]').waitFor();
 assert.equal(new URL(p.url()).searchParams.get('game'),mainId);
 assert.doesNotMatch(await p.evaluate(()=>JSON.stringify(history.state)),/0501234567/);
 await p.goto(base+'?profile=1');await p.locator('.yfp-profile').waitFor();
});

test('reload restores the selected calendar booking from fresh data and closing it sticks',async t=>{
 const [p]=await reloadPage(t);
 const event=p.locator('main button').filter({hasText:'קבוצת ניסיון'}).first();
 await event.click();
 const detail=p.locator('h3').filter({hasText:'קבוצת ניסיון'});
 await detail.waitFor();
 await p.reload();await detail.waitFor();
 assert.doesNotMatch(await p.evaluate(()=>JSON.stringify(history.state)),/קבוצת ניסיון|קפטן/);
 await p.getByRole('button',{name:'×',exact:true}).first().click();
 await detail.waitFor({state:'hidden'});
 await p.reload();await event.waitFor();assert.equal(await detail.count(),0);
});

test('home match counts down to the actual opening and switches from roster to waitlist in place',async t=>{
 const [p]=await reloadPage(t);
 const hero=p.locator('.yfl-matchday');
 await hero.waitFor();
 assert.equal(await hero.getByRole('progressbar').getAttribute('aria-valuenow'),'12');
 await p.evaluate(()=>{
   testdb.games[0].opens_at=new Date(Date.now()+3500).toISOString();scenario.callbacks.games({});
 });
 await hero.getByRole('timer').waitFor();
 assert.match(await hero.innerText(),/פתיחת ההרשמה/);
 await hero.getByRole('timer').waitFor({state:'detached',timeout:6000});
 assert.match(await hero.innerText(),/ההרשמה פתוחה/);
 await p.evaluate(()=>{
   for(let i=0;i<7;i++)testdb.game_signups.push({game_id:testdb.games[0].id,player_id:'extra'+i});
   scenario.callbacks.game_signups({});
 });
 await hero.getByText(/1 בהמתנה/).waitFor();
 assert.equal(await hero.getByRole('progressbar').getAttribute('aria-valuenow'),'18');
 await p.locator('.league-next').click();
 await p.locator('#player-phone-input').waitFor();assert.equal(new URL(p.url()).searchParams.get('game'),mainId);
 assert.equal(await p.evaluate(()=>scenario.writes.length),0);
});

test('the blue bench line tracks the live waitlist separately from the green roster',async t=>{
 const [p]=await reloadPage(t);
 const hero=p.locator('.yfl-matchday'), bench=hero.locator('.yfl-bench');
 await hero.locator('.ym-meter').waitFor();
 assert.equal(await bench.locator('.yfl-bench-filled').count(),0);
 assert.match(await bench.innerText(),/0 בהמתנה/);
 for(const [count,width] of [[1,320],[4,390],[24,1024],[0,360]]) {
   await p.setViewportSize({width,height:790});
   await p.evaluate(count=>{
     testdb.game_signups=Array.from({length:18+count},(_,i)=>({game_id:testdb.games[0].id,player_id:'player'+i}));
     scenario.callbacks.game_signups({});
   },count);
   await bench.getByText(count+' בהמתנה',{exact:true}).waitFor();
   assert.equal(await hero.locator('.ym-filled').count(),18);
   const filled=bench.locator('.yfl-bench-filled');
   assert.equal(await filled.count(),count);
   if(count>0){
     const [red,green,blue]=await filled.first().evaluate(el=>getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number));
     assert.ok(blue>green && green>red);
   }
   const top=await hero.locator('.ym-meter').boundingBox();
   const bottom=await bench.locator('.yfl-bench-track').boundingBox();
   assert.ok(bottom.y>=top.y+top.height && Math.abs(top.width-bottom.width)<1);
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }
});

test('home fixture recovers on reconnect, does not invent availability and keeps all shortcuts usable',async t=>{
 const [p]=await reloadPage(t);
 const hero=p.locator('.yfl-matchday');await hero.waitFor();
 await p.evaluate(()=>{scenario.noMatchData=true;window.dispatchEvent(new Event('online'))});
 await hero.getByRole('button',{name:/ניסיון נוסף/}).waitFor();
 await p.evaluate(()=>{scenario.noMatchData=false;testdb.games[0].cancelled=true;testdb.games[1].status='closed';window.dispatchEvent(new Event('online'))});
 await hero.getByText(/ההרשמה סגורה/).first().waitFor();
 await p.evaluate(()=>{testdb.games[1].series_paused=true;scenario.callbacks.games({})});
 await hero.getByText(/אין משחק קרוב/).waitFor();
 assert.equal(await p.locator('.league-next').count(),0);
 for(const width of [320,390,768,1280]){
  await p.setViewportSize({width,height:740});
  assert.equal(await p.locator('main [data-nav]').count(),4);
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }
 await p.locator('[data-nav=players]').click();await p.locator('#player-phone-input').waitFor();
 assert.equal(new URL(p.url()).searchParams.has('game'),false);
});

test('a late attendance mark unlocks reporting on the open profile, then the server can close a stale form',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:360,height:780},timezoneId:'America/Los_Angeles'});
 p.setDefaultTimeout(4500);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await routeFixture(p);
 await p.clock.install({time:new Date('2031-08-03T03:00:00Z')});
 await p.goto(base);
 await p.evaluate(()=>{scenario.history=[{game_id:'past',game_date:'2026-12-23',start_time:'20:20',end_time:'22:00',
   started:true,state:'registered',can_report:false,report:null,report_server_now:'2026-12-23T21:00:00Z',
   report_opens_at:'2026-12-23T20:00:00Z',report_closes_at:'2026-12-24T20:00:00Z'}]});
 await p.getByRole('button',{name:/הפרופיל שלי/}).first().click();
 await p.locator('#player-phone-input').fill('0501234567');
 await p.getByRole('button',{name:/המשך/}).first().click();
 await p.locator('.yfp-profile').waitFor();
 assert.equal(await p.locator('.yfp-report-edit').count(),0);
 await p.evaluate(()=>Object.assign(scenario.history[0],{state:'present',can_report:true}));
 await p.clock.fastForward(61000);
 await p.locator('.yfp-report-edit').click();
 await p.getByRole('button',{name:'הוספת שער'}).click();
 await p.getByLabel('ניצחונות',{exact:true}).fill('0');
 await p.evaluate(()=>Object.assign(scenario.history[0],{can_report:false,report_server_now:'2026-12-24T20:00:00Z'}));
 await p.getByRole('button',{name:'שמירת דיווח'}).click();
 await p.waitForFunction(()=>scenario.profileReads>=3);
 await p.locator('.yfp-profile').waitFor();
 assert.equal(await p.locator('.yfp-report-edit,.yfp-report-form').count(),0);
 assert.equal(await p.evaluate(()=>scenario.history[0].report),null);
 assert.doesNotMatch(await p.locator('body').innerText(),/private-error/);
 assert.deepEqual(errors,[]);
});

test('a registered player can report at kickoff before attendance and the report still needs review',async t=>{
 const [p,click]=await reloadPage(t);
 await p.evaluate(()=>{scenario.history=[{game_id:'live',game_date:'2026-12-26',start_time:'08:00',end_time:'10:00',
   started:true,state:'registered',can_report:true,report:null,report_server_now:'2026-12-26T06:00:01Z',
   report_opens_at:'2026-12-26T06:00:00Z',report_closes_at:'2026-12-27T08:00:00Z'}]});
 await click(/הפרופיל שלי/);
 await p.locator('#player-phone-input').fill('0501234567');await click(/המשך/);
 await click(/דיווח נתוני משחק/);
 assert.equal(await p.evaluate(()=>scenario.history[0].state),'registered');
 await click(/^הוספת שער$/);await click(/^הוספת ניצחון$/);
 await click(/^שמירת דיווח$/);
 await p.getByText('ממתין לאישור',{exact:true}).first().waitFor();
 assert.deepEqual(await p.evaluate(()=>[scenario.history[0].state,scenario.history[0].report.approved]),['present',false]);
 assert.equal(await p.locator('.yfm-picker,.yfm-panes,.yl-reviews').count(),0);
});

test('report reminder opt-in follows the player across cards and disconnects on player switch',async t=>{
 const [p,click]=await reloadPage(t);
 await p.setViewportSize({width:320,height:850});
 await p.addInitScript(()=>{
   window.benchFixture=(s,db)=>{db.game_signups[0].player_id=s.member.id;};
   const sub={endpoint:'https://fcm.googleapis.com/mock',toJSON(){return {endpoint:this.endpoint}}};
   const registration={active:{state:'activated',postMessage(msg,ports){
     if(msg.feature==='report')ports[0].postMessage('league-push-report-v1');
   }},pushManager:{getSubscription:async()=>sub}};
   const sw={register:async()=>registration,getRegistration:async()=>registration,ready:Promise.resolve(registration)};
   Object.defineProperty(navigator,'serviceWorker',{value:sw});
   const enabled=sessionStorage.getItem('mock-granted');
   const mock={permission:enabled?'granted':'default',async requestPermission(){
     sessionStorage.setItem('mock-granted','once');this.permission='granted';return 'granted';
   }};
   Object.defineProperty(window,'Notification',{value:mock});
 });
 await p.goto(base+'?game='+mainId);
 await p.locator('#player-phone-input').fill('0501234567');await click(/המשך/);
 const off=p.getByRole('button',{name:'תזכורת לדיווח בסיום המשחק',exact:true});
 const on=p.getByRole('button',{name:'ביטול תזכורות לדיווח',exact:true});
 await off.waitFor();
 assert.equal(await p.evaluate(()=>sessionStorage.getItem('mock-granted')),null);
 await off.click();await on.waitFor();
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 assert.equal(await p.evaluate(()=>sessionStorage.getItem('mock-report')),'enabled');
 await p.goto(base+'?profile=1');await on.waitFor();
 await on.click();await off.waitFor();
 assert.equal(await p.evaluate(()=>sessionStorage.getItem('mock-report')),null);
 await off.click();await on.waitFor();
 await click(/החלפת שחקן/);await p.locator('#player-phone-input').waitFor();
 await p.waitForFunction(()=>!sessionStorage.getItem('mock-report'));
});

test('report reminder link after login opens only the matching editable game, without submitting',async t=>{
 const [p,click]=await reloadPage(t);
 await p.addInitScript(id=>{
   window.benchFixture=s=>{
     const g={game_date:'2026-12-26',start_time:'08:00',end_time:'10:00',state:'registered',started:true,report:null,
       can_report:true,report_server_now:'2026-12-26T10:00:01Z',report_opens_at:'2026-12-26T06:00:00Z',report_closes_at:'2026-12-27T08:00:00Z'};
     s.history=[{...g,game_id:'newer',start_time:'09:00'},{...g,game_id:id}];
   };
 },mainId);
 await p.goto(base+'?profile=1&report='+mainId);
 await p.locator('#player-phone-input').fill('0501234567');await click(/המשך/);
 const form=p.locator('.yfp-report-form');
 await form.waitFor();assert.equal(await form.count(),1);
 assert.match(await form.locator('xpath=ancestor::li').innerText(),/08:00/);
 assert.equal(await p.evaluate(()=>!!scenario.lastSave),false);
 await click(/^הוספת שער$/);await click(/^הוספת ניצחון$/);await click(/^שמירת דיווח$/);
 await p.getByText('ממתין לאישור',{exact:true}).first().waitFor();
 assert.equal(await p.evaluate(()=>scenario.lastSave.p_game),mainId);
 await click(/^חזרה$/);
 assert.equal(new URL(p.url()).searchParams.has('report'),false);
 await p.goto(base+'?profile=1&report=11111111-1111-4111-8111-111111111112');
 await p.getByText(/המשחק מהתזכורת אינו פתוח/).waitFor();
 assert.equal(await form.count(),0);
 assert.equal(await p.evaluate(()=>!!scenario.lastSave),false);
});

test('check-in reminders open the correct manager section and never carry manager permissions to a new tab',async t=>{
 const [p]=await reloadPage(t,true);
 await p.waitForFunction(()=>!!scenario.callbacks.admin_alerts);
 for(const [kind,label] of [['confirmation_due','סגל'],['attendance_due','נוכחות']]){
   await p.evaluate(({kind,id})=>{
     if(kind==='attendance_due')Object.assign(testdb.games[0],{game_date:'2020-01-01'});
     scenario.alerts.unshift({id:kind,kind,target_id:id,game_date:testdb.games[0].game_date,
       start_time:'20:00',created_at:new Date().toISOString()});
     scenario.callbacks.admin_alerts({eventType:'INSERT',new:scenario.alerts[0]});
   },{kind,id:mainId});
   const toast=p.locator('.yfa-toast');
   await toast.getByRole('button',{name:'פתיחת ההתראה'}).click();
   await p.locator('#game-'+mainId+' .yfm-panes [aria-pressed=true]').filter({hasText:label}).waitFor();
   assert.equal(await p.locator('[data-game-id]').count(),1);
   await toast.waitFor({state:'hidden'});
 }
 const other=await p.context().newPage();
 await routeFixture(other);
 await other.goto(p.url());
 await other.locator('#player-phone-input').waitFor();
 assert.equal(await other.locator('.yfm-panes,.yfm-attendance-body,.yfm-manage-link').count(),0);
});

test('the focused game manager separates elapsed time, promotion confirmations, attendance and approvals',async t=>{
 const [p,click]=await reloadPage(t,true);
 await p.setViewportSize({width:350,height:800});
 await p.clock.install({time:new Date('2026-12-25T18:00:00Z')});
 await p.evaluate(()=>{
   const game=testdb.games[0];
   Object.assign(game,{game_date:'2026-12-26',start_time:'08:00',end_time:'10:00',opens_at:'2026-12-25T06:00:00Z'});
   scenario.promotions=[{id:'promoted',player_id:'p1',full_name:'שחקן 2',confirmed:false}];
   scenario.history=[{game_id:'other',game_date:'2026-12-23',start_time:'20:00',report:{wins:7,approved:false,revision:1}}];
 });
 await click(/ניהול$/);await click(/^ניהול משחק$/);
 await p.locator('.yfm-panes').waitFor();
 assert.equal(await p.locator('article[data-game-id]').count(),1);
 assert.equal(await p.locator('.league-tabs,.ys-panel,.yl-reviews').count(),0);
 const metrics=p.locator('.yfm-metrics');
 await metrics.getByText('50%',{exact:true}).waitFor();
 await metrics.getByText('92%',{exact:true}).waitFor();
 assert.match(await p.locator('.yfm-missing').innerText(),/שחקן 2/);
 await p.locator('.yfm-missing').click();
 await p.locator('.yfb-panel').waitFor();
 await click(/^קבוצות$/);
 await p.getByRole('button',{name:/חלוקה ל־3/}).waitFor();
 await click(/^הרשמה$/);await click(/^סגור רישום$/);
 await metrics.getByText('100%',{exact:true}).waitFor();
 await click(/^פתח רישום$/);await metrics.getByText('50%',{exact:true}).waitFor();
 await p.clock.fastForward(12*3600000+15000);
 await p.locator('.yfm-missing').getByText(/טרם סומנה נוכחות/).waitFor();
 await p.locator('.yfm-missing').click();
 await p.getByRole('group',{name:'שחקן 1',exact:true}).getByRole('button',{name:'הגיע',exact:true}).click();
 await metrics.getByText('8%',{exact:true}).waitFor();
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await click(/^דיווחים$/);
 await p.getByText('אין דיווחים שממתינים לאישור.').waitFor();
 assert.equal(await p.locator('.yl-review-game').count(),0);
 assert.equal(await p.evaluate(()=>Object.keys(scenario.marks).length),1);
});

test('match report goes from a private player profile to manager review, with stale approval blocked',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:340,height:810},timezoneId:'Asia/Jerusalem'});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(3800);
 const click=name=>p.getByRole('button',{name}).first().click();
 await routeFixture(p);await p.goto(base);
 await p.evaluate(()=>{scenario.history=[{game_id:'past',game_date:'2026-02-02',start_time:'20:00',end_time:'22:00',
    started:true,state:'present',can_report:true,report:null,report_server_now:'2026-02-02T20:05:00Z',
    report_opens_at:'2026-02-02T20:00:00Z',report_closes_at:'2026-02-03T20:00:00Z'}]});
 await click(/הפרופיל שלי/);
 await p.locator('#player-phone-input').fill('0501234567');await click(/המשך/);
 await click(/דיווח נתוני משחק/);
 await click(/^הוספת שער$/);await click(/^הוספת בישול$/);
 await p.getByLabel('הצלות',{exact:true}).fill('4');
 await click(/^הוספת ניצחון$/);
 await click(/^שמירת דיווח$/);
 await p.getByText('ממתין לאישור',{exact:true}).first().waitFor();
 assert.deepEqual(await p.evaluate(()=>scenario.lastSave),{p_player:'p12',p_access:'0501234567',p_admin:false,p_game:'past',p_stats:{goals:1,assists:1,saves:4,wins:1},p_revision:0});
 assert.equal(await p.locator('.yfp-average,.yl-reviews').count(),0);
 await p.evaluate(()=>Object.assign(scenario.history[0],{can_report:false,report_server_now:'2026-02-04T12:00:00Z'}));
 await p.evaluate(()=>{scenario.admin=true;scenario.userEvent('SIGNED_IN',{user:{id:'admin'}})});
 await click(/ניהול$/);await click(/כל המשחקים והוספת משחק/);
 const panel=p.locator('.yl-reviews');
 await panel.getByRole('button',{name:/דיווחי משחק לאישור/}).click();
 const approve=panel.getByRole('button',{name:/אישור הדיווח/});
 await approve.waitFor();
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await p.evaluate(()=>Object.assign(scenario.history[0].report,{goals:2,revision:2}));
 await approve.click();await panel.getByText(/הדיווח השתנה/).waitFor();
 assert.equal(await p.evaluate(()=>scenario.history[0].report.approved),false);
 await panel.locator('[data-revision="2"]').waitFor();await approve.click();
 await approve.waitFor({state:'hidden'});
 assert.deepEqual(await p.evaluate(()=>scenario.lastSave),{p_player:'p12',p_access:null,p_admin:true,p_game:'past',p_stats:{goals:2,assists:1,saves:4,wins:1},p_revision:2});
 assert.equal(await p.evaluate(()=>scenario.history[0].report.approved),true);
 assert.deepEqual(errors,[]);
});

test('age on match day governs the 2/2/1 draw across rerolls and stays private after publication',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:360,height:780},timezoneId:'Asia/Jerusalem'});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4500);
 const click=name=>p.getByRole('button',{name}).first().click();
 await routeFixture(p);
 await p.addInitScript(()=>{window.startAsManager=[]});
 await p.goto(base);
 await p.waitForFunction(()=>window.__appReady);
 await p.evaluate(()=>{
  const {players,game_signups,games}=testdb;
  while(players.length<19)players.push({...players[0],id:'p'+players.length,full_name:'שחקן '+(players.length+1)});
  players.forEach((p,i)=>{
    p.age_years=i<4?37+i:i===18?71:i<6?35:22+i%12;
    // Two 35-year-olds hit their anniversaries on match day and one day later.
    p.age_recorded_on=i===4?'2098-01-23':'2098-01-24';
    if(i>=12)game_signups.push({game_id:games[0].id,player_id:p.id});
  });
 });
 await click(/ניהול$/);await click(/כל המשחקים והוספת משחק/);
 const card=p.locator('#game-'+mainId);
 await card.locator('summary').first().click();
 await card.getByRole('button',{name:/חלוקה ל/}).click();
 const modal=p.getByRole('dialog');
 const expectSpread=async root=>{
   const counts=root.locator('.yfpitch-over35 strong');
   await counts.first().waitFor();
   assert.deepEqual((await counts.allTextContents()).sort(),['1','2','2']);
 };
 await expectSpread(modal);
 await click(/ערבב מחדש/);await expectSpread(modal);
 const message=new URL(await modal.getByRole('link',{name:'שתף טיוטה בוואטסאפ',exact:true}).getAttribute('href')).searchParams.get('text');
 assert.match(message,/מעל גיל 35/);
 assert.doesNotMatch(message,/גיל ממוצע|מעל גיל 35 ·|71|2098/);
 await click(/שמור ונעל/);
 await modal.waitFor({state:'hidden'});await expectSpread(card);
 const teams=await p.evaluate(()=>testdb.games[0].teams);
 const opening=teams.filter(t=>t.opens_match===true).map(t=>t.name);
 assert.equal(opening.length,2);
 assert.deepEqual(await card.locator('.yfm-opener strong').allTextContents(),opening);
 assert.ok(message.split('\n').some(line=>line.includes('משחק הפתיחה') && opening.every(name=>line.includes(name))));
 assert.deepEqual(teams.map(t=>t.players.length),[6,6,6]);
 assert.deepEqual(teams.map(t=>t.players.filter(p=>Number(p.id.slice(1))<5).length).sort(),[1,2,2]);
 assert.ok(teams.flatMap(t=>t.players).every(p=>p.id!=='p18'&&Object.keys(p).sort().join()==='id,name'));
 assert.deepEqual(errors,[]);
});

test('a manager chooses 4 teams for one game, promotes in order, shares, locks and returns to 3', async t=>{
 const [p,click]=await reloadPage(t,true);
 await p.evaluate(()=>{
   const db=testdb, g=db.games[0], players=db.players;
   for(let i=players.length;i<26;i++)players.push({...players[0],id:'p'+i,full_name:'שחקן '+(i+1),age_years:26+i%13});
   db.game_signups=players.slice(0,22).map(m=>({player_id:m.id,game_id:g.id}));
 });
 await click(/ניהול$/);await click(/כל המשחקים והוספת משחק/);
 const card=p.locator('#game-'+mainId);
 await card.locator('summary').first().click();
 const toggle=card.getByRole('checkbox',{name:'חלוקה ל־4 קבוצות'});
 await toggle.waitFor();
 assert.equal(await toggle.isChecked(),false);
 assert.match(await card.locator('.yfm-count').innerText(),/18\/18/);
 const prompts=[];
 let accept=false;
 p.on('dialog',async d=>{prompts.push(d.message());await (accept?d.accept():d.dismiss())});
 await toggle.click();
 assert.match(prompts[0],/4 מהספסל/);
 assert.equal(await p.evaluate(()=>scenario.updates.length),0);
 accept=true;
 await toggle.click();
 const split=card.getByRole('button',{name:'חלוקה ל־4 קבוצות'});
 await split.waitFor();
 assert.equal(await toggle.isChecked(),true);
 assert.match(await card.locator('.yfm-count').innerText(),/22\/24/);
 assert.match(await p.locator('#game-second').locator('.yfm-count').innerText(),/0\/18/);
 assert.match(decodeURIComponent(await card.locator('.yfm-toolbar a').getAttribute('href')),/24 הראשונים/);
 await split.click();
 const draw=p.locator('.yfm-dialog');
 await draw.locator('.yfpitch-grid').waitFor();
 const sizes=()=>draw.locator('.yfpitch-field').evaluateAll(all=>all.map(x=>x.children.length && x.querySelectorAll('.yfpitch-player').length).sort());
 assert.deepEqual(await sizes(),[5,5,6,6]);
 await draw.getByRole('button',{name:'ערבב מחדש'}).click();
 assert.deepEqual(await sizes(),[5,5,6,6]);
 const draft=new URL(await draw.getByRole('link',{name:/טיוטה עם ממוצעים/}).getAttribute('href')).searchParams.get('text');
 assert.match(draft,/🔴 \*קבוצה ד׳/);
 const verifyFour=async(root,text)=>{
   const means=await root.locator('.yfpitch-team .yfpitch-stats > span:first-child strong').allTextContents();
   const gap=await root.locator('.yfpitch-balance .yfpitch-stats strong').first().textContent();
   assert.equal(means.length,4);
   const scores=Array.from(text.matchAll(/ממוצע הקבוצה · (\d\.\d{2})/g),m=>m[1]);
   assert.deepEqual(scores,means.map(s=>s.split(' ')[0]));
   assert.equal(text.match(/פער בדירוג הממוצע · (\d\.\d{2})/)?.[1],gap.split(' ')[0]);
 };
 await verifyFour(draw,draft);
 assert.equal(await draw.getByRole('button',{name:'שיתוף תמונת הקבוצות'}).count(),1);
 await draw.getByRole('button',{name:'שמור ונעל קבוצות'}).click();
 await draw.waitFor({state:'hidden'});
 assert.equal(await toggle.isDisabled(),true);
 assert.equal(await card.locator('.yfpitch-team').count(),4);
 const saved=new URL(await card.getByRole('link',{name:/קבוצות עם ממוצעים/}).getAttribute('href')).searchParams.get('text');
 await verifyFour(card,saved);
 const opener=text=>text.split('\n').find(line=>line.includes('משחק הפתיחה'));
 assert.match(opener(saved),/קבוצה [אבגד]׳ מול .*קבוצה [אבגד]׳/);
 assert.equal(opener(saved),opener(draft));
 const savedPair=await p.evaluate(()=>testdb.games[0].teams.filter(t=>t.opens_match===true).map(t=>t.name));
 assert.equal(savedPair.length,2);
 assert.deepEqual(await card.locator('.yfm-opener strong').allTextContents(),savedPair);
 assert.equal(await p.evaluate(()=>testdb.games[0].teams.flatMap(t=>t.players).length),22);
 await card.getByRole('button',{name:'בטל חלוקה והסר נעילה'}).click();
 await split.waitFor();
 assert.deepEqual(await p.evaluate(()=>scenario.lineupChanges),['clear']);
 await p.evaluate(()=>{
   const db=testdb;
   db.game_signups=db.players.map(m=>({player_id:m.id,game_id:db.games[0].id}));
   scenario.callbacks.game_signups({});
 });
 await card.getByText('24/24',{exact:true}).waitFor();
 assert.equal(await card.locator('.yfm-reserves li').count(),2);
 await split.click();
 await draw.locator('.yfpitch-grid').waitFor();
 assert.deepEqual(await sizes(),[6,6,6,6]);
 await p.keyboard.press('Escape');
 await toggle.click();
 await card.getByRole('button',{name:'חלוקה ל־3 קבוצות'}).waitFor();
 assert.equal(await card.locator('.yfm-reserves li').count(),8);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});

test('a manager can edit or restore a published lineup on a phone without redrawing or changing the queue',async t=>{
 const [p,click]=await reloadPage(t,true);
 await p.setViewportSize({width:340,height:720});
 const [original,queue]=await p.evaluate(()=>{
   const {players,games}=testdb,g=games[0];
   while(players.length<20)players.push({...players[0],id:'p'+players.length,full_name:'שחקן '+(players.length+1)});
   testdb.game_signups=players.map(m=>({game_id:g.id,player_id:m.id}));
   g.teams=['א׳','ב׳','ג׳'].map((letter,i)=>({
     name:'קבוצה '+letter,players:players.slice(i*6,i*6+6).map(m=>({id:m.id,name:m.full_name})),
     ...(i===1?{}:{opens_match:true})
   }));
   return [g.teams,testdb.game_signups];
 });
 await click(/ניהול$/);await click(/כל המשחקים והוספת משחק/);
 const card=p.locator('#game-'+mainId),dialog=p.locator('.yfm-dialog');
 const button=(root,name)=>root.getByRole('button',{name,exact:true});
 const edit=button(card,'עריכת חלוקה'),restore=button(card,'שחזור החלוקה האחרונה');
 const save=button(dialog,'שמירת השינויים'),confirm=button(dialog,'אישור השחזור');
 const read=()=>p.evaluate(()=>testdb.games[0].teams);
 const pitch=root=>root.locator('.yfpitch-team').evaluateAll(all=>all.map(el=>
   Array.from(el.querySelectorAll('.yfpitch-name'),n=>n.textContent).sort()));
 const names=teams=>teams.map(t=>t.players.map(m=>m.name).sort());
 const stats=root=>root.locator('.yfpitch-team .yfpitch-stats').allTextContents();
 const swap=async()=>{
   await dialog.getByText('שחקן 1',{exact:true}).click();
   await dialog.getByText('שחקן 8',{exact:true}).click();
 };
 await card.locator('summary').first().click();
 await edit.click();await save.waitFor();
 assert.deepEqual(await pitch(dialog),names(original));
 assert.deepEqual(await stats(dialog),await stats(card));
 assert.equal(await button(dialog,'ערבב מחדש').count(),0);
 assert.ok(await save.isDisabled());
 await swap();
 assert.notDeepEqual(await stats(dialog),await stats(card));
 assert.deepEqual(await read(),original);
 await button(dialog,'ביטול החלפה').click();
 assert.deepEqual(await pitch(dialog),names(original));
 assert.ok(await save.isDisabled());
 await swap();
 await p.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
 assert.deepEqual(await read(),original);
 await edit.click();await save.waitFor();
 assert.deepEqual(await pitch(dialog),names(original));
 await swap();
 const swapped=structuredClone(original);
 [swapped[0].players[0],swapped[1].players[1]]=[swapped[1].players[1],swapped[0].players[0]];
 assert.deepEqual(await pitch(dialog),names(swapped));
 const changedStats=await stats(dialog);
 assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth));
 await save.click();await dialog.waitFor({state:'hidden'});
 const edited=await read();
 const byId=teams=>teams.map(t=>({...t,players:t.players.slice().sort((a,b)=>a.id.localeCompare(b.id))}));
 assert.deepEqual(byId(edited),byId(swapped));
 assert.deepEqual(await pitch(card),names(edited));
 assert.deepEqual(await stats(card),changedStats);
 await restore.click();await confirm.waitFor();
 assert.deepEqual(await pitch(dialog),names(original));
 assert.equal(await dialog.locator('button.yfpitch-player:enabled').count(),0);
 assert.deepEqual(await read(),edited);
 await p.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
 p.once('dialog',d=>d.accept());
 await button(card,'בטל חלוקה והסר נעילה').click();
 await card.locator('.yfm-published').waitFor({state:'hidden'});
 assert.equal(await read(),null);
 await restore.click();await confirm.waitFor();
 assert.deepEqual(await pitch(dialog),names(edited));
 assert.deepEqual(await dialog.locator('.yfm-opener strong').allTextContents(),['קבוצה א׳','קבוצה ג׳']);
 assert.equal(await read(),null);
 await confirm.click();await dialog.waitFor({state:'hidden'});
 assert.deepEqual(await read(),edited);
 assert.deepEqual(await pitch(card),names(edited));
 assert.deepEqual(await p.evaluate(()=>testdb.game_signups),queue);
 assert.deepEqual(await p.evaluate(()=>scenario.lineupChanges),['edit','clear','restore']);
 assert.equal(await p.evaluate(()=>scenario.lineupChoices),undefined);
 assert.equal(await card.locator('.yfm-reserves li').count(),2);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});

for(const focused of [true,false])test('published lineup changes refresh '+(focused?'focused':'global')+' reports without waiting for polling',async t=>{
 const [p,click]=await reloadPage(t,true);
 await p.clock.setFixedTime(new Date('2026-12-26T13:00:00Z'));
 await p.evaluate(()=>{
   const g=testdb.games[0],players=testdb.players.slice(0,12);
   testdb.games=[g];
   Object.assign(g,{game_date:'2026-12-26',start_time:'08:00',end_time:'10:00',status:'closed',
     teams:['א׳','ב׳','ג׳'].map((letter,i)=>({name:'קבוצה '+letter,
       players:players.slice(4*i,4*i+4).map(p=>({id:p.id,name:p.full_name})),...(i===1?{}:{opens_match:true})}))});
   scenario.tasks=[{...g,drawn:true,opened:true,closed:true,started:true,ended:true,expired:true,
     roster:12,unmarked:0,present:12,unassigned:0,pending:0,reported:1}];
   scenario.reviewRows=players.map((r,i)=>({
     player_id:r.id,full_name:r.full_name,game_id:g.id,game_date:g.game_date,start_time:g.start_time,
     team_no:i===11?1:Math.floor(i/4)+1,team_count:3,conflict:false,snapshot:'before',
     goals:i===0?1:null,assists:i===0?0:null,wins:i===0?1:null,saves:i===0?0:null,
     revision:i===0?1:null,approved:i===0?true:null
   }));
   const category={total:0,best:0,leaders:[]};
   scenario.digest={game_date:g.game_date,start_time:g.start_time,present:12,unmarked:0,unassigned:0,pending:0,approved:1,
     stats:{goals:{total:1,best:1,leaders:['שחקן 1']},assists:category,saves:category},wins:[1,null,null]};
   // Simulate only the state returned by the server after committing the lineup.
   scenario.afterLineup=game=>{
     for(const row of scenario.reviewRows){
       if(row.player_id!=='p11')row.team_no=game.teams.findIndex(t=>t.players.some(m=>m.id===row.player_id))+1;
       row.snapshot='after-'+game.teams[0].players[0].id;
     }
     Object.assign(scenario.reviewRows[0],{approved:false,revision:scenario.reviewRows[0].revision+1});
     scenario.tasks[0].pending=1;
     Object.assign(scenario.digest,{approved:0,pending:1,wins:[null,null,null]});
   };
 });
 await click(/ניהול$/);
 if(focused){await click(/^ניהול משחק$/);await click(/^דיווחים$/);}
 else {await click(/כל המשחקים והוספת משחק/);await click(/דיווחי משחק לאישור/);}
 const reviews=p.locator('.yl-reviews'),card=p.locator('#game-'+mainId),dialog=p.locator('.yfm-dialog');
 const player=(team,n)=>reviews.locator('.yl-review-team[data-team="'+team+'"]').getByText('שחקן '+n,{exact:true});
 const button=(root,name)=>root.getByRole('button',{name,exact:true});
 await player(1,1).waitFor();await player(2,5).waitFor();
 await reviews.locator('.yl-audit').waitFor();
 if(focused){
   await click(/^קבוצות$/);
   await card.locator('.yt-progress').getByText('100%',{exact:true}).waitFor();
   await click(/סיכום המשחק לוואטסאפ/);await p.locator('.ymd textarea').waitFor();
 }else{
   await p.locator('.league-past > summary').click();
   await card.locator('summary').first().click();
 }
 const reads=await p.evaluate(()=>scenario.reviewReads);
 await button(card,'עריכת חלוקה').click();
 await dialog.getByText('שחקן 1',{exact:true}).click();
 await dialog.getByText('שחקן 5',{exact:true}).click();
 assert.equal(await p.evaluate(()=>scenario.reviewReads),reads);
 assert.equal(await player(1,1).count(),1);
 await button(dialog,'שמירת השינויים').click();await dialog.waitFor({state:'hidden'});
 if(focused){
   await card.locator('.yfm-report-count').filter({hasText:/ממתינים לאישור 1/}).waitFor();
   await card.locator('.yt-progress').getByText('80%',{exact:true}).waitFor();
   await p.locator('.ymd').getByText(/עדיין אין דיווחים מאושרים/).waitFor();
   await click(/^דיווחים$/);
 }
 await player(2,1).waitFor();await player(1,5).waitFor();await player(1,12).waitFor();
 await reviews.getByText('ממתין לאישור',{exact:true}).waitFor();
 assert.equal(await player(1,1).count(),0);
 if(focused)await click(/^קבוצות$/);
 await button(card,'שחזור החלוקה האחרונה').click();
 await button(dialog,'אישור השחזור').click();await dialog.waitFor({state:'hidden'});
 if(focused)await click(/^דיווחים$/);
 await player(1,1).waitFor();await player(2,5).waitFor();await player(1,12).waitFor();
 assert.deepEqual(await p.evaluate(()=>scenario.lineupChanges),['edit','restore']);
});

test('manager task completion persists across reload, reopens on demand and leaves match data alone',async t=>{
 const [p,click]=await reloadPage(t,true);
 await p.setViewportSize({width:320,height:750});
 await p.clock.setFixedTime(new Date('2026-12-27T13:00:00Z'));
 await p.addInitScript(()=>{
   window.benchFixture=(state,db)=>{
     const game=db.games[0];
     Object.assign(game,{game_date:'2026-12-26',start_time:'08:00',end_time:'10:00',status:'closed'});
     state.tasks=[{...game,drawn:true,opened:true,closed:true,started:true,ended:true,expired:true,
       roster:12,unmarked:8,present:4,unassigned:0,pending:2,reported:2}];
     state.taskRows=JSON.parse(sessionStorage.getItem('mock-task-rows'))||[
       {kind:'unmarked',game_id:game.id,version:'a'.repeat(32),done:false},
       {kind:'pending',game_id:game.id,version:'b'.repeat(32),done:false}
     ];
   };
 });
 await p.reload();
 await click(/ניהול$/);await click(/מרכז המשימות/);
 const tasks=p.locator('.yt-center'),finished=tasks.locator('.yt-completed');
 const finish=tasks.locator('.yt-item[data-kind=pending] .yt-finish').filter({hasText:'סיום משימה'});
 await finish.waitFor();
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await finish.click();
 await finished.locator('summary').filter({hasText:/משימות שהסתיימו/}).waitFor();
 await tasks.getByText('משימה אחת',{exact:true}).waitFor();
 assert.deepEqual(await p.evaluate(()=>scenario.taskWrites),[
   {p_game:mainId,p_kind:'pending',p_version:'b'.repeat(32),p_done:true}
 ]);
 assert.deepEqual(await p.evaluate(()=>[scenario.tasks[0].pending,scenario.tasks[0].unmarked,!!scenario.bulk,
   scenario.updates.length,scenario.writes.length,!!scenario.checked]),[2,8,false,0,0,false]);
 await tasks.locator('.yt-set').getByText('60%',{exact:true}).first().waitFor();
 await p.reload();
 await tasks.getByText('משימה אחת',{exact:true}).waitFor();
 await finished.locator('summary').click();
 const undo=finished.locator('.yt-item[data-kind=pending] .yt-finish').filter({hasText:'פתיחה מחדש'});
 await undo.waitFor();
 assert.equal(await p.evaluate(()=>scenario.taskWrites?.length||0),0);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await undo.click();
 await finish.waitFor();
 await tasks.getByText('2 משימות',{exact:true}).waitFor();
 assert.deepEqual(await p.evaluate(()=>scenario.taskWrites),[
   {p_game:mainId,p_kind:'pending',p_version:'b'.repeat(32),p_done:false}
 ]);
 await tasks.locator('.yt-item[data-kind=unmarked] .yt-action').click();
 await p.locator('#game-'+mainId+' .yfm-panes [aria-pressed=true]').filter({hasText:'נוכחות'}).waitFor();
});

test('manager task completion rejects stale versions and failed writes and resurfaces replacement requests',async t=>{
 const [p,click]=await reloadPage(t,true);
 await p.evaluate(()=>{
   scenario.requests=[{kind:'player',total:1,target:'p1'}];
   scenario.taskRows=[{kind:'player',game_id:null,version:'a'.repeat(32),done:false}];
 });
 await click(/ניהול$/);await click(/מרכז המשימות/);
 const tasks=p.locator('.yt-center');
 const finish=tasks.locator('.yt-item[data-kind=player] .yt-finish').filter({hasText:'סיום משימה'});
 await finish.waitFor();
 await p.evaluate(()=>{scenario.taskWriteFails=true});
 await finish.click();
 await tasks.getByRole('alert').filter({hasText:/לא התקבל אישור/}).waitFor();
 assert.equal(await p.evaluate(()=>scenario.taskRows[0].done),false);
 await p.evaluate(()=>{
   scenario.taskWriteFails=false;
   scenario.requests[0].target='p2';
   scenario.taskRows[0].version='b'.repeat(32);
 });
 await finish.click();
 await tasks.getByRole('alert').filter({hasText:/פרטי המשימה השתנו/}).waitFor();
 assert.equal(await p.evaluate(()=>scenario.taskWrites[1].p_version),'a'.repeat(32));
 assert.equal(await p.evaluate(()=>scenario.taskRows[0].done),false);
 await click(/רענון משימות/);
 await finish.click();
 await tasks.locator('.yt-completed summary').waitFor();
 await tasks.getByText('אין משימות פתוחות',{exact:true}).waitFor();
 assert.deepEqual(await p.evaluate(()=>scenario.taskWrites[2]),
   {p_game:null,p_kind:'player',p_version:'b'.repeat(32),p_done:true});
 await p.evaluate(()=>{
   scenario.requests[0].target='p3';
   Object.assign(scenario.taskRows[0],{version:'c'.repeat(32),done:false});
 });
 await click(/רענון משימות/);
 await finish.waitFor();
 await tasks.getByText('משימה אחת',{exact:true}).waitFor();
 assert.equal(await p.evaluate(()=>scenario.taskWrites.length),3);
 assert.equal(await p.evaluate(()=>scenario.updates.length+scenario.writes.length),0);
});

test('manager tasks route to the correct match, bulk attendance updates progress and the WhatsApp summary is opt-in',async t=>{
 const [p,click]=await reloadPage(t,true);
 await p.setViewportSize({width:340,height:780});
 await p.clock.setFixedTime(new Date('2026-12-27T13:00:00Z'));
 await p.evaluate(()=>{
   const g=testdb.games[0];
   Object.assign(g,{game_date:'2026-12-26',start_time:'08:00',end_time:'10:00',max_players:10,status:'closed'});
   scenario.tasks=[{...g,drawn:true,opened:true,closed:true,started:true,ended:true,expired:true,
     confirmations:0,roster:10,unmarked:8,present:1,unassigned:0,pending:1,reported:1}];
   scenario.marks={[g.id]:{p0:'absent',p1:'present'}};
   const category={total:3,best:2,leaders:['שחקן 2']};
   scenario.digest={game_date:g.game_date,start_time:'08:00',present:9,unmarked:0,unassigned:0,pending:0,approved:1,
     stats:{goals:category,assists:category,saves:category},wins:[2,1,3]};
 });
 await click(/ניהול$/);await click(/מרכז המשימות/);
 const tasks=p.locator('.yt-center');
 await tasks.getByText(/גיבוי נתוני הליגה/).waitFor();
 assert.equal(await tasks.locator('.yt-action').count(),2);
 await tasks.getByRole('button',{name:/דיווחים לאישור/}).click();
 await p.locator('#game-'+mainId+' .yfm-panes [aria-pressed=true]').filter({hasText:'דיווחים'}).waitFor();
 await click(/ניהול$/);await click(/מרכז המשימות/);
 await tasks.getByRole('button',{name:/נוכחות שטרם סומנה/}).click();
 const current=p.locator('#game-'+mainId);
 await current.locator('.yt-progress').getByText('60%').waitFor();
 await click(/^סמן שכולם הגיעו$/);
 await current.locator('.yt-progress').getByText('80%').waitFor();
 assert.deepEqual(await p.evaluate(()=>scenario.bulk),{p_game:mainId,p_expected:['p2','p3','p4','p5','p6','p7','p8','p9']});
 assert.equal(await p.evaluate(id=>scenario.marks[id].p0,mainId),'absent');
 assert.equal(await p.evaluate(id=>scenario.marks[id].p10,mainId),undefined);
 await p.evaluate(()=>{scenario.tasks[0].pending=0});
 await current.locator('.yt-progress summary').click();
 await click(/רענון התקדמות/);
 await current.locator('.yt-progress').getByText('100%').waitFor();
 await click(/סיכום המשחק לוואטסאפ/);
 const text=await p.locator('.ymd textarea').inputValue();
 assert.match(text,/ניצחונות לפי קבוצה/);
 assert.match(text,/מובילים לפי תחום/);
 assert.doesNotMatch(text,/0501234567|דירוג|אמינות/);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});

test('manager can recover an older archived lineup after preview without changing signups',async t=>{
 const [p,click]=await reloadPage(t,true);
 const previous=await p.evaluate(()=>{
   const g=testdb.games[0],players=testdb.players.slice(0,12);
   const draw=()=>['א׳','ב׳','ג׳'].map((letter,i)=>({name:'קבוצה '+letter,
     players:players.slice(4*i,4*i+4).map(p=>({id:p.id,name:p.full_name})),...(i===1?{}:{opens_match:true})}));
   g.teams=draw();
   const original=draw();
   [original[0].players[0],original[2].players[0]]=[original[2].players[0],original[0].players[0]];
   scenario.versions=[{head_id:4,version_id:1,can_restore:true,saved_at:null,teams:original}];
   return original;
 });
 await click(/ניהול$/);await click(/^ניהול משחק$/);
 await p.locator('.yfm-history > summary').click();
 await click(/תצוגה לפני שחזור/);
 const dialog=p.getByRole('dialog');
 await dialog.getByText('שחזור גרסה 1').waitFor();
 assert.equal(await p.evaluate(()=>scenario.restore),undefined);
 await click(/אישור השחזור/);await dialog.waitFor({state:'hidden'});
 const restored=await p.evaluate(()=>scenario.restore);
 assert.equal(restored.p_game,mainId);
 assert.deepEqual(restored.p_teams,{version_id:1,head_id:4,teams:previous});
 assert.deepEqual(await p.evaluate(()=>testdb.games[0].teams),previous);
 assert.equal(await p.evaluate(()=>testdb.game_signups.length),12);
});

test('a private choice from the player profile reaches the draw only as an anonymous tiebreaker',async t=>{
 const [p,click]=await reloadPage(t);
 await p.evaluate(()=>{
   const db=testdb;
   for(const player of db.players)Object.assign(player,{age_years:28,rating:3});
   scenario.member=db.players[0];
 });
 await click(/הפרופיל שלי/);
 await p.locator('#player-phone-input').fill('0501234567');await click(/המשך/);
 await click(/שחקנים מועדפים/);
 const prefs=p.locator('.yfp-teammates');
 await prefs.getByRole('button',{name:'נרשמו למשחק הקרוב'}).click();
 await prefs.getByText('המשחק הקרוב שלך').waitFor();
 assert.equal(await prefs.locator('.yfp-pick-list button').count(),11);
 await prefs.getByRole('button',{name:'שחקן 2',exact:true}).click();
 await click(/שמירת העדפות/);
 await prefs.getByText('ההעדפות נשמרו').waitFor();
 assert.deepEqual(await p.evaluate(()=>scenario.preferred),['p1']);
 await p.evaluate(()=>{scenario.admin=true;scenario.userEvent('SIGNED_IN',{user:{id:'admin'}})});
 await click(/ניהול$/);await click(/כל המשחקים והוספת משחק/);
 const card=p.locator('#game-'+mainId);
 await card.locator('summary').first().click();
 await card.getByRole('button',{name:/חלוקה ל/}).click();
 await p.locator('.yfm-dialog .yfpitch').waitFor();
 assert.ok(await p.evaluate(()=>scenario.lineupChoices.length>1));
 await click(/שמור ונעל/);
 await p.locator('.yfm-dialog').waitFor({state:'hidden'});
 const teams=await p.evaluate(()=>testdb.games[0].teams);
 const together=teams.find(t=>t.players.some(m=>m.id==='p0'));
 assert.ok(together.players.some(m=>m.id==='p1'));
 assert.doesNotMatch(JSON.stringify(teams),/prefer|teammate|choice|rating|phone/);
});

test('manager can preview and download an actual PNG for either a draft or saved squads',async t=>{
 const [p,click]=await reloadPage(t,true);
 await p.setViewportSize({width:375,height:790});
 await click(/ניהול$/);await click(/כל המשחקים והוספת משחק/);
 const card=p.locator('#game-'+mainId);
 await card.locator('summary').first().click();
 await card.getByRole('button',{name:/חלוקה ל/}).click();
 const draw=p.locator('.yfm-dialog');
 const image=p.locator('.yls-dialog');
 for(const draft of [true,false]){
   await (draft?draw:card).getByRole('button',{name:'שיתוף תמונת הקבוצות'}).click();
   await image.locator('img').waitFor({timeout:12000});
   await image.locator('img').evaluate(img=>img.decode());
   assert.ok(await image.locator('img').evaluate(img=>img.naturalWidth>=1080&&img.naturalHeight>img.naturalWidth));
   const download=p.waitForEvent('download');
   await image.getByRole('link',{name:'הורדת התמונה'}).click();
   const file=await download;
   assert.equal(file.suggestedFilename(),'yarka-league-'+(draft?'draft-':'')+'2099-01-23.png');
   const bytes=fs.readFileSync(await file.path());
   assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
   await file.delete();
   await p.keyboard.press('Escape');
   await image.waitFor({state:'hidden'});
   if(draft){
     assert.equal(await p.evaluate(()=>scenario.updates.length),0);
     await draw.getByRole('button',{name:/שמור ונעל/}).click();
     await draw.waitFor({state:'hidden'});
   }
 }
 assert.equal(await p.evaluate(()=>scenario.updates.length),1);
 assert.doesNotMatch(await p.evaluate(()=>JSON.stringify(testdb.games[0].teams)),/blob:|rating|age|phone|avatar/);
});
