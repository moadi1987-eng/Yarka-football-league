const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

async function fixture(t){
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:320,height:740},timezoneId:'America/Los_Angeles'});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));
  p.setDefaultTimeout(3500);
  const base=fs.readFileSync('index.html','utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await p.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="he" dir="rtl">'+
    base+'<main style="padding:16px"></main></html>'}));
  await p.clock.install({time:new Date('2026-12-26T06:03:15Z')});
  await p.goto('https://league.example/');
  for(const name of ['react','react-dom']){
    await p.addScriptTag({path:path.join(path.dirname(require.resolve(name)),'umd',name+'.production.min.js')});
  }
  for(const file of ['schedule.js','round-board.js'])await p.addScriptTag({path:path.resolve(file)});
  await p.addStyleTag({path:path.resolve('round-board.css')});
  await p.evaluate(()=>{
    const root=ReactDOM.createRoot(document.querySelector('main'));
    window.changes=0;
    window.saves=[];
    window.source={revision:0,rounds:[],queue:[1,3,2,4],team_count:4,finalized:false,started:true,ended:false};
    const prior=[];
    const db={async rpc(name,args){
      if(name==='admin_rounds')return {data:structuredClone(source)};
      if(name!=='admin_update_rounds')throw Error();
      const {p_action:action,p_round:r}=args;
      saves.push(args);
      if(source.revision!==args.p_revision)return {error:{code:'40001'}};
      if(action==='add'){
        prior.push(source.queue);
        source.queue=[r.winner,...source.queue.slice(2),r.a===r.winner?r.b:r.a];
        source.rounds.push(r);
      }else if(action==='order')source.queue=r.queue;
      else if(action==='undo'){source.queue=prior.pop();source.rounds.pop();}
      else source.finalized=action==='finalize';
      source.revision++;
      return {data:structuredClone(source)};
    }};
    window.draw=(id='first',patch={})=>ReactDOM.flushSync(()=>root.render(id?
      React.createElement(LeagueRoundBoard,{db,game:{id,game_date:'2026-12-26',start_time:'08:00',end_time:'10:00',...patch},
        onChanged:()=>changes++}):null));
    draw();
  });
  const b=name=>p.getByRole('button',{name,exact:true});
  const compact=async()=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await p.locator('.yrb-clock').waitFor();
  return {p,b,compact};
}

test('round clock survives remount and never writes. Tied score waits for a shootout winner and keeps regular goals',async t=>{
  const {p,b,compact}=await fixture(t);
  const timer=p.getByRole('timer');
  await compact();
  await b('הפעלת שעון').click();
  await p.clock.fastForward(61000);
  await p.evaluate(()=>{draw(null);draw();});
  assert.match(await timer.innerText(),/^05:5[89]$/);
  await p.clock.fastForward(360000);
  await p.getByText(/הזמן הסתיים/).waitFor();
  assert.deepEqual(await p.evaluate(()=>saves),[]);
  await b('תיקו 1–1').click();
  await compact();
  assert.deepEqual(await p.evaluate(()=>saves),[]);
  await b('קבוצה ג׳ בפנדלים').click();
  await b('קבוצה ב׳ מנצחת 1–0').waitFor();
  assert.equal(await timer.innerText(),'07:00');
  await compact();
  assert.deepEqual(await p.evaluate(()=>saves),[{
    p_game:'first',p_action:'add',p_revision:0,p_round:{a:1,b:3,ga:1,gb:1,winner:3}
  }]);
  await b('קבוצה ב׳ מנצחת 1–0').click();
  assert.deepEqual(await p.evaluate(()=>source.queue),[2,4,1,3]);
  assert.deepEqual(await p.evaluate(()=>source.rounds[1]),{a:3,b:2,ga:0,gb:1,winner:2});
  assert.deepEqual(await p.locator('.yrb-standings tbody tr').evaluateAll(rows=>
    rows.map(row=>[...row.querySelectorAll('td')].map(td=>Number(td.textContent)))),[[1,0,1],[1,1,1],[2,1,1],[0,0,0]]);
  assert.equal(await p.evaluate(()=>changes),2);
  await p.locator('.yrb-log summary').click();
  assert.match(await p.locator('.yrb-log').innerText(),/בפנדלים/);
  assert.equal(await b('אישור כל התוצאות').count(),0);
  await compact();
});

test('order changes and undo preserve the winner. Finalization and reopening need explicit confirmation',async t=>{
  const {p,b,compact}=await fixture(t);
  await b('שינוי הסדר').click();
  await p.locator('.yrb-order select').first().selectOption('4');
  await compact();
  await b('שמירת הסדר').click();
  await b('קבוצה ד׳ מנצחת 2–1').click();
  assert.deepEqual(await p.evaluate(()=>source.queue),[4,2,1,3]);
  await b('שינוי הסדר').click();
  assert.equal(await p.locator('.yrb-order select').count(),3);
  assert.equal(await p.locator('.yrb-order option[value="4"]').count(),0);
  await b('ביטול').click();
  p.once('dialog',d=>d.accept());
  await b('ביטול תוצאה אחרונה').click();
  assert.deepEqual(await p.evaluate(()=>source.queue),[4,3,2,1]);
  await p.evaluate(()=>source.ended=true);
  await b('קבוצה ג׳ מנצחת 2–0').click();
  p.once('dialog',d=>d.dismiss());
  await b('אישור כל התוצאות').click();
  assert.equal(await p.evaluate(()=>source.finalized),false);
  p.once('dialog',d=>d.accept());
  await b('אישור כל התוצאות').click();
  await b('פתיחה לתיקון').waitFor();
  assert.equal(await b('ביטול תוצאה אחרונה').count(),0);
  assert.equal(await b('תיקו 0–0').count(),0);
  await compact();
  p.once('dialog',d=>d.accept());
  await b('פתיחה לתיקון').click();
  assert.equal(await p.evaluate(()=>source.finalized),false);
  assert.deepEqual(await p.evaluate(()=>saves.map(s=>s.p_action)),['order','add','undo','add','finalize','reopen']);
  assert.equal(await p.evaluate(()=>changes),6);
});

test('stale score never retries itself, pre-game and cancelled games cannot record results',async t=>{
  const {p,b}=await fixture(t);
  await p.evaluate(()=>source.revision++);
  await b('קבוצה א׳ מנצחת 2–1').click();
  assert.match(await p.getByRole('alert').innerText(),/השתנה/);
  assert.equal(await b('קבוצה א׳ מנצחת 2–1').count(),0);
  await p.evaluate(()=>{source.started=false;source.team_count=3;source.queue=[1,2,3];});
  await b('רענון הלוח').click();
  await p.getByText(/משריקת הפתיחה/).waitFor();
  assert.equal(await b('תיקו 0–0').count(),0);
  await p.evaluate(()=>draw('other',{cancelled:true}));
  assert.equal(await p.locator('.yrb').count(),0);
  assert.equal(await p.evaluate(()=>saves.length),1);
  assert.equal(await p.evaluate(()=>changes),0);
});
