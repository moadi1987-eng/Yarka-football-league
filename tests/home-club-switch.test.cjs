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
  await page.goto('https://league.test/');
  for(const library of ['react','react-dom'])await page.addScriptTag({
    path:path.join(path.dirname(require.resolve(library)),'umd',library+'.production.min.js')
  });
  for(const file of ['clubs-admin.css','home-club-switch.css'])await page.addStyleTag({path:path.resolve(file)});
  await page.addScriptTag({path:path.resolve('home-club-switch.js')});
  await page.evaluate(()=>{
    const clubs=[
      {id:1,name:'ירכא ליג',logo:'⚽',color:'#bbf76a',frozen:false},
      {id:2,name:'אריות ירכא',logo:'🦁',color:'#ffac6a',frozen:false},
      {id:3,name:'אריות הכדורגל של ירכא והסביבה '.repeat(2),logo:'🦅',color:'#75cdff',frozen:true}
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
  });
  const picker=page.getByRole('combobox',{name:'מעבר בין קבוצות',exact:true});
  const reload=page.getByRole('button',{name:'רענון רשימת הקבוצות'});
  const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.equal(await picker.count(),0);
  assert.deepEqual(await page.evaluate(()=>calls),[]);
  await page.evaluate(()=>mount(true));
  await picker.locator('[value="2"]').waitFor({state:'attached'});
  assert.deepEqual(await page.evaluate(()=>calls),['owner_home_clubs']);
  assert.match(await page.locator('.yfc-active').innerText(),/מנהל האתר/);
  assert.match(await picker.innerText(),/אריות ירכא/);
  assert.match(await picker.innerText(),/מוקפאת/);
  await fits();
  await picker.selectOption('2');
  await picker.selectOption('3');
  assert.deepEqual(await page.evaluate(()=>changes),[2,3]);
  await page.evaluate(()=>mount(true,3));
  await picker.locator('[value="1"]').waitFor({state:'attached'});
  assert.match(await page.locator('.yfc-active').innerText(),/קבוצה 3/);
  assert.match(await page.locator('.yfc-active').innerText(),/מוקפאת/);
  await fits();
  await page.setViewportSize({width:1120,height:780});
  await fits();
  await page.evaluate(()=>window.response={data:[]});
  await reload.click();
  await page.getByText('אין כרגע קבוצות נוספות').waitFor();
  assert.ok(await picker.isDisabled());
  await page.evaluate(()=>window.response={error:{code:'42501'}});
  await reload.click();
  await page.getByRole('alert').waitFor();
  assert.ok(await picker.isDisabled());
  assert.equal(await picker.locator('[value="2"]').count(),0);
  await page.evaluate(()=>window.response={data:[{id:4,name:'קבוצה חדשה',logo:'⭐',frozen:false}]});
  await reload.click();
  await picker.locator('[value="4"]').waitFor({state:'attached'});
  await picker.selectOption('4');
  assert.deepEqual(await page.evaluate(()=>changes),[2,3,4]);
  await page.evaluate(()=>mount(false));
  assert.equal(await picker.count(),0);
  assert.equal(await page.locator('.yfc-active').innerText(),'');
  assert.deepEqual(errors,[]);
});
