// Match reports are edited on the player's history row. Keep the fixture offline.
const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const local = file => path.resolve(__dirname, '..', file);
const sample = { goals: 3, assists: 2, saves: 7, wins: 4 };
const report = { ...sample, approved: true, revision: 2 };
const game = (n, changes = {}) => ({
  game_id: 'g' + n, game_date: '2026-01-' + String(n).padStart(2, '0'),
  start_time: '20:00', end_time: '22:00', field: 'סינטטי',
  started: true, state: 'present', can_report: true, report: null, ...changes
});
let browser, page;
const errors = [];
const button = name => page.getByRole('button', { name });
const goals = () => page.getByLabel('שערים', { exact: true });
const writes = () => page.evaluate(() => saves);
const totals = () => page.locator('.yfp-totals dd').allTextContents();
const render = (history, isAdmin = false, id = 'one') =>
  page.evaluate(args => draw(...args), [history, isAdmin, id]);

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 320, height: 680 }, timezoneId: 'Pacific/Honolulu' });
  await page.clock.install({ time: new Date('2035-01-10T10:00:00Z') });
  page.setDefaultTimeout(2300);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => { errors.push(route.request().url()); return route.abort(); });
  const base = fs.readFileSync(local('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.setContent('<!DOCTYPE html><html dir="rtl" lang="he"><meta charset="utf8">' + base +
    '<main class="yfl-private"></main></html>');
  for (const lib of ['react', 'react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js') });
  }
  for (const css of ['league.css', 'player-profile.css']) await page.addStyleTag({ path: local(css) });
  for (const js of ['balance.js', 'player-profile.js', 'profile-access.js']) await page.addScriptTag({ path: local(js) });
  await page.evaluate(() => {
    const root = ReactDOM.createRoot(document.querySelector('main'));
    window.draw = (history, isAdmin, id) => {
      const props = {
        profile: { history, id, full_name: 'שחקן לדוגמה', role: 'forward', status: 'approved',
          phone: '0500000000', rating: 4.72, ratings_count: 4 },
        isAdmin,
        onGame: gameId => { window.opened = gameId; },
        onSaveReport: async (game, stats) => {
          saves.push([game.game_id, game.report?.revision ?? 0, stats]);
          if (window.failure) throw Error('שמירת הנתונים נכשלה');
          if (window.pause) await new Promise(resolve => { window.resume = resolve; });
          const report = { ...stats, approved: isAdmin, revision: (game.report?.revision ?? 0) + 1 };
          draw(history.map(g => g.game_id === game.game_id ? { ...g, report, state: 'present' } : g), isAdmin, id);
          return true;
        }
      };
      ReactDOM.flushSync(() => root.render(React.createElement(LeaguePlayerProfile, props)));
    };
  });
});

test.beforeEach(async () => {
  await page.evaluate(() => { window.saves = []; window.failure = false; window.pause = false; window.opened = null; });
  await render([], false, 'reset');
  await page.setViewportSize({ width: 320, height: 680 });
});
after(async () => {
  await browser?.close();
  assert.deepEqual(errors, []);
});

test('only confirmed eligible reports count, past game links still work and a field player can enter saves', async () => {
  await render([
    game(1, { report }), game(2, { report: { ...report, approved: false } }),
    game(3, { report, state: 'absent', can_report: false }), game(4, { state: 'registered', can_report: false }),
    game(5), game(6, { state: 'registered', started: false, can_report: false })
  ]);
  assert.deepEqual(await totals(), ['3','2','7','4']);
  assert.equal(await page.locator('.yfp-report-edit').count(), 3);
  assert.doesNotMatch(await page.locator('main').innerText(), /4\.72|אישור הדיווח/);
  await page.locator('li .yfp-game').first().click();
  assert.equal(await page.evaluate(() => opened), 'g5');
  await button('דיווח נתוני משחק').click();
  await button('הוספת שער').click();
  await button('הוספת שער').click();
  await button('הפחתת שער').click();
  await page.getByLabel('הצלות', { exact: true }).fill('10');
  await page.getByLabel('ניצחונות', { exact: true }).fill('0');
  await button('שמירת דיווח').click();
  await page.locator('.yfp-report-form').waitFor({state:'hidden'});
  assert.deepEqual(await writes(), [['g5',0,{ goals: 1, assists: 0, saves: 10, wins: 0 }]]);
  assert.equal(await page.getByText('ממתין לאישור', { exact:true }).count(), 2);
  assert.deepEqual(await totals(), ['3','2','7','4']);
});

