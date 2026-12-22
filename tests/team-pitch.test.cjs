const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const local = name => path.resolve(__dirname,'..',name);
const index = fs.readFileSync(local('index.html'), 'utf8');
let browser, page;
const errors = [];

before(async () => {
  assert.ok(fs.existsSync(local('team-pitch.js')), 'Missing pitch renderer');
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport:{width:375, height:812} });
  page.setDefaultTimeout(2500);
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent('<!doctype html><html dir="rtl" lang="he"><meta charset="utf-8">'+
    index.match(/<style>[\s\S]*?<\/style>/)[0]+'<main style="padding:16px"><div class="yfm-card"></div></main></html>');
  for (const lib of ['react', 'react-dom']) {
    await page.addScriptTag({ path:path.join(path.dirname(require.resolve(lib)), 'umd', lib+'.production.min.js') });
  }
  for (const file of ['schedule.js','balance.js','team-pitch.js','match-ui.js']) await page.addScriptTag({path:local(file)});
  for (const file of ['match-ui.css','team-pitch.css']) await page.addStyleTag({path:local(file)});
  await page.evaluate(() => {
    const root = window.pitchTestRoot = ReactDOM.createRoot(document.querySelector('.yfm-card'));
    window.roster = ['גדי','אלון','דוד','יוסף','חיים','חסן','ספסל'].map((name,i) => ({
      id:'p'+i, full_name:name, rating:[4,2,5,null,2,3,1][i], ratings_count:i===3?0:2,
      age:[18,22,24,null,33,37,98][i], phone:'private'
    }));
    window.teams = [[0,1],[2,3],[4,5]].map(ns => ({
      players: ns.map(i=>({id:roster[i].id, name:roster[i].full_name, age:99, r:4.79, rated:true})),
      avgAge:99, avg:4.79
    }));
    window.render = (props={}) => ReactDOM.flushSync(() =>
      root.render(React.createElement(LeagueTeamPitch,{teams,roster,...props})));
  });
});

after(async () => {
  await browser?.close();
  assert.deepEqual(errors, []);
});

test('public pitches use neutral name order with no legacy metrics, personal details or controls', async () => {
  await page.evaluate(()=>render({isAdmin:false,onSelect:()=>{throw Error('no public edits')}}));
  assert.equal(await page.getByRole('group',{name:/^קבוצה /}).count(),3);
  assert.equal(await page.locator('.yfpitch-field').count(),3);
  assert.equal(await page.locator('.yfpitch-player svg').count(),6);
  assert.deepEqual(await page.locator('.yfpitch-field').first().locator('.yfpitch-name').allTextContents(),['אלון','גדי']);
  assert.equal(await page.getByRole('button').count(),0);
  assert.doesNotMatch(await page.locator('main').innerHTML(),/private|4\.79|דירוג|ממוצע|ספסל|איזון|מעל גיל 35|yfpitch-over35/);
});

test('published metrics use the current playing roster only, with the draw fallback for missing scores', async () => {
  await page.evaluate(()=>render({isAdmin:true}));
  const groups=page.getByRole('group',{name:/^קבוצה /});
  // Mean rating among the five rated players is 3.2, so the second team averages (5+3.2)/2.
  for (const [i,mean] of ['3.00','4.10','2.50'].entries()) {
    assert.ok((await groups.nth(i).innerText()).includes(mean));
  }
  const stats=await page.locator('.yfpitch-balance').innerText();
  assert.match(stats,/1\.60/);
  assert.match(stats,/15\.0/);
  assert.match(stats,/5 מתוך 6/);
  assert.match(stats,/ללא דירוג/);
  assert.deepEqual(await page.locator('.yfpitch-over35 strong').allTextContents(),['0','0','1']);
  assert.doesNotMatch(await page.locator('main').innerHTML(),/private|4\.79|ספסל/);
  assert.equal(await page.getByRole('button').count(),0);
  await page.evaluate(()=>render({isAdmin:true,roster:[]}));
  assert.equal(await page.locator('.yfpitch-over35').count(),0);
  assert.doesNotMatch(await page.locator('.yfpitch-balance').innerText(),/0\.00|0\.0|NaN/);
  assert.match(await page.locator('.yfpitch-balance').innerText(),/אין דירוגים/);
});

