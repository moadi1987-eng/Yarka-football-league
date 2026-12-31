const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

test('owner appoints approved players and verifies other devices inside the correct club',async t=>{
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
  const prompts=[];
  let confirm=true;
  page.on('dialog',dialog=>{
    prompts.push(dialog.message());
    return confirm?dialog.accept():dialog.dismiss();
  });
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
    window.deviceCount=2;
    const setInterval=window.setInterval.bind(window);
    window.setInterval=(fn,ms,...args)=>{
      if(ms===15000)window.pollRequests=fn;
      if(ms===30000)window.pollCount=fn;
      return setInterval(fn,ms,...args);
    };
    window.requestFor=(id,reference)=>({id,reference,created_at:new Date().toISOString(),
      expires_at:new Date(Date.now()+600000).toISOString()});
    window.LeagueClub={current:()=>current};
    const db={async rpc(name,args){
      const club=clubs.find(c=>c.id===args?.p_club);
      window.calls.push([name,args]);
      switch(name){
        case 'admin_pending_device_count':
          return {data:window.deviceCount};
        case 'admin_clubs':
          if(window.readError)return {error:{code:window.readError}};
          return {data:{owner:current.owner,clubs:structuredClone(current.owner?clubs:[clubs[1]])}};
        case 'admin_save_club':
          if(club)Object.assign(club,{name:args.p_name,color:args.p_color,logo:args.p_logo});
          else clubs.push({id:3,name:args.p_name,color:args.p_color,logo:args.p_logo,
            players:0,games:0,requests:0,managers:[]});
          return {data:club?.id||3};
        case 'admin_appoint_registered_player':{
          const player=club.candidates.find(p=>p.player_id===args.p_player);
          if(!player)return {error:{code:'40001'}};
          club.candidates=club.candidates.filter(p=>p!==player);
          club.managers.push({...player,user_id:null,session_active:false,device_requests:[],
            invite_id:'appointment-'+player.player_id,auto_device:player.device_ready,pair_required:!player.device_ready,
            expires_at:new Date(Date.now()+7*86400000).toISOString()});
          return {data:true};
        }
        case 'admin_decide_club_device':{
          const person=club.managers.find(p=>p.device_requests.some(r=>r.id===args.p_request));
          if(!person||window.decisionError)return {error:{code:'40001'}};
          if(args.p_approve)Object.assign(person,{invite_id:'approved-'+args.p_request,auto_device:false,
            pair_required:true,awaiting_device:true,device_requests:[]});
          else person.device_requests=person.device_requests.filter(r=>r.id!==args.p_request);
          return {data:true};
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
  const countReads=()=>page.evaluate(()=>calls.filter(([name])=>name==='admin_pending_device_count').length);
  const countBadge=heading().locator('.ycl-count');
  await countBadge.filter({hasText:'בקשות חיבור (2)'}).waitFor();
  await fits();
  assert.deepEqual(await page.evaluate(()=>calls.map(([name])=>name)),['admin_pending_device_count']);
  await page.evaluate(async()=>{
    window.deviceCount=4;
    Object.defineProperty(document,'hidden',{value:true,configurable:true});
    await window.pollCount();
    delete document.hidden;
    Object.defineProperty(navigator,'onLine',{value:false,configurable:true});
    await window.pollCount();
    delete navigator.onLine;
  });
  assert.equal(await countReads(),1,'a hidden or offline dashboard skips polling');
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await countBadge.filter({hasText:'בקשות חיבור (4)'}).waitFor();
  await page.evaluate(()=>{window.deviceCount=0;return window.pollCount();});
  await countBadge.waitFor({state:'detached'});
  assert.equal(await countReads(),3);
  assert.equal(await page.evaluate(()=>calls.some(([name])=>name==='admin_clubs')),false);
  await heading().click();
  await select.waitFor();
  await page.evaluate(()=>{window.deviceCount=1;return window.pollCount();});
  assert.equal(await countReads(),3,'opening the panel stops the count poll');
  await heading().click();
  await countBadge.filter({hasText:'בקשות חיבור (1)'}).waitFor();
  assert.equal(await countReads(),4);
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
  const appoint=button('מינוי למנהל');
  const send=page.getByRole('link',{name:'שליחה פרטית בוואטסאפ'});
  assert.equal(await send.count(),0);
  assert.ok(await appoint.isDisabled());
  assert.doesNotMatch(await picker.innerText(),/הראשונה/);
  await search.fill('נוסף');
  assert.doesNotMatch(await picker.innerText(),/לדוגמה/);
  await picker.selectOption('third');
  await button('רענון').click();
  assert.equal(await picker.inputValue(),'third');
  await page.getByText(/לשחקן יש 7 ימים/).waitFor();
  await appoint.click();
  await page.getByText('ממתין לפתיחת האתר במכשיר ההרשמה').waitFor();
  await page.getByText(/אין צורך לשלוח קישור/).first().waitFor();
  await page.getByText(/ניתן להפעיל עד/).waitFor();
  assert.deepEqual(await page.evaluate(()=>calls.find(([name])=>name==='admin_appoint_registered_player')[1]),
    {p_club:2,p_player:'third'});
  assert.equal(await send.count(),0);
  assert.equal(await page.evaluate(()=>calls.filter(([name])=>name==='admin_issue_club_device').length),0);
  await fits();
  await button('ביטול מינוי').click();
  await page.getByText('מנהלי הקבוצה (0)').waitFor();
  assert.deepEqual(await page.evaluate(()=>calls.find(([name])=>name==='admin_remove_club_manager')[1]),
    {p_club:2,p_user:null,p_invite:'appointment-third'});
  await picker.selectOption('third');
  await search.fill('+972 52-000');
  assert.ok(await appoint.isDisabled());
  assert.doesNotMatch(await picker.innerText(),/נוסף/);
  await picker.selectOption('second');
  await appoint.click();
  await page.getByText(/ממתין לבקשת חיבור/).waitFor();
  assert.deepEqual(await page.evaluate(()=>calls.filter(([name])=>name==='admin_appoint_registered_player').at(-1)[1]),
    {p_club:2,p_player:'second'});
  assert.equal(await page.evaluate(()=>calls.filter(([name])=>name==='admin_issue_club_device').length),0);
  assert.equal(await send.count(),0);
  assert.equal(await button('הפעלה במכשיר אחר').count(),0);
  assert.ok(!playerUrl.searchParams.get('text').includes('#activate'));
  const poll=()=>page.evaluate(()=>window.pollRequests());
  await search.fill('נוסף');
  await picker.selectOption('third');
  await search.focus();
  await page.evaluate(()=>{
    clubs[1].managers[0].device_requests=[requestFor('req-1','AB12CD'),requestFor('req-2','EF34GH')];
  });
  await poll();
  await page.locator('.ycl-person').filter({hasText:'שחקן לדוגמה'}).getByText('AB12CD').waitFor();
  assert.equal(await search.inputValue(),'נוסף');
  assert.equal(await picker.inputValue(),'third');
  assert.equal(await search.evaluate(el=>document.activeElement===el),true);
  await fits();
  await page.evaluate(()=>{
    clubs[1].candidates[0].phone='0530000999';
  });
  await poll();
  await page.waitForFunction(()=>document.querySelector('[aria-label="בחירת שחקן מאושר"]').value==='');
  assert.ok(await appoint.isDisabled(),'a changed phone invalidates the previous selection');
  await managers.click();
  assert.match(await managers.innerText(),/בקשות חיבור.*2/);
  await select.selectOption('1');
  const jump=button('אריות ירכא · בקשות חיבור (2)');
  await jump.waitFor();
  assert.equal(await page.getByText('AB12CD').count(),0,'no other club request details in this card');
  await jump.click();
  assert.equal(await select.inputValue(),'2');
  assert.deepEqual(await page.evaluate(()=>window.switches),[2]);
  await managers.click();
  await page.evaluate(()=>{window.readError='NETWORK';});
  await poll();
  await page.getByText('AB12CD').waitFor();
  await page.evaluate(()=>{window.readError=null;});
  const decisionCalls=()=>page.evaluate(()=>calls.filter(([name])=>name==='admin_decide_club_device').map(([,args])=>args));
  const approve=button('אישור חיבור');
  const reject=button('דחיית בקשה');
  confirm=false;
  await approve.first().click();
  assert.ok(['אריות ירכא','שחקן לדוגמה','AB12CD','השוו'].every(word=>prompts.at(-1).includes(word)));
  assert.deepEqual(await decisionCalls(),[]);
  confirm=true;
  await reject.last().click();
  await page.getByText('EF34GH').waitFor({state:'detached'});
  assert.ok(['אריות ירכא','שחקן לדוגמה','EF34GH'].every(word=>prompts.at(-1).includes(word)));
  assert.deepEqual(await decisionCalls(),[{p_club:2,p_request:'req-2',p_approve:false}]);
  await page.evaluate(()=>{window.decisionError=true;});
  await approve.click();
  await page.getByRole('alert').filter({hasText:'הנתונים השתנו'}).waitFor();
  await page.getByText('AB12CD').waitFor();
  await page.evaluate(()=>{window.decisionError=false;});
  await approve.click();
  await page.getByText('AB12CD').waitFor({state:'detached'});
  assert.deepEqual((await decisionCalls()).at(-1),{p_club:2,p_request:'req-1',p_approve:true});
  await page.getByText(/ממתין לחיבור המכשיר/).waitFor();
  await page.evaluate(()=>{Object.assign(clubs[1].managers[0],{user_id:'active',session_active:false,
    invite_id:null,pair_required:false,awaiting_device:false});});
  await poll();
  await page.getByText(/המינוי נשמר.*אין חיבור פעיל/).waitFor();
  assert.equal(await page.getByText('מנהל קבוצה פעיל').count(),0);
  await page.evaluate(()=>{Object.assign(clubs[1].managers[0],{session_active:true,
    device_requests:[requestFor('replacement','456ABC')]});});
  await poll();
  await page.getByText(/חיבור הניהול פעיל/).waitFor();
  await page.getByText(/המכשיר הקודם/).waitFor();
  await approve.click();
  await page.getByText('456ABC').waitFor({state:'detached'});
  await page.getByText(/חיבור הניהול פעיל/).waitFor();
  await page.getByText(/ממתין לחיבור המכשיר/).waitFor();
  assert.equal(await page.evaluate(()=>calls.filter(([name])=>name==='admin_issue_club_device').length),0);
  await button('הסרת מנהל').click();
  await page.getByText('מנהלי הקבוצה (0)').waitFor();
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
  assert.equal(await button('הפעלה במכשיר אחר').count(),0);
  assert.equal(await appoint.count(),0);
  await page.evaluate(()=>{window.readError='42501';});
  await poll();
  await page.getByRole('alert').filter({hasText:'אין לך הרשאה'}).waitFor();
  assert.equal(await managers.count(),0);
  await page.evaluate(()=>{window.readError=null;});
  const ownerCountReads=await countReads();
  await page.evaluate(()=>window.mount('manager'));
  await page.getByText('הגדרות הקבוצה').click();
  await button('עריכת פרטי הקבוצה').waitFor();
  assert.equal(await countReads(),ownerCountReads,'a club manager never requests site-wide device counts');
  const reads=()=>page.evaluate(()=>calls.filter(([name])=>name==='admin_clubs').length);
  const initialReads=await reads();
  await poll();
  assert.equal(await reads(),initialReads,'previous owner poll is inactive after a role change');
  assert.equal(await managers.count(),0);
  assert.equal(await button('הפעלה במכשיר אחר').count(),0);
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
  assert.deepEqual(await page.evaluate(()=>window.switches),[2]);
  await page.locator('.ycl-card .ycl-brand b').filter({hasText:'שם עדכני'}).waitFor();
  await page.evaluate(()=>window.mount('stranger'));
  await heading().waitFor({state:'detached'});
  assert.deepEqual(errors,[]);
});