test('validate all counters, preserve edits on error, and disable repeat submission while saving', async () => {
  await render([game(1, { report })]);
  await button('עריכת דיווח').click();
  assert.equal(await goals().inputValue(), '3');
  for (const bad of ['','-2','100','2.5','1e1']) {
    await goals().fill(bad);
    await button('שמירת דיווח').click();
    assert.ok(await page.getByRole('alert').isVisible());
    assert.deepEqual(await writes(), []);
  }
  await goals().fill('99');
  assert.equal(await button('הוספת שער').isDisabled(), true);
  await page.evaluate(() => { window.failure = true; });
  await button('שמירת דיווח').click();
  assert.match(await page.getByRole('alert').innerText(), /נכשלה/);
  assert.equal(await goals().inputValue(), '99');
  await page.evaluate(() => { window.failure = false; window.pause = true; });
  await button('שמירת דיווח').click();
  await page.waitForFunction(() => !!window.resume);
  assert.equal(await page.locator('.yfp-report-form :enabled:is(button,input)').count(), 0);
  await page.evaluate(() => resume());
  await button('עריכת דיווח').waitFor();
  const expected = ['g1',2,{ ...sample, goals: 99 }];
  assert.deepEqual(await writes(), [expected, expected]);
});

test('manager can check, correct and confirm a report once, including an older entry', async () => {
  await render([game(1, { report: { ...report, approved: false } }),
    ...[2,3,4,5,6].map(n => game(n, { report }))], true);
  assert.deepEqual(await totals(), ['15','10','35','20']);
  await button(/הצגת כל המשחקים/).click();
  await button('בדיקת דיווח').click();
  await page.getByLabel('ניצחונות', { exact:true }).fill('0');
  await button('אישור הדיווח').click();
  await page.locator('.yfp-report-form').waitFor({state:'hidden'});
  assert.deepEqual(await writes(), [['g1',2,{ ...sample, wins:0 }]]);
  assert.deepEqual(await totals(), ['18','12','42','20']);
  assert.equal(await button('עריכת דיווח').count(), 6);
  const draft = new URL(await page.getByRole('link').getAttribute('href')).searchParams.get('text');
  assert.match(draft, /הדירוג המשוקלל/);
  assert.doesNotMatch(draft, /שערים|הצלות|בישולים|ניצחונות/);
});

test('a scoreless appearance counts as a report, no-op edits leave it approved, and the cap is explained', async () => {
  await render([game(1, { report:{ goals:0, assists:0, saves:0, wins:0, approved:true, revision:1 } })]);
  assert.deepEqual(await totals(), ['0','0','0','0']);
  const info = page.locator('.yfp-bonus');
  assert.match(await info.innerText(), /0\.10/);
  await info.locator('summary').click();
  for (const token of ['0.02','0.005','0.01','מאושרים']) assert.ok((await info.innerText()).includes(token));
  await button('עריכת דיווח').click();
  assert.equal(await button('שמירת דיווח').isDisabled(), true);
  await button('הוספת ניצחון').click();
  assert.equal(await button('שמירת דיווח').isEnabled(), true);
  await button('הפחתת ניצחון').click();
  assert.equal(await button('שמירת דיווח').isDisabled(), true);
  assert.deepEqual(await writes(), []);
  await render([game(1, { report })]);
  await button('ביטול').click();
  await render([game(1, { report:{ ...report,approved:false } })],true);
  await button('בדיקת דיווח').click();
  assert.equal(await button('אישור הדיווח').isEnabled(), true);
});

