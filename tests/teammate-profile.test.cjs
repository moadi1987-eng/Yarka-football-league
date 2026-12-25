const { before, after, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

let browser, page;
const errors = [];
const read = 'league_teammate_preferences', write = 'league_save_teammate_preferences';
const prefs = () => page.locator('.yfp-teammates');
const button = name => prefs().getByRole('button', { name });
const toggle = () => button(/שחקנים מועדפים/).click();
const save = () => button('שמירת העדפות');
const calls = () => page.evaluate(() => window.calls);
const file = name => path.resolve(__dirname, '..', name);

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width:320, height:740 } });
  page.setDefaultTimeout(3000);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', r => { errors.push(r.request().url()); return r.abort(); });
  const base = fs.readFileSync(file('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.setContent('<!doctype html><html dir="rtl" lang="he"><meta charset="utf-8">' + base + '<main></main></html>');
  for (const lib of ['react', 'react-dom']) {
    await page.addScriptTag({ path:path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js') });
  }
  for (const css of ['league.css', 'player-profile.css']) await page.addStyleTag({ path:file(css) });
  for (const js of ['balance.js','player-profile.js','profile-access.js']) await page.addScriptTag({ path:file(js) });
  await page.evaluate(({read,write}) => {
    const h = React.createElement, root = ReactDOM.createRoot(document.querySelector('main'));
    const choices = ['דני','שחר','Amir','אמיר', 'א'.repeat(60),
      ...Array.from({length:37}, (_, i) => 'שחקן ' + i)].map((full_name, i) => ({ id:'p' + i, full_name }));
    let rev = 0;
    window.render = (isAdmin = false, id = 'me') => {
      window.calls = [];
      window.failure = null;
      window.paused = false;
      window.selected = [];
      window.matchFixture = { game_id:'upcoming', game_date:'2099-05-06', start_time:'20:00:00',
        registered:true, players:[{ ...choices[2],bench:false },{ ...choices[1],bench:true },
          { id,full_name:'השחקן שלי',bench:false }] };
      const profile = { id, full_name:'השחקן שלי', status:'approved', history:[], phone:'0500000000' };
      const db = { rpc: async (name, args) => {
        if (name === 'league_profile') return { data:profile };
        calls.push([name, args]);
        if (paused) await new Promise(resolve => { window.resume = resolve; });
        if (failure) return { error:{code:failure,message:'private error'} };
        if (name === 'league_teammate_match') return { data:structuredClone(matchFixture) };
        if (name === write) window.selected = args.p_selected;
        if (name !== write && name !== read) throw Error('unexpected RPC');
        return { data:structuredClone({ choices, selected }) };
      }};
      ReactDOM.flushSync(() => root.render(h(LeagueProfilePanel, {key:++rev, id, isAdmin, phone:profile.phone, db})));
    };
  }, {read,write});
});
beforeEach(async () => {
  await page.setViewportSize({ width:320, height:740 });
  await page.evaluate(() => render());
  await prefs().waitFor();
});
after(async () => { await browser?.close(); assert.deepEqual(errors, []); });

test('player opens preferences on demand, searches, saves three and can clear the list later', async () => {
  assert.deepEqual(await calls(), []);
  await toggle();
  const search = prefs().getByRole('searchbox');
  await search.fill('amir');
  assert.equal(await prefs().locator('.yfp-pick-list [aria-pressed]').count(), 1);
  await button(/^Amir$/).click();
  await search.fill('');
  await button(/^דני$/).click();
  await button(/^שחר$/).click();
  assert.match(await prefs().innerText(), /נבחרו 3 מתוך 3/);
  assert.equal(await button(/^אמיר$/).isDisabled(), true);
  await button('הסרת שחר').click();
  await button(/^אמיר$/).click();
  await save().click();
  await prefs().getByText('ההעדפות נשמרו').waitFor();
  const params = {p_player:'me',p_access:'0500000000'};
  assert.deepEqual(await calls(), [[read,params],[write,{ ...params,p_selected:['p2','p0','p3'],p_previous:[] }]]);
  await toggle();
  assert.doesNotMatch(await prefs().innerText(), /דני|Amir/);
  await toggle();
  await button('הסרת דני').waitFor();
  assert.ok(await save().isDisabled());
  await button('ניקוי הבחירה').click();
  await save().click();
  await prefs().getByText('ההעדפות נשמרו').waitFor();
  assert.deepEqual((await calls()).at(-1), [write,{ ...params,p_selected:[],p_previous:['p2','p0','p3'] }]);
});

test('manager cannot open a player’s selection, and account changes clear names', async () => {
  await toggle();
  await button(/^דני$/).click();
  await page.evaluate(() => render(true));
  await page.locator('.yfp-manager').waitFor();
  assert.equal(await prefs().count(), 0);
  assert.deepEqual(await calls(), []);
  await page.evaluate(() => render(false,'other'));
  await prefs().waitFor();
  assert.doesNotMatch(await prefs().innerText(), /דני/);
  assert.deepEqual(await calls(), []);
});

test('stale or invalid selection requires a reload, transport failures are retryable and no double save', async () => {
  await page.evaluate(() => { failure = '42501'; });
  await toggle();
  const error = prefs().getByRole('alert');
  await error.waitFor();
  assert.match(await error.innerText(), /להיכנס שוב/);
  await page.evaluate(() => { failure = null; });
  await button('טעינה מחדש').click();
  for (const code of ['40001','22023']) {
    await button(/^דני$/).click();
    await page.evaluate(code => { failure = code; }, code);
    await save().click();
    await error.waitFor();
    assert.doesNotMatch(await error.innerText(), /private error/);
    assert.equal(await save().count(), 0);
    await page.evaluate(() => { failure = null; selected = ['p2']; });
    await button('טעינה מחדש').click();
    await button('הסרת Amir').waitFor();
  }
  await button(/^דני$/).click();
  await page.evaluate(() => { failure = 'network'; });
  await save().click();
  await error.waitFor();
  assert.equal(await button('הסרת דני').count(), 1);
  const count = (await calls()).length;
  await page.evaluate(() => { failure = null; paused = true; });
  await save().evaluate(el => { el.click(); el.click(); });
  await page.waitForFunction(() => !!window.resume);
  assert.equal((await calls()).length, count+1);
  assert.ok(await button(/שומר/).isDisabled());
  await page.evaluate(() => resume());
  await prefs().getByText('ההעדפות נשמרו').waitFor();
});

test('both lists share the same three choices and keep hidden players while searching, refreshing and saving', async () => {
  await toggle();
  const league = button('כל שחקני הליגה');
  const match = button('נרשמו למשחק הקרוב');
  const list = prefs().locator('.yfp-pick-list');
  assert.equal(await league.getAttribute('aria-pressed'),'true');
  await button(/^דני$/).click();
  await match.click();
  await list.getByText('בספסל').waitFor();
  assert.deepEqual((await calls()).at(-1), ['league_teammate_match',{p_player:'me',p_access:'0500000000'}]);
  assert.match(await prefs().locator('.yfp-pick-match').innerText(), /המשחק הקרוב שלך[\s\S]*20:00/);
  assert.equal(await list.getByRole('button').count(),2);
  assert.doesNotMatch(await list.innerText(),/דני|השחקן שלי/);
  assert.equal(await button('הסרת דני').count(),1);
  await prefs().getByRole('searchbox').fill('amir');
  assert.equal(await list.getByRole('button').count(),1);
  await button(/^Amir$/).click();
  await prefs().getByRole('searchbox').fill('');
  await button(/שחר.*בספסל/).click();
  await page.evaluate(()=>{matchFixture.players[1].bench=false;});
  await button('רענון').click();
  await list.getByRole('button',{name:'שחר',exact:true}).waitFor();
  assert.doesNotMatch(await list.innerText(), /בספסל/);
  assert.match(await prefs().innerText(),/נבחרו 3 מתוך 3/);
  await league.click();
  assert.equal(await button(/^אמיר$/).isDisabled(),true);
  await match.click();
  await list.getByRole('button',{name:'שחר',exact:true}).waitFor();
  await save().click();
  await prefs().getByText('ההעדפות נשמרו').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.selected),['p0','p2','p1']);
  assert.ok(await prefs().evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth));
});

