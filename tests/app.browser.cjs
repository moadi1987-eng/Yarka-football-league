const fs=require('node:fs'),path=require('node:path'),{test}=require('node:test'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
function simulatedData(){
const date=new Date();const today=[date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
const event={id:'11111111-1111-4111-8111-111111111111',game_date:'2099-01-23',end_time:'22:00',opens_at:null,series_id:'s',title:'משחק דוגמה',start_time:'20:00',max_players:18,status:'open',field:'מגרש לדוגמה'};
const players=Array.from({length:15},(_,i)=>({id:'p'+i,full_name:'שחקן '+(i+1),age_years:23+(i%3)*6,age_recorded_on:'2098-05-01',pos:['GK','DEF','MID','ATT','ATT','DEF','MID'][i%7],status:'approved',rating:2+(i%4),ratings_count:2,strong_foot:'right'}));
const db=window.testdb={games:[event,{...event,id:"second",game_date:"2099-01-24"}],league_series:[],league_declines:[],players,game_signups:players.slice(0,12).map(t=>({game_id:event.id,player_id:t.id})),members:[],registrations:[{id:'reg',team_name:'קבוצת ניסיון',captain_name:'קפטן',preferred_day:'שלישי',scheduled_day:'שלישי',scheduled_time:'20:00',scheduled_end_time:'22:00',status:'approved',match_date:today,created_at:new Date().toISOString()}],app_settings:[{key:'open_registration',value:true}]};
const state=window.scenario={admin:false,today,updates:[],broken:false,callbacks:{},member:players[12]};
if(sessionStorage.getItem('incomplete')){
 state.member={...state.member,needs_age:true,needs_foot:true};
 sessionStorage.removeItem('incomplete');
}
const getSession=()=>({data:{session:state.admin?{user:{id:'local-admin'}}:null}});
window.supabase={createClient(){return {
auth:{getSession:async()=>getSession(),onAuthStateChange(cb){state.userEvent=cb;return {data:{subscription:{unsubscribe(){}}}}}},
channel:()=>({on(ev,f,cb){state.callbacks[f.table]=cb;return this},subscribe(){return this}}),removeChannel(){},
from(table){let action='',args;return {select(){return this},eq(){return this},is(){return this},single(){return this},order(){return this},limit(){return this},gte(){return this},in(){return this},lte(){return this},range(){return this},update(x){action='update';args=x;return this},then(res){if(action==='update'){state.updates.push({table,num:args.teams?.map(t=>t.players.length)});Object.assign(db[table][0],args)}return Promise.resolve({data:JSON.parse(JSON.stringify(db[table])),error:null}).then(res)}}},
async rpc(name,args){
 if(name==='league_register'){
   state.sent=args;
   state.member={...players[12],needs_age:false,needs_foot:false};
   return {data:state.member};
 }
 if(name==='players_public')return state.broken?{error:{message:'simulated network failure'}}:{data:players.map(({age_years,age_recorded_on,strong_foot,...rest})=>rest)};if(name==='player_lookup')return {data:state.member};if(name==='game_join'){db.game_signups.push({game_id:event.id,player_id:state.member.id});return {data:{ok:true,bench:0}}}if(name==='game_leave'){db.game_signups=db.game_signups.filter(x=>x.player_id!==state.member.id);return {data:{ok:true}}}return {data:[]}}
}}}
}

const base='https://league.example/';
const mainId='11111111-1111-4111-8111-111111111111';
test('a game link, returning player, rating, cancellation and dashboard work together',async t=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH});
 t.after(()=>b.close());
 const p=await b.newPage({viewport:{width:375,height:812},timezoneId:'America/New_York'});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 p.setDefaultTimeout(2300);p.on('dialog',dialog=>dialog.accept());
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
 const click=async pat=>p.getByRole('button',{name:pat}).first().click();
 await p.goto(base);await click(/רישום למשחק|הרשמת שחקן/);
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
 await p.evaluate(()=>{scenario.admin=true;scenario.userEvent('SIGNED_IN',{user:{id:'test'}})});
 await click(/ניהול$/);await p.getByText('משחקים קבועים',{exact:true}).waitFor();
 await click(/ניהול משחק בודד/);
 await p.getByText(/שליחת סקר בוואטסאפ/).first().waitFor();
 const card=p.locator('[data-game-id]').first();
 await card.locator('summary').first().click();
 assert.ok(decodeURIComponent(await card.getByRole('link',{name:'שלח סקר בוואטסאפ'}).first().getAttribute('href')).includes('/?game='+mainId));
 await card.getByRole('button',{name:/חלוקה ל/}).click();
 await p.getByRole('dialog').waitFor();
 assert.match(await p.getByRole('dialog').innerText(),/גיל[^\n]*[1-9][0-9]/);
 await p.getByRole('button',{name:/שמור ונעל/}).click();
 await p.getByRole('dialog').waitFor({state:'hidden'});
 assert.deepEqual(await p.evaluate(()=>scenario.updates.at(-1).num),[4,4,4]);
 assert.deepEqual(errors,[]);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});
