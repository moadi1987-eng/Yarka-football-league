const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const local = file => path.join(__dirname, '..', file);
let browser, page;
const errors = [];

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 360, height: 660 }, timezoneId: 'Asia/Jerusalem' });
  page.setDefaultTimeout(2600);
  page.on('pageerror', err => errors.push(err.message));
  const base = fs.readFileSync(local('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.route('**/*', r => r.fulfill({ contentType:'text/html', body:
    '<!doctype html><html dir="rtl" lang="he"><meta charset="utf-8">' + base +
    '<body style="background:#0c0c0b;color:white"><main style="padding:16px"></main></body></html>' }));
  await page.goto('https://league.example/');
  for (const lib of ['react','react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js') });
  }
  for (const file of ['schedule.js', 'balance.js', 'match-ui.js', 'team-pitch.js']) await page.addScriptTag({ path:local(file) });
  for (const file of ['match-ui.css','league.css','team-pitch.css']) await page.addStyleTag({ path:local(file) });
  await page.evaluate(() => {
    const h = React.createElement;
    const { GameCard,TeamSplitDialog } = LeagueMatchUI({
      formatGameDate: () => 'יום רביעי · 23/12',
      buildTeamsShareText: (game, teams) => teams.map(t => t.players.map(p=>p.name).join(', ')).join('\n'),
      TEAM_STYLES: ['א׳','ב׳','ג׳'].map(name => ({name})), TeamsView: () => null
    });
    const root = ReactDOM.createRoot(document.querySelector('main'));
    window.players = Array.from({length: 22}, (_,i) => ({
      id:'p'+i,full_name:i===3?'שם ממש ארוך לדוגמה ובדיקת תצוגה בנייד':'שחקן '+(i+1),rating:3,ratings_count:1
    }));
    window.report = players.map((p,i)=>({...p,rated_ids:i===0?['p0','p60']:i===1?['p0','p0']:players.map(p=>p.id)}));
    window.game = {id:'demo',game_date:'2099-12-23',start_time:'20:00',end_time:'22:00',status:'open',field:'סינטטי'};
    const props = {
      isAdmin:true, roster:players.slice(0,18),waitlist:players.slice(18,21),me:players[1],onRate:()=>{},
      ratingProgress:report,onProgress:()=>window.progress=true,onOpenPlayer:id=>window.player=id,
      onSchedule:()=>{}, game
    };
    window.draw = () => ReactDOM.flushSync(()=>root.render(h(TeamSplitDialog, {
      game, roster:players.slice(0,18), onSave:async (_,teams)=>{window.lineups=teams;return true;}, onClose:()=>{}
    })));
    window.clearCard = () => ReactDOM.flushSync(()=>root.render(null));
    window.renderCard = (extra={}, second=false) => ReactDOM.flushSync(()=>root.render(h(React.Fragment,null,
      h(GameCard,{...props,...extra}), second && h(GameCard,{...props,game:{...game,id:'next'}}))));
  });
});
beforeEach(async () => {
  await page.evaluate(() => { clearCard(); window.scrollTo(0,0); });
  await page.setViewportSize({width:360,height:660});
});
after(async () => { await browser?.close(); assert.deepEqual(errors,[]); });

test('manager tools and one manual share stay above the roster without player reply actions', async () => {
  await page.evaluate(() => renderCard());
  const share=page.getByRole('link',{name:'שלח סקר בוואטסאפ'});
  const toggle=page.locator('details.yfm-admin > summary');
  assert.ok(await share.isVisible());
  assert.ok((await toggle.boundingBox()).y < 350);
  assert.ok((await share.boundingBox()).y < 350);
  assert.equal(await page.getByRole('button',{name:/אני מגיע|לא מגיע|ביטול הגעה|דירוג שחקנים/}).count(),0);
  assert.equal(await page.locator('.yfm-rsvp,.yfm-answer,.yfm-rate,.yfm-me').count(),0);
  const url = new URL(await share.getAttribute('href'));
  assert.equal(url.hostname,'api.whatsapp.com');
  assert.match(url.searchParams.get('text'), /\?game=demo&invite=1/);
  assert.doesNotMatch(url.searchParams.get('text'), /שחקן 1|דירוג|טלפון/);
  await toggle.click(); await page.locator('input[type=time]').waitFor();
  assert.equal(await share.count(),1);
  await page.evaluate(() => renderCard({suppressPoll:true}));
  assert.equal(await share.count(),0);
});

test('league progress identifies missing ratings on signed players including the bench, privately',async () => {
  await page.evaluate(() => renderCard());
  const overview=page.locator('.yfm-overview');
  assert.equal(await overview.locator('li').count(),21);
  assert.match(await overview.locator('li').nth(0).innerText(),/טרם דירג/);
  assert.match(await overview.locator('li').nth(1).innerText(),/20/);
  assert.match(await overview.locator('li').nth(2).innerText(),/הושלם/);
  await overview.getByRole('button',{name:/השלימו דירוג/}).click();
  assert.equal(await overview.locator('li').count(),2);
  await overview.getByRole('button',{name:/ספסל/}).click();
  assert.equal(await overview.locator('li').count(),3);
  assert.match(await overview.locator('li').first().innerText(),/שחקן 19/);
  await overview.getByRole('button',{name:/שחקן 19/}).click();
  assert.equal(await page.evaluate(()=>window.player),'p18');
  await overview.getByRole('button',{name:/מעקב/}).click();
  assert.equal(await page.evaluate(()=>window.progress),true);
  await page.evaluate(()=>renderCard({ratingProgress:false}));
  assert.match(await overview.innerText(),/טעינת.*דירוג.*נכשלה/);
  assert.doesNotMatch(await overview.innerText(),/טרם דירג|הושלם/);
  await page.evaluate(()=>renderCard({ratingProgress:null}));
  assert.match(await overview.innerText(),/טוען/);
  await page.evaluate(()=>renderCard({isAdmin:false}));
  assert.equal(await overview.count(),0);
  assert.doesNotMatch(await page.locator('article').innerText(),/טרם דירג|הושלם|ניהול המשחק/);
  assert.ok(await page.getByRole('button',{name:'ביטול הגעה'}).isVisible());
});

test('published teams get the sticky button, never a stale lineup or a second copy of the same link',async () => {
  await page.evaluate(()=>renderCard({game:{...game,teams:LeagueBalance.split(players.slice(0,18))}}));
  const team=page.getByRole('link',{name:'שתף קבוצות בוואטסאפ'});
  assert.ok(await team.isVisible());
  assert.equal(await team.count(),1);
  assert.match(new URL(await team.getAttribute('href')).searchParams.get('text'), /ספסל/);
  await page.locator('details.yfm-admin > summary').click();
  await page.getByRole('link',{name:'שלח סקר בוואטסאפ'}).waitFor();
  assert.equal(await team.count(),1);
  await page.evaluate(()=>renderCard({game:{...game,teams:LeagueBalance.split(players.slice(1,19))}}));
  assert.equal(await team.count(),0);
});

test('sticky controls remain inside their own game on narrow and large screens',async () => {
  await page.evaluate(()=>renderCard({},true));
  for(const width of [320,360,640]){
    await page.setViewportSize({width,height:560});
    await page.evaluate(()=>window.scrollTo(0,0));
    const first=page.locator('article').first();
    const second=page.locator('article').last();
    const toolbar=first.locator('.yfm-toolbar');
    await toolbar.waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.evaluate(()=>window.scrollTo(0,300));
    const sticky=await toolbar.boundingBox();
    assert.ok(sticky.y>=0 && sticky.y<25);
    const summary=first.locator('details.yfm-admin > summary');
    await summary.focus();
    await page.keyboard.press('Enter');
    const panel=first.locator('.yfm-admin-content');
    await panel.waitFor();
    const menu=await panel.boundingBox();
    assert.ok(menu.y>0 && menu.y<360, 'opening a pinned menu must reveal the editing controls');
    await summary.click();await panel.waitFor({state:'hidden'});
    await second.evaluate(el=>el.scrollIntoView({block:'start'}));
    const [bar,other]=await Promise.all([toolbar.boundingBox(),second.boundingBox()]);
    assert.ok(bar.y+bar.height<=other.y);
  }
});

test('the pitch renders first after publication and manager stats stay private in both views and sharing', async () => {
  await page.evaluate(() => {
    window.savedTeams = Array.from({length:3}, (_,i)=>({
      name:'קבוצה '+(i+1), avgAge:74, avg:4.68, players:[0,1,2,3,4,5].reverse().map(j=>{
        const p=players[i*6+j];
        return {id:p.id,name:p.full_name,r:4.68,age:74};
      })
    }));
    renderCard({game:{...game,teams:savedTeams}});
  });
  await page.locator('.yfpitch-balance').waitFor();
  assert.equal(await page.locator('.yfpitch-field').count(),3);
  assert.ok(await page.evaluate(()=>document.querySelector('.yfpitch').getBoundingClientRect().top <
    document.querySelector('.yfm-overview').getBoundingClientRect().top));
  assert.doesNotMatch(await page.locator('.yfpitch').innerText(), /4\.68|74/);
  await page.evaluate(()=>renderCard({game:{...game,teams:savedTeams},isAdmin:false}));
  assert.equal(await page.locator('.yfpitch-balance,.yfpitch-score,.yfpitch-stats').count(),0);
  const names = await page.locator('.yfpitch-name').allInnerTexts();
  const expected=await page.evaluate(()=>savedTeams.flatMap(t=>LeagueBalance.publicOrder(t.players).map(p=>p.name)));
  assert.deepEqual(names,expected);
  const share=page.getByRole('link',{name:'שתף קבוצות בוואטסאפ'});
  const content=new URL(await share.getAttribute('href')).searchParams.get('text');
  assert.ok(content.startsWith(expected.slice(0,6).join(', ')));
  assert.doesNotMatch(content,/4\.68|74|גיל|מנהלים/);
});

test('preview pitch permits manual swaps and saves players in neutral order', async () => {
  await page.evaluate(()=>draw());
  const groups=page.getByRole('dialog').locator('.yfpitch-team');
  assert.equal(await groups.count(),3);
  const selected=groups.nth(0).getByRole('button').first();
  const player=await selected.locator('.yfpitch-name').innerText();
  await selected.click();await groups.nth(1).getByRole('button').first().click();
  assert.ok((await groups.nth(1).innerText()).includes(player));
  await page.getByRole('button',{name:'שמור ונעל קבוצות'}).click();
  assert.ok(await page.evaluate(()=>lineups.every(t=>
    JSON.stringify(t.players)===JSON.stringify(LeagueBalance.publicOrder(t.players)) &&
    t.players.every(p=>Object.keys(p).length===2))));
});