test('balance level follows both displayed gaps and flags incomplete data',async()=>{
  const label=page.locator('.yfpitch-level summary');
  await page.evaluate(()=>render({isAdmin:true}));
  assert.match(await label.innerText(),/נתונים חלקיים/);
  for (const [stars,years,expected] of [[.2,5,'איזון גבוה'],[.1,6,'איזון בינוני'],[.4,0,'איזון בינוני'],[.41,0,'פערים גדולים'],[0,11,'פערים גדולים']]) {
    await page.evaluate(([stars,years])=>render({isAdmin:true,roster:roster.map((p,i)=>({
      ...p,ratings_count:1,rating:3+(i<2?stars:0),age:22+(i<2?years:0)
    }))}),[stars,years]);
    assert.ok((await label.innerText()).includes(expected));
  }
  await page.evaluate(()=>render({isAdmin:false}));
  assert.equal(await label.count(),0);
});

test('manager compares over-35 counts, sees an uneven swap immediately and can restore the balance',async()=>{
  await page.evaluate(()=>{
    const ages=[36,36,35,36,36,35,36,35,35];
    window.ageRoster=ages.map((age,i)=>({id:'id'+i,full_name:'שחקן '+i,age,rating:3,ratings_count:2}));
    window.ageTeams=[0,3,6].map(first=>({players:ageRoster.slice(first,first+3).map(p=>({
      id:p.id,name:p.full_name,age:p.age,r:p.rating,rated:true
    }))}));
    window.renderAgePreview=()=>render({teams:ageTeams,isAdmin:true,onSelect:()=>{}});
    renderAgePreview();
  });
  const distribution=page.locator('.yfpitch-over35');
  const counts=()=>distribution.locator('strong').allTextContents();
  const label=page.locator('.yfpitch-level summary');
  assert.deepEqual(await counts(),['2','2','1']);
  assert.deepEqual(await distribution.locator('bdi').allTextContents(),['קבוצה א׳','קבוצה ב׳','קבוצה ג׳']);
  assert.match(await distribution.innerText(),/מעל גיל 35/);
  assert.match(await label.innerText(),/איזון גבוה/);
  const swap=()=>page.evaluate(()=>{
    ageTeams=LeagueBalance.swap(ageTeams,'id2','id6');
    renderAgePreview();
  });
  await swap();
  assert.deepEqual(await counts(),['3','2','0']);
  assert.doesNotMatch(await label.innerText(),/איזון גבוה/);
  assert.match(await page.locator('.yfpitch-balance').innerText(),/פער של 3 שחקנים מעל גיל 35/);
  await page.evaluate(()=>render({teams:ageTeams,roster:ageRoster,isAdmin:true}));
  assert.deepEqual(await counts(),['3','2','0']);
  assert.match(await page.locator('.yfpitch-balance').innerText(),/פער של 3 שחקנים מעל גיל 35/);
  await swap();
  assert.deepEqual(await counts(),['2','2','1']);
  assert.match(await label.innerText(),/איזון גבוה/);
  await page.evaluate(()=>render({teams:ageTeams,roster:ageRoster,isAdmin:false}));
  assert.equal(await distribution.count(),0);
});