test('refresh and profile changes cannot apply obsolete edits to another revision or different player', async () => {
  await render([game(1, { report })]);
  await button('עריכת דיווח').click();
  await goals().fill('7');
  await render([game(1, { report:{...report,goals:5,revision:3} })]);
  await page.getByRole('alert').waitFor();
  assert.ok(await button('שמירת דיווח').isDisabled());
  await button('ביטול').click();
  await button('עריכת דיווח').click();
  assert.equal(await goals().inputValue(), '5');
  await page.keyboard.press('Escape');
  assert.ok(await button('עריכת דיווח').evaluate(el => el === document.activeElement));
  await button('עריכת דיווח').click();
  await render([game(1)], false, 'two');
  assert.equal(await page.locator('.yfp-report-form').count(), 0);
  assert.deepEqual(await writes(), []);
});

test('match controls fit, use independent touch targets and preserve keyboard access on mobile and desktop', async () => {
  await render([game(1), game(2, { report })]);
  await button('דיווח נתוני משחק').click();
  for (const width of [320,360,390,490,640,1100]) {
    await page.setViewportSize({width,height:720});
    assert.deepEqual(await page.evaluate(() => {
      const bad = [...document.querySelectorAll('main button,main input,main .yfp-metrics dt,main .yfp-metrics dd')]
        .filter(el => el.scrollWidth > el.clientWidth + 1 || (el.matches('input,button') &&
          (el.offsetHeight < 44 || el.offsetWidth < 44)));
      return [document.documentElement.scrollWidth <= innerWidth,bad.map(el => el.outerHTML.slice(0,120))];
    }), [true,[]]);
  }
});

const windowFor = (n, now, changes = {}) => game(n, {
  report_opens_at: '2026-01-0' + n + 'T18:00:00Z',
  report_closes_at: '2026-01-0' + (n + 1) + 'T20:00:00Z',
  report_server_now: now, can_report: false, ...changes
});

test('expiry keeps approved totals and pending history, with manager review and correction still available', async () => {
  const now = '2026-01-03T20:00:00Z';
  const past = [
    windowFor(1, now, { report }),
    windowFor(2, now, { report: { ...report, approved: false } }),
    windowFor(3, now, { state: 'absent', report }),
    windowFor(4, now, { state: 'registered', started: false })
  ];
  await render(past);
  assert.equal(await page.locator('.yfp-report-edit').count(), 0);
  assert.equal(await page.locator('.yfp-totals button').count(), 0);
  assert.deepEqual(await totals(), ['3','2','7','4']);
  assert.equal(await page.locator('.yfp-report .yfp-metrics').count(), 2);
  assert.equal(await page.getByText('ממתין לאישור', { exact: true }).count(), 1);
  assert.equal(await page.getByText('דיווח מאושר', { exact: true }).count(), 1);
  assert.doesNotMatch(await page.locator('main').innerText(), /4\.72|אישור הדיווח/);
  await render(past, true);
  assert.equal(await page.locator('.yfp-report-edit').count(), 2);
  await button('בדיקת דיווח').click();
  await button('אישור הדיווח').click();
  await page.locator('.yfp-report-form').waitFor({state:'hidden'});
  assert.deepEqual(await totals(), ['6','4','14','8']);
  assert.equal(await button('עריכת דיווח').count(), 2);
});

