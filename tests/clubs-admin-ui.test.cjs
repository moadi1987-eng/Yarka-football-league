const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

test('club administration is scoped, usable on narrow screens and never embeds account addresses in invite links',async t=>{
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
    let current;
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
        case 'admin_assign_club_manager':
          club.managers.push({email:args.p_email,invite_id:'invitation-test',user_id:null,expires_at:new Date(Date.now()+86400000).toISOString()});
          return {data:'pending'};
        case 'admin_remove_club_manager':club.managers=[]; return {};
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
  await page.getByLabel('מינוי מנהל לפי כתובת מייל').fill('longmailaddresslongmailaddress@example.org');
  await button('אישור מינוי').click();
  await page.getByText('מנהלי הקבוצה והזמנות (1)').waitFor();
  await page.getByText(/ממתין לאימות עד/).waitFor();
  const managerUrl=new URL(await page.getByRole('link',{name:'הזמנת מנהל בוואטסאפ'}).getAttribute('href'));
  assert.ok(managerUrl.searchParams.get('text').endsWith('https://league.test/?club=2&manage=1'));
  assert.doesNotMatch(managerUrl.searchParams.get('text'),/example.org/);
  await fits();
  await button('ביטול הזמנה').click();
  await page.getByText('מנהלי הקבוצה והזמנות (0)').waitFor();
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
  await page.evaluate(()=>window.mount('manager'));
  await page.getByText('הגדרות הקבוצה').click();
  await button('עריכת פרטי הקבוצה').waitFor();
  assert.equal(await managers.count(),0);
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
