const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {chromium}=require('playwright');

test('home club picker is owner-only, scoped, resilient to load errors and fits a narrow phone',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:690}});
  page.setDefaultTimeout(4500);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const style=fs.readFileSync('index.html','utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.route('**/*',route=>route.request().resourceType()==='document'?
    route.fulfill({contentType:'text/html',body:'<!doctype html><html dir="rtl" lang="he">'+style+
      '<section class="yfc-active"></section></html>'}):route.abort());
  await page.goto('https://league.test/?club=1&manage=1&game=private&ticket=secret#admin');
  for(const library of ['react','react-dom'])await page.addScriptTag({
    path:path.join(path.dirname(require.resolve(library)),'umd',library+'.production.min.js')
  });
  for(const file of ['clubs-admin.css','home-club-switch.css'])await page.addStyleTag({path:path.resolve(file)});
  await page.addScriptTag({path:path.resolve('home-club-switch.js')});
  const longName='אריות הכדורגל של ירכא והסביבה '.repeat(2).trim();
  await page.evaluate(longName=>{
    const clubs=[
      {id:1,name:'ירכא ליג',logo:'⚽',color:'#bbf76a',frozen:false},
      {id:2,name:'אריות ירכא',logo:'🦁',color:'#ffac6a',frozen:false},
      {id:3,name:longName,logo:'🦅',color:'#75cdff',frozen:true}
    ];
    window.calls=[];window.changes=[];window.response={data:clubs};
    const db={async rpc(name){window.calls.push(name);return window.response;}};
    const root=ReactDOM.createRoot(document.querySelector('.yfc-active'));
    window.mount=(owner,id=1)=>{
      const club={...clubs[id-1],owner,manager:true};
      ReactDOM.flushSync(()=>root.render(React.createElement(LeagueHomeClubSwitch,{db,club,
        onSwitch:next=>changes.push(next)})));
    };
    window.mount(false);
  },longName);
  const picker=page.getByRole('combobox',{name:'מעבר בין קבוצות',exact:true});
  const invite=page.getByRole('link',{name:/שיתוף .*בוואטסאפ/});
  async function current(id,name){
    assert.equal(await picker.inputValue(),String(id));
    assert.equal(await picker.evaluate(el=>el.selectedOptions[0].label),name);
  }
  async function checkInvite(id,name){
    const url=new URL(await invite.getAttribute('href'));
    assert.equal(url.origin,'https://api.whatsapp.com');
    assert.equal(url.pathname.replace(/\/$/,''),'/send');
    assert.deepEqual([...url.searchParams.keys()],['text']);
    const text=url.searchParams.get('text');
    assert.ok(text.includes(name));
    assert.deepEqual(text.match(/https?:\/\/\S+/g),['https://league.test/?club='+id]);
    assert.doesNotMatch(text,/manage|private|secret|#admin/);
    assert.equal(await invite.getAttribute('target'),'_blank');
    assert.match(await invite.getAttribute('rel'),/noreferrer/);
    const box=await invite.boundingBox(),field=await picker.boundingBox();
    assert.ok(box.width>=44&&box.height>=44&&Math.abs(box.y-field.y)<1);
    assert.ok((await page.locator('.yfc-active').boundingBox()).height<=54);
    assert.equal(await page.locator('.yfc-active button').count(),0);
  }
  const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.equal(await picker.count(),0);
  assert.equal(await invite.count(),0);
  assert.deepEqual(await page.evaluate(()=>calls),[]);
  await page.evaluate(()=>mount(true));
  await picker.locator('[value="2"]').waitFor({state:'attached'});
  assert.deepEqual(await page.evaluate(()=>calls),['owner_home_clubs']);
  assert.match(await page.locator('.yfc-active').textContent(),/מנהל האתר/);
  assert.match(await picker.innerText(),/אריות ירכא/);
  assert.match(await picker.innerText(),/מוקפאת/);
  await current(1,'ירכא ליג');
  await checkInvite(1,'ירכא ליג');
  await fits();
  await picker.selectOption('2');
  await page.evaluate(()=>mount(true,2));
  await picker.locator('[value="3"]').waitFor({state:'attached'});
  await current(2,'אריות ירכא');
  await checkInvite(2,'אריות ירכא');
  await fits();
  await picker.selectOption('3');
  assert.deepEqual(await page.evaluate(()=>changes),[2,3]);
  await page.evaluate(()=>mount(true,3));
  await picker.locator('[value="1"]').waitFor({state:'attached'});
  assert.match(await page.locator('.yfc-active').textContent(),/קבוצה 3/);
  await page.getByText('מוקפאת',{exact:true}).waitFor();
  assert.equal(await invite.count(),0);
  await current(3,longName);
  await fits();
  await page.setViewportSize({width:1120,height:780});
  await page.evaluate(()=>mount(true,2));
  await picker.locator('[value="3"]').waitFor({state:'attached'});
  await checkInvite(2,'אריות ירכא');
  assert.match(await page.locator('.yfc-active small').innerText(),/מנהל האתר/);
  assert.ok((await picker.boundingBox()).width<=240);
  await fits();
  await page.evaluate(()=>window.response={data:[]});
  await page.evaluate(()=>mount(true,3));
  await page.getByText('אין כרגע קבוצות נוספות').waitFor();
  assert.ok(await picker.isDisabled());
  await current(3,longName);
  await page.evaluate(()=>window.response={error:{code:'42501'}});
  await page.evaluate(()=>mount(true,3));
  await page.getByRole('alert').waitFor();
  assert.ok(await picker.isDisabled());
  await current(3,longName);
  assert.equal(await picker.locator('[value="2"]').count(),0);
  await page.evaluate(()=>window.response={data:[{id:4,name:'קבוצה חדשה',logo:'⭐',frozen:false}]});
  await page.evaluate(()=>mount(true,3));
  await picker.locator('[value="4"]').waitFor({state:'attached'});
  await picker.selectOption('4');
  assert.deepEqual(await page.evaluate(()=>changes),[2,3,4]);
  await page.evaluate(()=>mount(false));
  assert.equal(await picker.count(),0);
  assert.equal(await page.locator('.yfc-active').innerText(),'');
  assert.deepEqual(errors,[]);
});