test('a confirmed substitute can report until the Israeli deadline and only that game is editable', async () => {
  const now = '2026-01-03T08:00:00Z';
  await render([
    windowFor(1, now, { report }),
    windowFor(2, now, { place: 1, can_report: true }),
    windowFor(3, now, { state: 'waiting', place: 2 })
  ]);
  assert.match(await page.locator('.yfp-totals').innerText(), /24 שעות מסיום המשחק/);
  assert.match(await page.locator('.yfp-totals').innerText(), /המנהל/);
  assert.deepEqual(await totals(), ['3','2','7','4']);
  assert.equal(await page.locator('.yfp-report-edit').count(), 1);
  assert.equal(await page.locator('time[datetime="2026-01-03T20:00:00Z"]').count(), 1);
  assert.match(await page.locator('time[datetime="2026-01-03T20:00:00Z"]').innerText(), /22:00/);
  await button('דיווח נתוני משחק').click();
  await button('הוספת שער').click();
  await page.getByLabel('ניצחונות', { exact: true }).fill('0');
  await button('שמירת דיווח').click();
  await button('עריכת דיווח').waitFor();
  assert.deepEqual(await writes(), [['g2',0,{goals:1,assists:0,saves:0,wins:0}]]);
  assert.deepEqual(await totals(), ['3','2','7','4']);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test('approved team minimum replaces wins in history and totals while editing preserves the original', async () => {
  await render([game(1, { report, team_no: 1, team_wins: 0 }),
    game(2, { report: { ...report, approved: false }, team_no: 2, team_wins: 1 })]);
  assert.deepEqual(await totals(), ['3','2','7','1']);
  const approved = page.locator('.yfp-report').filter({ hasText: 'דיווח מאושר' });
  assert.deepEqual(await approved.locator('dd').allTextContents(), ['3','2','7','0']);
  assert.match(await approved.innerText(), /בדיווח המקורי.*4.*לקבוצה.*0/);
  await approved.getByRole('button', { name:'עריכת דיווח' }).click();
  assert.equal(await page.getByLabel('ניצחונות', { exact:true }).inputValue(), '4');
  await goals().fill('5');
  await button('שמירת דיווח').click();
  assert.deepEqual(await writes(), [['g1',2,{ ...sample, goals:5 }]]);
});

test('team wins count once with no personal report, with a pending report and after approval', async () => {
  const match = game(1, { team_no: 3, team_wins: 3, place: 2 });
  await render([match, game(2, { state:'absent', team_wins: 6 }), game(3, { team_no:null, team_wins:null })]);
  assert.deepEqual(await totals(), ['—','—','—','3']);
  assert.equal(await page.locator('.yfp-report .yfp-metrics').count(), 1);
  assert.deepEqual(await page.locator('.yfp-report dd').allTextContents(), ['—','—','—','3']);
  assert.match(await page.locator('.yfp-totals').innerText(), /דיווחים אישיים שאושרו · 0/);
  assert.deepEqual(await writes(), []);
  await render([match]);
  await button('דיווח נתוני משחק').click();
  await goals().fill('2');
  await page.getByLabel('ניצחונות', { exact:true }).fill('4');
  await button('שמירת דיווח').click();
  await button('עריכת דיווח').waitFor();
  assert.deepEqual(await writes(), [['g1',0,{goals:2,assists:0,saves:0,wins:4}]]);
  assert.deepEqual(await totals(), ['—','—','—','3']);
  assert.match(await page.locator('.yfp-report').innerText(), /ממתין לאישור/);
  await render([{ ...match, report }]);
  assert.deepEqual(await totals(), ['3','2','7','3']);
  await render([{ ...match, team_wins:0, can_report:false }]);
  assert.deepEqual(await totals(), ['—','—','—','0']);
  assert.equal(await page.locator('.yfp-report-edit').count(), 0);
  await render([{ ...match, team_wins:null }]);
  assert.deepEqual(await totals(), ['—','—','—','—']);
});

test('a missing wins value cannot silently zero the team, and unassigned players must wait for approval', async () => {
  await render([game(1, { team_no: null, place: 2 })]);
  await button('דיווח נתוני משחק').click();
  const wins = page.getByLabel('ניצחונות', { exact:true });
  assert.equal(await wins.inputValue(), '');
  await button('שמירת דיווח').click();
  assert.match(await page.getByRole('alert').innerText(), /ניצחונות/);
  assert.deepEqual(await writes(), []);
  await wins.fill('0');
  await button('שמירת דיווח').click();
  assert.deepEqual(await writes(), [['g1',0,{ goals:0,assists:0,saves:0,wins:0 }]]);
  await render([game(1, { team_no: null, report:{ ...report, approved:false } })], true);
  assert.equal(await page.locator('.yfp-report-edit').count(), 0);
  assert.match(await page.locator('.yfp-report').innerText(), /לבחור קבוצה/);
  await render([game(1, { team_no: 2, report:{ ...report, approved:false } })], true);
  assert.equal(await button('בדיקת דיווח').count(), 1);
});

test('a valid first report records attendance only on save and stays pending, including a playing substitute', async () => {
  for (const state of ['registered','waiting']) {
    const g = windowFor(1,'2026-01-01T18:05:00Z',{ state, place:state==='waiting'?1:0, can_report:true });
    await render([g], false, state);
    const section = page.locator('.yfp-open-reports');
    assert.match(await section.innerText(), /הדיווח יסמן|נוכחות.*אוטומטית/);
    assert.ok(await section.evaluate(el=>el.getBoundingClientRect().top < innerHeight));
    await button('דיווח נתוני משחק').click();
    await button('ביטול').click();
    assert.deepEqual(await page.locator('.yfp-counts strong').allTextContents(),['0','0','0']);
    await button('דיווח נתוני משחק').click();
    await page.getByLabel('ניצחונות', {exact:true}).fill('0');
    await button('שמירת דיווח').click();
    await button('עריכת דיווח').waitFor();
    assert.deepEqual(await page.locator('.yfp-counts strong').allTextContents(),['1','0','0']);
    assert.match(await section.innerText(), /ממתין לאישור/);
    assert.deepEqual(await totals(), ['—','—','—','—']);
  }
});

test('an unmarked player can resubmit a pending report unchanged to restore attendance', async () => {
  await render([game(2,{ state:'registered', report:{...report,approved:false} })]);
  await button('עריכת דיווח').click();
  assert.ok(await button('שמירת דיווח').isEnabled());
  await button('שמירת דיווח').click();
  assert.deepEqual(await writes(),[['g2',2,sample]]);
});

test('a denied report or explicit absence cannot be bypassed and a manager cannot auto-mark a player', async () => {
  const states=['absent','declined','cancelled','registered','waiting','present'];
  await render(states.map(state=>windowFor(1,'2026-01-01T18:05:00Z',
    {state,game_id:state,can_report:['absent','declined','cancelled'].includes(state)})));
  assert.equal(await page.locator('.yfp-report-edit').count(),0);
  await render([game(1,{state:'registered'}),game(2,{state:'waiting'})],true);
  assert.equal(await page.locator('.yfp-report-edit').count(),0);
});

test('a profile already open before kickoff rechecks eligibility at server kickoff on a misconfigured phone', async () => {
  await page.clock.pauseAt(new Date('2035-01-11T10:00:00Z'));
  await page.evaluate(g=>{
    const root=ReactDOM.createRoot(document.querySelector('main').appendChild(document.createElement('aside')));
    const start=Date.now();
    const db={rpc:async name=>{
      if(name!=='league_profile') throw Error(name);
      const elapsed=Date.now()-start,started=elapsed>=1000;
      const game={...g,started,can_report:started,
        report_server_now:new Date(Date.parse(g.report_server_now)+elapsed).toISOString()};
      return {data:{id:'kickoff',full_name:'שחקן בדיקה',status:'approved',history:[game]}};
    }};
    ReactDOM.flushSync(()=>root.render(React.createElement(LeagueProfilePanel,{db,id:'kickoff'})));
    window.unmountPanel=()=>{root.unmount();document.querySelector('aside').remove();};
  },windowFor(1,'2026-01-01T17:59:59Z',{state:'registered'}));
  try {
    await page.locator('aside .yfp-next').waitFor();
    await page.clock.runFor(999);
    assert.equal(await page.locator('aside .yfp-report-edit').count(),0);
    await page.clock.runFor(1);
    await page.locator('aside .yfp-report-edit').waitFor();
    assert.equal(await page.locator('aside .yfp-next').count(),0);
  } finally { await page.evaluate(()=>unmountPanel()); }
});

test('a two-hour game stays editable from kickoff until 24 hours after its end', async () => {
  await page.clock.pauseAt(new Date('2035-01-12T10:00:00Z'));
  await render([windowFor(1, '2026-01-01T18:00:00Z', { report, can_report:true })]);
  const editor = page.locator('.yfp-report-edit');
  await editor.waitFor();
  await editor.evaluate(el => el.click());
  await goals().waitFor();
  await page.clock.fastForward(26*60*60*1000-1);
  assert.equal(await page.locator('.yfp-report-form').count(), 1);
  await page.clock.runFor(1);
  await page.locator('.yfp-report-form').waitFor({state:'hidden'});
  assert.equal(await editor.count(), 0);
  assert.match(await page.locator('.yfp-report').innerText(), /הדיווח נסגר/);
  assert.deepEqual(await totals(), ['3','2','7','4']);
  assert.deepEqual(await writes(), []);
});
