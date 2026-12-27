const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {chromium} = require('playwright');

test('finished game drafts refresh before sharing and never forward private fields',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:680},timezoneId:'America/Los_Angeles'});
  page.setDefaultTimeout(3500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>r.abort());
  const style=fs.readFileSync('index.html','utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.setContent('<!doctype html><html lang="he" dir="rtl">'+style+'<main style="padding:16px"></main></html>');
  for (const lib of ['react','react-dom']) {
    await page.addScriptTag({path:path.join(path.dirname(require.resolve(lib)),'umd',lib+'.production.min.js')});
  }
  await page.addStyleTag({path:path.resolve('match-digest.css')});
  for(const name of ['schedule.js','match-digest.js'])await page.addScriptTag({path:path.resolve(name)});
  await page.evaluate(()=>{
    const root=ReactDOM.createRoot(document.querySelector('main'));
    window.calls=[];
    window.links=[];
    window.copied='';
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.copied=value}}});
    HTMLAnchorElement.prototype.click=function(){links.push({href:this.href,rel:this.rel})};
    window.result={data:{
      game_date:'2026-12-26',start_time:'08:00',present:8,unmarked:1,unassigned:0,pending:1,approved:6,
      stats:{goals:{total:6,best:3,leaders:['אבי\n*פלוני*','אדם 050-9111111']},
        assists:{total:3,best:2,leaders:['אמיר']},saves:{total:0,best:0,leaders:[]}},
      wins:[2,0,null],private_name:'סודי',phone:'0525671234',rating:3.5
    }};
    const db={rpc:async(...args)=>{calls.push(args);return typeof result==='function'?result():result;}};
    window.draw=(now,id='game1',patch={})=>ReactDOM.flushSync(()=>root.render(React.createElement(LeagueMatchDigest,{
      db,game:{game_date:'2026-12-26',start_time:'08:00',end_time:'10:00',id,...patch},now:Date.parse(now)
    })));
    draw('2026-12-26T07:59:59Z');
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const toggle=button('סיכום המשחק לוואטסאפ');
  const draft=page.getByRole('textbox',{name:'תצוגה מקדימה של סיכום המשחק'});
  const copy=button('העתקת הסיכום'),share=button('שיתוף בוואטסאפ'),refresh=button('רענון הסיכום');
  assert.equal(await toggle.count(),0);
  await page.evaluate(()=>draw('2026-12-26T08:00:00Z','game1',{cancelled:true}));
  assert.equal(await toggle.count(),0);
  await page.evaluate(()=>draw('2026-12-26T08:00:00Z'));
  assert.deepEqual(await page.evaluate(()=>calls),[]);
  await toggle.click();
  const text=await draft.inputValue();
  assert.deepEqual(await page.evaluate(()=>calls),[['admin_match_digest',{p_game:'game1'}]]);
  assert.match(text,/סיכום ביניים/);
  assert.match(text,/קבוצה א׳ · 2/);
  assert.match(text,/קבוצה ב׳ · 0/);
  assert.match(text,/קבוצה ג׳ · טרם נקבע/);
  assert.match(text,/שערים · 6/);
  assert.match(text,/אבי פלוני, אדם \(3\)/);
  assert.match(text,/אמיר \(2\)/);
  assert.equal(text.match(/הצלות/g).length,1);
  assert.doesNotMatch(text,/סודי|9111111|0525671234|3\.5|נוכחות|דיווחים לאישור/);
  assert.match(await page.locator('.ymd-warning').innerText(),/דיווחים לאישור · 1/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.evaluate(()=>{result.data.draft=true;});
  await copy.click();
  await page.getByText(/הנתונים השתנו/).waitFor();
  assert.equal(await page.evaluate(()=>copied),'');
  assert.match(await page.locator('.ymd-warning').innerText(),/לוח התוצאות טרם אושר/);
  assert.equal(await draft.inputValue(),text);
  await copy.click();
  assert.equal(await page.evaluate(()=>copied),text);
  await page.evaluate(()=>{
    Object.assign(result.data,{wins:[1,0,3,2],present:6,unmarked:0,pending:0,draft:false});
  });
  await share.click();
  await page.getByText(/הנתונים השתנו/).waitFor();
  assert.deepEqual(await page.evaluate(()=>links),[]);
  const updated=await draft.inputValue();
  assert.match(updated,/קבוצה ד׳ · 2/);
  assert.doesNotMatch(updated,/סיכום ביניים/);
  await share.click();
  const links=await page.evaluate(()=>links);
  assert.equal(links.length,1);
  const wa=new URL(links[0].href);
  assert.equal(wa.origin,'https://api.whatsapp.com');
  assert.deepEqual([...wa.searchParams.entries()],[['text',updated]]);
  assert.match(links[0].rel,/noreferrer/);
  assert.equal(await page.evaluate(()=>calls.length),5);
  await page.evaluate(()=>{result={error:{message:'private'}};});
  await copy.click();
  await page.getByText(/לא ניתן לאמת/).waitFor();
  assert.equal(await draft.count(),0);
  assert.equal(await share.count(),0);
  assert.equal(await page.evaluate(()=>copied),text);
  await page.evaluate(()=>{result={data:{
    game_date:'2026-12-26',start_time:'08:00',present:2,unmarked:0,unassigned:0,pending:1,approved:0,
    stats:null,wins:[null,null,null]
  }}});
  await refresh.click();
  await page.getByText(/עדיין אין דיווחים/).waitFor();
  assert.equal(await share.count(),0);
  await page.evaluate(()=>{
    // A won a 0–0 shootout against B, then lost 1–2 to C.
    Object.assign(result.data,{wins:[1,0,1],official:[
      {goals:1,played:2},{goals:0,played:1},{goals:2,played:1}
    ]});
  });
  await refresh.click();
  const onlyBoard=await draft.inputValue();
  assert.match(onlyBoard,/תוצאות רשמיות/);
  assert.match(onlyBoard,/קבוצה א׳ · ניצחונות 1 · שערים 1 · משחקונים 2/);
  assert.match(onlyBoard,/קבוצה ב׳ · ניצחונות 0 · שערים 0 · משחקונים 1/);
  assert.match(onlyBoard,/שערים · 3/);
  assert.doesNotMatch(onlyBoard,/בישולים|הצלות|מובילים|דיווח|לבדיקת המנהל/);
  await copy.click();
  assert.equal(await page.evaluate(()=>copied),onlyBoard);
  await page.evaluate(()=>{
    Object.assign(result.data,{approved:1,stats:{
      goals:{total:2,best:2,leaders:['נועם']},assists:{total:1,best:1,leaders:['נועם']},
      saves:{total:4,best:4,leaders:['נועם']}
    }});
  });
  await refresh.click();
  await page.getByText(/לעומת 3 בלוח הרשמי/).waitFor();
  const boardWithLeaders=await draft.inputValue();
  assert.match(boardWithLeaders,/שערים · 3/);
  assert.match(boardWithLeaders,/שערים · נועם \(2\)/);
  assert.match(boardWithLeaders,/בישולים · 1/);
  assert.match(boardWithLeaders,/הצלות · 4/);
  assert.doesNotMatch(boardWithLeaders,/לעומת|לבדיקת המנהל|דיווחים לאישור/);
  await share.click();
  assert.equal(new URL(await page.evaluate(()=>links.at(-1).href)).searchParams.get('text'),boardWithLeaders);
  await page.evaluate(()=>{result.data.official[1].goals=2;});
  await share.click();
  await page.getByText(/לא ניתן לאמת/).waitFor();
  assert.equal(await page.evaluate(()=>links.length),2);
  assert.equal(await draft.count(),0);
  await page.evaluate(()=>{
    result=()=>new Promise(resolve=>{window.complete=resolve;});
  });
  await refresh.click();
  await page.evaluate(()=>{draw('2026-12-26T08:00:00Z','game2');complete({error:{}});});
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  assert.equal(await draft.count(),0);
  assert.deepEqual(errors,[]);
});