test('manager swaps operate on the actual preview players and recompute the means',async()=>{
  await page.evaluate(()=>{
    let chosen=null;
    window.preview=LeagueBalance.split(roster.slice(0,6));
    window.show=()=>render({teams:preview,isAdmin:true,selectedId:chosen?.id,onSelect(player,i){
      if (!preview[i].players.includes(player)) throw Error('not the original preview player');
      if (!chosen) chosen=player;
      else {
        window.swapped=[chosen.id,player.id];
        preview=LeagueBalance.swap(preview,chosen.id,player.id);
        chosen=null;
      }
      show();
    }});
    show();
  });
  const groups=page.getByRole('group',{name:/^קבוצה /});
  await groups.nth(0).getByRole('button').first().click();
  assert.equal(await page.locator('button[aria-pressed=true]').count(),1);
  await groups.nth(1).getByRole('button').first().click();
  assert.equal(await page.locator('button[aria-pressed=true]').count(),0);
  assert.equal(await page.evaluate(()=>preview[1].players.some(p=>p.id===swapped[0])),true);
  for (const [i,t] of (await page.evaluate(()=>preview)).entries()) {
    const text=await groups.nth(i).innerText();
    assert.ok(text.includes(t.avg.toFixed(2)));
    assert.ok(text.includes(t.avgAge?.toFixed(1) ?? '—'));
  }
  await page.evaluate(()=>render({teams:preview,isAdmin:true,onSelect:()=>{},disabled:true}));
  assert.equal(await page.locator('button:disabled').count(),6);
});

test('long names and every team size fit without overlap or truncation on narrow phones and desktop',async()=>{
  for (const width of [320,375,680,900]) {
    await page.setViewportSize({width,height:760});
    for (const n of [3,7,11,13,16,18]) {
      const result=await page.evaluate(n=>{
        const names=['שחקן ארוך עם הרבה שמות','أحمد محمود عبدالرحمن','A'.repeat(44),'ירכא ליג'];
        const list=Array.from({length:n},(_,i)=>({id:'p'+i,full_name:names[i%4],age:24,rating:4,ratings_count:2}));
        render({teams:LeagueBalance.split(list),roster:list,isAdmin:true,onSelect:()=>{}});
        const buttons=Array.from(document.querySelectorAll('.yfpitch-player'),b=>b.getBoundingClientRect());
        return {
          count:buttons.length, fits:document.documentElement.scrollWidth<=innerWidth,
          visible:[...document.querySelectorAll('.yfpitch-name,.yfpitch-over35,.yfpitch-over35 > span')].every(e=>e.scrollWidth<=e.clientWidth+1 && e.scrollHeight<=e.clientHeight+1),
          touch:buttons.every(r=>r.width>=44 && r.height>=44 && r.left>=0 && r.right<=innerWidth),
          separate:buttons.every((r,i)=>buttons.slice(i+1).every(b=>r.right<=b.left || r.left>=b.right || r.top>=b.bottom || r.bottom<=b.top))
        };
      },n);
      assert.deepEqual(result,{count:n,fits:true,visible:true,touch:true,separate:true},'width='+width+' roster='+n);
    }
  }
});

