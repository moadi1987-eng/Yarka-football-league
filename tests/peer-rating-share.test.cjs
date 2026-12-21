const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');

let browser, page;
const errors = [];
const button = name => page.getByRole('button', { name });
const toggle = () => button(/טבלת דירוגים לשיתוף/).click();
const links = () => page.locator('main a');
const rows = () => page.locator('tbody tr');

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width:320, height:690 } });
  page.setDefaultTimeout(3000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.abort());
  const style = fs.readFileSync('index.html','utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.setContent('<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8">' + style +
    '<main style="max-width:680px;padding:16px;margin:auto"></main></html>');
  for (const lib of ['react','react-dom']) {
    await page.addScriptTag({ path:path.join(path.dirname(require.resolve(lib)), 'umd', lib+'.production.min.js') });
  }
  await page.addStyleTag({ path:path.resolve('peer-rating-share.css') });
  await page.addScriptTag({ path:path.resolve('peer-rating-share.js') });
  await page.evaluate(() => {
    const root = ReactDOM.createRoot(document.querySelector('main'));
    window.start = () => {
      window.calls = [];
      window.copied = '';
      window.response = { data:[
        { full_name:'שחקן א', peer_average:'4.25', peer_count:2, rating:3.91, phone:'0500000000', id:'hidden' },
        { full_name:'שחקן ב', peer_average:null, peer_count:0, rating:4.77, admin_score:5 },
        { full_name:'שי\n*בדיקה*', peer_average:3, peer_count:3 }
      ] };
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copied=text;}}});
      const db = {rpc:async(...args)=>{calls.push(args); return typeof response==='function' ? response() : response;}};
      ReactDOM.flushSync(()=>root.render(null));
      ReactDOM.flushSync(()=>root.render(React.createElement(LeaguePeerRatingShare,{db})));
    };
  });
});
beforeEach(async () => { await page.evaluate(()=>start()); });
after(async () => { await browser?.close(); assert.deepEqual(errors,[]); });

test('only a deliberate open fetches the peer table, and copy matches the WhatsApp draft', async () => {
  assert.deepEqual(await page.evaluate(()=>calls),[]);
  assert.equal(await links().count(),0);
  await toggle(); await rows().first().waitFor();
  assert.deepEqual(await page.evaluate(()=>calls),[['admin_peer_rating_table']]);
  assert.equal(await rows().count(),3);
  assert.match(await rows().first().innerText(), /4\.25/);
  assert.match(await rows().nth(1).innerText(), /טרם דורג/);
  const url = new URL(await links().getAttribute('href'));
  assert.equal(url.origin,'https://api.whatsapp.com');
  assert.deepEqual([...url.searchParams.keys()],['text']);
  assert.match(await links().getAttribute('rel'),/noreferrer/);
  const draft = url.searchParams.get('text');
  assert.match(draft,/שחקן א.*4\.25/);
  assert.match(draft,/שחקן ב.*טרם דורג/);
  assert.match(draft,/שי בדיקה.*3\.00/);
  assert.doesNotMatch(draft+' '+await page.locator('main').innerText(),/hidden|0500000000|3\.91|4\.77/);
  await button(/העתק/).click();assert.equal(await page.evaluate(()=>copied),draft);
  await toggle();assert.equal(await rows().count(),0);
  assert.equal(await links().count(),0);
  await page.evaluate(()=>{response={data:[]};});
  await toggle(); await page.getByText(/אין.*שחקנים מאושרים/).waitFor();
  assert.equal(await page.evaluate(()=>calls.length),2);
  assert.equal(await links().count(),0);
});

test('a failed or late request cannot share a previous table, denied clipboard shows selectable text', async () => {
  await page.evaluate(()=>{window.response=()=>new Promise(resolve=>{window.finish=resolve});});
  await toggle();await page.waitForFunction(()=>!!window.finish);await toggle();
  await page.evaluate(()=>{window.response={error:{message:'private'}}});
  await toggle();await page.getByRole('alert').waitFor();
  await page.evaluate(()=>finish({data:[{full_name:'stale',peer_count:5,peer_average:5}]}));
  assert.doesNotMatch(await page.locator('main').innerText(),/private|stale/);
  assert.equal(await links().count(),0);
  await page.evaluate(()=>{
    window.response={data:[{full_name:'נועם',peer_count:1,peer_average:4}]};
    navigator.clipboard.writeText=async()=>{throw Error('denied')};
  });
  await button(/ניסיון נוסף/).click();await rows().first().waitFor();
  await button(/העתק/).click();const fallback=page.locator('textarea');await fallback.waitFor();
  assert.match(await fallback.inputValue(),/נועם.*4\.00/);
  await page.evaluate(()=>{window.response={data:[{full_name:'stale',rating:4.9}]};});
  await button(/רענון/).click();await page.getByRole('alert').waitFor();
  assert.equal(await links().count(),0);assert.equal(await fallback.count(),0);
});

test('a typical 42-player league fits in one complete WhatsApp draft', async () => {
  await page.evaluate(()=>{response={data:Array.from({length:42},(_,i)=>({
    full_name:'שחקן לדוגמה '+(i+1),peer_average:i<40?3.5:null,peer_count:i<40?3:0
  }))};});
  await toggle();await rows().first().waitFor();
  assert.equal(await links().count(),1);
  const text=new URL(await links().getAttribute('href')).searchParams.get('text');
  assert.equal(text.match(/שחקן לדוגמה/g).length,42);
  assert.equal(text.match(/טרם דורג/g).length,2);
});

test('42 players including long RTL names fit a phone and drafts keep every row exactly once', async () => {
  await page.evaluate(()=>{response={data:Array.from({length:42},(_,i)=>({
    full_name:'שחקן'+String(i+1).padStart(2,'0')+'א'.repeat(50),peer_average:4.5,peer_count:3
  }))};});
  await toggle();await rows().first().waitFor();
  assert.equal(await rows().count(),42);
  for (const width of [320,375,950]) {
    await page.setViewportSize({width,height:720});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
      [...document.querySelectorAll('main button,main a')].every(e=>e.scrollWidth<=e.clientWidth+1)));
  }
  const hrefs=await links().evaluateAll(nodes=>nodes.map(n=>n.href));
  assert.ok(hrefs.length>1);
  assert.ok(hrefs.every(href=>href.length<=7800));
  const text=hrefs.map(href=>new URL(href).searchParams.get('text')).join('\n');
  await button(/העתק/).click();const full=await page.evaluate(()=>copied);
  for (const body of [full,text]) {
    assert.deepEqual(body.match(/שחקן\d+/g),Array.from({length:42},(_,i)=>'שחקן'+String(i+1).padStart(2,'0')));
  }
});
