const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

test('owner appoints an approved player on the original device, with a private fallback for older registrations',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:715},timezoneId:'Asia/Jerusalem'});
  page.setDefaultTimeout(10000);
  const style=fs.readFileSync('index.html','utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.route('**/*',route=>route.request().resourceType()==='document'?
    route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="he" dir="rtl">'+style+
      '<main style="padding:16px"></main></html>'}):route.abort());
  await page.goto('https://league.test/?club=1&game=test');
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',dialog=>dialog.accept());
  for(const library of ['react','react-dom'])await page.addScriptTag({
    path:path.join(path.dirname(require.resolve(library)),'umd',library+'.production.min.js')
  });
  await page.addStyleTag({path:path.resolve('clubs-admin.css')});
  await page.addScriptTag({path:path.resolve('clubs-admin.js')});
  await page.evaluate(()=>{
    const clubs=[
      {id:1,name:'ירכא',logo:'⚽',color:'#bbf76a',players:42,games:5,requests:3,managers:[]},
      {id:2,name:'אריות הכדורגל של ירכא והסביבה',logo:'🦁',color:'#75cdff',players:4,games:1,requests:1,managers:[]}
    ];
    clubs[0].candidates=[{player_id:'first',full_name:'שחקן מהקבוצה הראשונה',phone:'0500000001'}];
    clubs[1].candidates=[
      {player_id:'second',full_name:'שחקן לדוגמה',phone:'0520000002',device_ready:false},
      {player_id:'third',full_name:'שחקן נוסף',phone:'0530000003',device_ready:true}
    ];
    let current;
    window.clubs=clubs;
    window.calls=[]; window.switches=[];
    window.LeagueClub={current:()=>current};
    const db={async rpc(name,args){
      const club=clubs.find(c=>c.id===args?.p_club);
      window.calls.push([name,args]);
      switch(name){
        case 'admin_clubs':
          return {data:{owner:current.owner,clubs:structuredClone(current.owner?clubs:[clubs[1]])}};
        case 'admin_save_club':
          if(club)Object.assign(club,{name:args.p_name,color:args.p_color,logo:args.p_logo});
          else clubs.push({id:3,name:args.p_name,color:args.p_color,logo:args.p_logo,
            players:0,games:0,requests:0,managers:[]});
          return {data:club?.id||3};
        case 'admin_appoint_registered_player':{
          const player=club.candidates.find(p=>p.player_id===args.p_player&&p.device_ready);
          if(!player)return {error:{code:'40001'}};
          club.candidates=club.candidates.filter(p=>p!==player);
          club.managers=[{...player,user_id:null,invite_id:'auto-device',auto_device:true,
            expires_at:new Date(Date.now()+7*86400000).toISOString()}];
          return {data:true};
        }
        case 'admin_issue_club_device':{
          const candidates=club.candidates||[];
          const player=[...candidates,...club.managers].find(p=>p.player_id===args.p_player);
          if(!player)return {error:{code:'40001'}};
          const data={ticket:crypto.randomUUID(),player_id:player.player_id,phone:player.phone,
            expires_at:new Date(Date.now()+1800000).toISOString()};
          club.candidates=candidates.filter(p=>p!==player);
          club.managers=[{user_id:null,...player,invite_id:'device-invite',auto_device:false,expires_at:data.expires_at}];
          if(window.wrongPhone)data.phone='0500000999';
          return {data};
        }
        case 'admin_remove_club_manager': {
          const {player_id,full_name,phone,device_ready}=club.managers[0];
          club.candidates.push({player_id,full_name,phone,device_ready});club.managers=[];return {};
        }
        case 'admin_freeze_club':club.frozen=args.p_frozen;return {};
        case 'admin_club_history':return {data:[{id:1,action:'clubs.insert',created_at:'2026-12-25T12:00:00Z',actor:'test@example.org'}]};
        default:throw Error(name);
      }
    }};
    const root=ReactDOM.createRoot(document.querySelector('main'));
    window.mount=(role)=>{
      current={...clubs[role==='manager'?1:0],owner:role==='owner',manager:role==='manager'};
      root.render(React.createElement(window.LeagueClubsAdmin,{key:role,db,
        onSwitch:id=>window.switches.push(id),showToast:()=>{}}));
    };
    window.mount('owner');
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const heading=()=>page.locator('.ycl-root h2 button');
  const select=page.getByLabel('בחירת קבוצה לניהול');
  const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),
    'No horizontal overflow');
  await heading().click();
  await select.waitFor();
  assert.equal(await page.locator('.ycl-stats dd').first().textContent(),'46');
  await select.selectOption('2');
  await fits();
  await button('מעבר לניהול הקבוצה').click();
  assert.deepEqual(await page.evaluate(()=>window.switches),[2]);
  await button('עריכת פרטי הקבוצה').click();
  await page.getByLabel('שם הקבוצה').fill('אריות ירכא');
  await button('בחירת סמל 🏆').click();
  await button('בחירת צבע #ffd459').click();
  await fits();
  await button('שמירת שינויים').click();
  await page.getByText('אריות ירכא',{exact:true}).waitFor();
  const edited=await page.evaluate(()=>window.calls.find(([name])=>name==='admin_save_club')[1]);
  assert.equal(edited.p_club,2);assert.equal(edited.p_logo,'🏆');assert.equal(edited.p_color,'#ffd459');
  assert.equal(edited.p_before.logo,'🦁');
  await page.locator('summary').filter({hasText:'הזמנת שחקנים'}).click();
  assert.equal(await page.getByLabel('קישור להצטרפות שחקנים').inputValue(),'https://league.test/?club=2');
  const playerUrl=new URL(await page.getByRole('link',{name:'שיתוף בוואטסאפ'}).getAttribute('href'));
  assert.ok(playerUrl.searchParams.get('text').endsWith('https://league.test/?club=2'));
  const managers=page.locator('summary').filter({hasText:'מנהלי הקבוצה'});
  await managers.click();
  assert.equal(await page.locator('input[type=email]').count(),0);
  const picker=page.getByLabel('בחירת שחקן מאושר',{exact:true});
  const search=page.getByLabel('חיפוש לפי שם או טלפון',{exact:true});
  const issue=button('הפעלה במכשיר אחר');
  const appoint=button('מינוי למנהל');
  const send=page.getByRole('link',{name:'שליחה פרטית בוואטסאפ'});
  assert.equal(await send.count(),0);
  assert.ok(await appoint.isDisabled());
  assert.doesNotMatch(await picker.innerText(),/הראשונה/);
  await search.fill('נוסף');
  assert.doesNotMatch(await picker.innerText(),/לדוגמה/);
  await picker.selectOption('third');
  await button('רענון').click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="בחירת שחקן מאושר"]').value==='');
  assert.ok(await appoint.isDisabled());
  await picker.selectOption('third');
  await page.getByText(/לשחקן יש 7 ימים/).waitFor();
  await appoint.click();
  await page.getByText('ממתין לפתיחת האתר במכשיר ההרשמה').waitFor();
  await page.getByText(/ניתן להפעיל עד/).waitFor();
  assert.deepEqual(await page.evaluate(()=>calls.find(([name])=>name==='admin_appoint_registered_player')[1]),
    {p_club:2,p_player:'third'});
  assert.equal(await send.count(),0);
  assert.equal(await page.evaluate(()=>calls.filter(([name])=>name==='admin_issue_club_device').length),0);
  await fits();
  await button('ביטול מינוי').click();
  await page.getByText('מנהלי הקבוצה והזמנות (0)').waitFor();
  assert.deepEqual(await page.evaluate(()=>calls.find(([name])=>name==='admin_remove_club_manager')[1]),
    {p_club:2,p_user:null,p_invite:'auto-device'});
  await picker.selectOption('third');
  await search.fill('+972 52-000');
  assert.ok(await appoint.isDisabled());
  assert.doesNotMatch(await picker.innerText(),/נוסף/);
  await picker.selectOption('second');
  await issue.click();
  await page.getByText('מנהלי הקבוצה והזמנות (1)').waitFor();
  assert.deepEqual(await page.evaluate(()=>calls.find(([name])=>name==='admin_issue_club_device')[1]),
    {p_club:2,p_player:'second'});
  const managerUrl=new URL(await send.getAttribute('href'));
  assert.equal(managerUrl.origin,'https://api.whatsapp.com');
  assert.equal(managerUrl.searchParams.get('phone'),'972520000002');
  const activation=managerUrl.searchParams.get('text').split('\n').at(-1);
  assert.match(activation,/^https:\/\/league\.test\/\?club=2&manage=1#activate=[a-f\d-]{36}$/);
  assert.doesNotMatch(activation,/0520000002|שחקן|example.org/);
  assert.ok(!playerUrl.searchParams.get('text').includes('#activate'));
  await fits();
  await button('קישור חדש').click();
  await page.waitForFunction(old=>!document.body.innerHTML.includes(encodeURIComponent(old)),activation);
  await send.waitFor();
  await select.selectOption('1');
  assert.equal(await send.count(),0);
  await select.selectOption('2');
  await managers.click();
  assert.equal(await send.count(),0,'ticket not returned by a roster refresh');
  await button('ביטול הזמנה').click();
  await page.getByText('מנהלי הקבוצה והזמנות (0)').waitFor();
  assert.deepEqual(await page.evaluate(()=>calls.filter(([name])=>name==='admin_remove_club_manager').at(-1)[1]),
    {p_club:2,p_user:null,p_invite:'device-invite'});
  await page.evaluate(()=>{window.wrongPhone=true;});
  await picker.selectOption('second');
  await issue.click();
  await page.getByText('מנהלי הקבוצה והזמנות (1)').waitFor();
  assert.equal(await send.count(),0,'stale phone number cannot receive a link');
  await page.evaluate(()=>{window.wrongPhone=false;clubs[1].managers[0].user_id='active';});
  await button('רענון').click();
  await button('הסרת מנהל').click();
  await page.getByText('מנהלי הקבוצה והזמנות (0)').waitFor();
  assert.deepEqual(await page.evaluate(()=>calls.filter(([name])=>name==='admin_remove_club_manager').at(-1)[1]),
    {p_club:2,p_user:'active',p_invite:null});
  await page.getByText('יומן פעולות מנהלים').click();
  await page.getByText('יצירת קבוצה',{exact:true}).waitFor();
  await button('הקפאת הקבוצה').click();
  await button('הפעלה מחדש').waitFor();
  assert.equal(await page.getByText('הזמנת שחקנים לקבוצה').count(),0);
  await button('הפעלה מחדש').click();
  await button('＋ קבוצה חדשה').click();
  await page.getByLabel('שם הקבוצה').fill('חדשה');
  await button('יצירת קבוצה').click();
  await page.getByText('חדשה',{exact:true}).waitFor();
  assert.equal(await select.inputValue(),'3');
  await managers.click();
  await page.getByText(/אחרי אישור השחקן/).waitFor();
  assert.equal(await issue.count(),0);
  assert.equal(await appoint.count(),0);
  await page.evaluate(()=>window.mount('manager'));
  await page.getByText('הגדרות הקבוצה').click();
  await button('עריכת פרטי הקבוצה').waitFor();
  assert.equal(await managers.count(),0);
  assert.equal(await issue.count(),0);
  assert.equal(await appoint.count(),0);
  assert.equal(await send.count(),0);
  await page.locator('summary').filter({hasText:'הזמנת שחקנים'}).click();
  assert.equal(await page.getByLabel('קישור להצטרפות שחקנים').inputValue(),'https://league.test/?club=2');
  assert.equal(await button('＋ קבוצה חדשה').count(),0);
  assert.equal(await button('הקפאת הקבוצה').count(),0);
  await fits();
  await button('עריכת פרטי הקבוצה').click();
  await page.getByLabel('שם הקבוצה').fill('שם עדכני');
  await button('שמירת שינויים').click();
  assert.deepEqual(await page.evaluate(()=>window.switches),[2,2]);
  await page.evaluate(()=>window.mount('stranger'));
  await heading().waitFor({state:'detached'});
  assert.deepEqual(errors,[]);
});