test('four squads fit in one, two or four columns and the coral kit is selectable and included in manager stats',async()=>{
  await page.evaluate(()=>{
    window.four=Array.from({length:4},(_,team)=>({
      players:Array.from({length:6},(_,i)=>({
        id:'s'+team+i, name:['שם ארוך מאוד לדוגמה','أحمد محمود عبدالرحمن','W'.repeat(39),'יוסי לוי','אמיר סלים','רון גל'][i],
        r:3+team*.1,rated:true,age:i===0?40:28
      }))
    }));
    render({teams:four,isAdmin:true,onSelect:(p,index)=>{window.pick=[p.id,index]}});
  });
  const coral=page.getByRole('group',{name:'קבוצה ד׳'});
  assert.equal(await coral.getByRole('button').count(),6);
  assert.match(await coral.innerText(),/3\.30/);
  assert.match(await page.locator('.yfpitch-balance').innerText(),/0\.30/);
  assert.deepEqual(await page.locator('.yfpitch-over35 strong').allTextContents(),['1','1','1','1']);
  assert.equal(await page.locator('.yfpitch-over35 bdi').last().textContent(),'קבוצה ד׳');
  const colors=await page.locator('.yfpitch-title svg').evaluateAll(nodes=>nodes.map(s=>getComputedStyle(s).color));
  assert.equal(new Set(colors).size,4);
  assert.equal(colors[3],'rgb(255, 128, 144)');
  assert.equal(await page.locator('.yfpitch-over35 > span').last().evaluate(n=>getComputedStyle(n).color),colors[3]);
  for (const [width,columns] of [[320,1],[390,1],[680,2],[850,2],[900,4],[1100,4]]) {
    await page.setViewportSize({width,height:780});
    const measured=await page.evaluate(()=>{
      const cards=Array.from(document.querySelectorAll('.yfpitch-team'),n=>n.getBoundingClientRect());
      const controls=Array.from(document.querySelectorAll('.yfpitch-player'),n=>n.getBoundingClientRect());
      return {
        across:cards.filter(c=>c.top===cards[0].top).length,
        fits:document.documentElement.scrollWidth<=innerWidth,
        names:[...document.querySelectorAll('.yfpitch-name,.yfpitch-over35 > span,.yfpitch-head')].every(e=>
          e.scrollWidth<=e.clientWidth+1&&e.scrollHeight<=e.clientHeight+1),
        touch:controls.length===24&&controls.every(b=>b.width>=44&&b.height>=44),
        separate:controls.every((a,i)=>controls.slice(i+1).every(b=>
          a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top))
      };
    });
    assert.deepEqual(measured,{across:columns,fits:true,names:true,touch:true,separate:true},'width='+width);
  }
  await coral.getByRole('button').first().click();
  assert.deepEqual(await page.evaluate(()=>[pick[0].startsWith('s3'),pick[1]]),[true,3]);
  await page.evaluate(()=>render({teams:four,isAdmin:false}));
  assert.equal(await coral.locator('.yfpitch-name').count(),6);
  assert.equal(await page.locator('.yfpitch-balance,.yfpitch-stats,.yfpitch-score,.yfpitch-player[aria-pressed]').count(),0);
});

test('the real draw dialog swaps the selected shirts, saves and renders the same squads publicly',async()=>{
  await page.setViewportSize({width:360,height:720});
  await page.evaluate(()=>{
    const { GameCard,TeamSplitDialog }=LeagueMatchUI({
      formatGameDate:()=> 'יום שישי',
      TEAM_STYLES:['קבוצה א׳','קבוצה ב׳','קבוצה ג׳'].map(name=>({name})),
      buildTeamsShareText:(_,teams)=>teams.flatMap(team=>team.players.map(p=>p.name)).join('\n')
    });
    const game={id:'sample',game_date:'2099-01-05',start_time:'12:00',status:'open'};
    const active=roster.slice(0,6);
    const props={game,roster:active,onSave:(_,split)=>{window.saved=split;return true}};
    window.publish=()=>ReactDOM.flushSync(()=>pitchTestRoot.render(
      React.createElement(GameCard,{...props,game:{...game,teams:saved}})));
    ReactDOM.flushSync(()=>pitchTestRoot.render(React.createElement(TeamSplitDialog,props)));
  });
  const dialog=page.getByRole('dialog');
  const teams=dialog.getByRole('group',{name:/^קבוצה /});
  const first=teams.first().locator('.yfpitch-player').first();
  const name=await first.locator('.yfpitch-name').textContent();
  await first.click();
  await teams.nth(1).locator('.yfpitch-player').first().click();
  assert.ok((await teams.nth(1).innerText()).includes(name));
  await dialog.getByRole('button',{name:/שמור ונעל/}).click();
  const expected=await dialog.locator('.yfpitch-name').allTextContents();
  await page.evaluate(()=>publish());
  assert.deepEqual(await page.locator('.yfpitch-name').allTextContents(),expected);
  assert.equal(await page.locator('.yfpitch-balance,.yfpitch-score,.yfpitch-stats').count(),0);
  assert.equal(await page.locator('.yfpitch-field').count(),3);
});