test('empty upcoming game, no upcoming game and failed reads leave the league list usable',async()=>{
  await page.evaluate(()=>{matchFixture.registered=false;matchFixture.players=[];});
  await toggle();
  await button('נרשמו למשחק הקרוב').click();
  await prefs().getByText(/טרם נרשמת/).waitFor();
  assert.match(await prefs().innerText(),/עדיין לא נרשמו שחקנים/);
  await page.evaluate(()=>{window.matchFixture=null;});
  await button('רענון').click();
  await prefs().getByText('אין כרגע משחק קרוב בלוח.').waitFor();
  await page.evaluate(()=>{failure='network';});
  await button('רענון').click();
  await prefs().getByText('טעינת הנרשמים נכשלה.').waitFor();
  await button('כל שחקני הליגה').click();
  assert.equal(await prefs().locator('.yfp-pick-list button').count(),42);
  await page.evaluate(()=>{failure=null;paused=true;});
  await button('נרשמו למשחק הקרוב').click();
  await prefs().getByText('טוען את רשימת הנרשמים…').waitFor();
  await button('כל שחקני הליגה').click();
  await page.evaluate(()=>window.resume());
  assert.equal(await prefs().locator('.yfp-pick-list button').count(),42);
});

test('long names, saved choices and touch controls fit a narrow phone', async () => {
  await page.evaluate(() => { selected = ['p0','p2','p4']; });
  await toggle();
  await button('הסרת דני').waitFor();
  for (const width of [320,390,600]) {
    await page.setViewportSize({width,height:740});
    assert.ok(await prefs().evaluate(el => document.documentElement.scrollWidth <= innerWidth &&
      Array.from(el.querySelectorAll('button,input')).every(child =>
        child.offsetHeight >= 44 && child.scrollWidth <= child.clientWidth + 1)));
  }
});
