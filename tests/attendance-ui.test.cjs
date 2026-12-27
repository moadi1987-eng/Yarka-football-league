// React 18 and Playwright. Only the Supabase RPC boundary is simulated.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const local = name => path.resolve(__dirname, '..', name);
const errors = [];
let browser, page;

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 320, height: 680 }, timezoneId: 'America/Los_Angeles' });
  page.setDefaultTimeout(2500);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.abort());
  const base = fs.readFileSync(local('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.setContent('<!doctype html><html dir="rtl" lang="he">' + base +
    '<main id="demo" style="padding:16px"></main></html>');
  for (const name of ['react', 'react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(name)), 'umd', name + '.production.min.js') });
  }
  for (const name of ['schedule.js', 'balance.js', 'match-ui.js']) await page.addScriptTag({ path: local(name) });
  for (const name of ['match-ui.css', 'league.css']) await page.addStyleTag({ path: local(name) });
  await page.evaluate(() => {
    const root = ReactDOM.createRoot(document.querySelector('#demo'));
    const { GameCard } = LeagueMatchUI({ formatGameDate: d => d });
    const game = { id: 'a1', game_date: '2026-12-23', start_time: '20:00:00', end_time: '22:00:00', status: 'closed' };
    const db = { async rpc(name, args) {
      calls.push([name, args]);
      if (window.nextResponse) {
        const response = nextResponse;
        window.nextResponse = null;
        return response;
      }
      if (name === 'admin_game_attendance') return { data: structuredClone(list), error: null };
      if (name === 'admin_mark_roster_present') {
        const rows = list.filter(p => !p.bench && !p.attendance);
        if (JSON.stringify(rows.map(p => p.id)) !== JSON.stringify(args.p_expected))
          return { data: null, error: { code: '40001', message: 'private-roster-state' } };
        for (const p of rows) p.attendance = 'present';
        return { data: { marked: rows.length }, error: null };
      }
      if (name === 'admin_set_attendance') {
        list.find(p => p.id === args.p_player).attendance = args.p_status;
        return { data: { ok: true }, error: null };
      }
      throw Error('Unexpected RPC');
    } };
    window.render = (props = {}) => ReactDOM.flushSync(() => root.render(props && React.createElement(GameCard, {
      now: Date.parse('2026-12-23T18:00:00Z'), isAdmin: true, attendanceDb: db,
      onOpenPlayer: id => { window.opened = id; }, roster: list.filter(p => !p.bench), waitlist: list.filter(p => p.bench),
      ...props, game: { ...game, ...props.game }
    })));
  });
});

beforeEach(() => page.evaluate(() => {
  render(null);
  window.list = [
    { id: 'p1', full_name: 'נועם', bench: false, attendance: null },
    { id: 'p2', full_name: 'שחקן עם שם ארוך במיוחד', bench: false, attendance: 'absent' },
    { id: 'p3', full_name: 'יוסף', bench: true, attendance: null }
  ];
  window.calls = [];
  window.nextResponse = null;
  window.opened = null;
}));
after(async () => {
  await browser?.close();
  assert.deepEqual(errors, []);
});

const toggle = () => page.getByRole('button', { name: 'סימון נוכחות' });
const row = name => page.getByRole('group', { name, exact: true });
const choice = (player, name) => row(player).getByRole('button', { name, exact: true });
const calls = () => page.evaluate(() => window.calls);
const retry = () => page.getByRole('button', { name: 'ניסיון חוזר' });
const bulk = () => page.getByRole('button', { name: 'סמן שכולם הגיעו', exact: true });

test('the match invitation retains its game title alongside the league name', async () => {
  await page.evaluate(() => render({ now: Date.parse('2026-12-23T16:00:00Z'), game: { title: 'קטרגל וחברים', status: 'open' } }));
  const link = await page.locator('.yfm-admin a').getAttribute('href');
  const invitation = new URL(link).searchParams.get('text');
  assert.match(invitation, /ירכא ליג/);
  assert.match(invitation, /⚽ \*קטרגל וחברים\*/);
});

test('only managers can open attendance, lazily from kickoff in Israel even on a closed game', async () => {
  await page.evaluate(() => render({ isAdmin: false }));
  assert.equal(await bulk().count(), 0);
  assert.doesNotMatch(await page.locator('article').innerText(), /נוכחות/);
  await page.evaluate(() => render({ now: Date.parse('2026-12-23T17:59:59Z') }));
  assert.equal(await bulk().count(), 0);
  assert.equal(await toggle().count(), 0);
  assert.match(await page.locator('article').innerText(), /נוכחות.*תחילת המשחק/);
  await page.evaluate(() => render());
  assert.equal(await toggle().getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await calls(), []);
  await toggle().click();
  await row('נועם').waitFor();
  assert.match(await page.locator('.yfm-attendance-body').innerText(), /הגיע.*24 שעות מסיום המשחק/);
  assert.deepEqual(await calls(), [['admin_game_attendance', { p_game: 'a1' }]]);
  await row('נועם').getByRole('button', { name: /נועם/ }).click();
  assert.equal(await page.evaluate(() => opened), 'p1');
  await page.evaluate(() => render({ isAdmin: false }));
  assert.equal(await row('נועם').count(), 0);
  assert.doesNotMatch(await page.locator('article').innerText(), /נוכחות|לא הגיע/);
});

test('past games persist each change and count marked starters separately from waitlist arrivals', async () => {
  await page.evaluate(() => render({ isPast: true }));
  await toggle().click();
  const progress = page.getByRole('status').filter({ hasText: /סומנו/ });
  assert.match(await progress.innerText(), /סומנו 1 מתוך 2.*הגיעו 0/s);
  assert.equal(await choice('נועם', 'ללא סימון').getAttribute('aria-pressed'), 'true');
  assert.equal(await choice('יוסף', 'לא הגיע').count(), 0);
  for (const [name, status] of [['הגיע', 'present'], ['לא הגיע', 'absent'], ['ללא סימון', null]]) {
    await choice('נועם', name).click();
    assert.deepEqual((await calls()).at(-1), ['admin_set_attendance', { p_game: 'a1', p_player: 'p1', p_status: status }]);
    assert.equal(await choice('נועם', name).getAttribute('aria-pressed'), 'true');
    assert.match(await progress.innerText(), status ? /סומנו 2 מתוך 2/ : /סומנו 1 מתוך 2/);
  }
  await choice('יוסף', 'הגיע').click();
  assert.match(await progress.innerText(), /סומנו 1 מתוך 2.*הגיעו 1/s);
  await toggle().click();
  await toggle().click();
  assert.equal(await choice('יוסף', 'הגיע').getAttribute('aria-pressed'), 'true');
  await choice('יוסף', 'ללא סימון').click();
  assert.deepEqual((await calls()).at(-1), ['admin_set_attendance', { p_game: 'a1', p_player: 'p3', p_status: null }]);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll('[role=group] button')].every(b => b.clientHeight >= 42 && b.scrollWidth <= b.clientWidth)));
});

test('bulk check-in marks only remaining starters in queue order and keeps each mark editable', async () => {
  await page.evaluate(() => {
    list.unshift({id:'p9',full_name:'מוחמד',bench:false,attendance:null},
      {id:'p5',full_name:'ראמי',bench:false,attendance:'present'});
    list.push({id:'p6',full_name:'זיד',bench:true,attendance:'present'});
    render({isPast:true});
  });
  await toggle().click();
  await bulk().waitFor();
  assert.match(await page.locator('.yfm-bulk').innerText(), /טרם סומנו \(2\)/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await bulk().click();
  assert.deepEqual(await calls(), [
    ['admin_game_attendance', {p_game:'a1'}],
    ['admin_mark_roster_present', {p_game:'a1',p_expected:['p9','p1']}]
  ]);
  assert.equal(await bulk().count(), 0);
  const progress = page.getByRole('status').filter({hasText:/סומנו/});
  assert.match(await progress.innerText(), /סומנו 4 מתוך 4.*הגיעו 4/s);
  for (const name of ['מוחמד','נועם','ראמי','זיד'])
    assert.equal(await choice(name,'הגיע').getAttribute('aria-pressed'), 'true');
  assert.equal(await choice('שחקן עם שם ארוך במיוחד','לא הגיע').getAttribute('aria-pressed'), 'true');
  assert.equal(await choice('יוסף','ללא סימון').getAttribute('aria-pressed'), 'true');
  await choice('נועם','לא הגיע').click();
  assert.deepEqual((await calls()).at(-1), ['admin_set_attendance',{p_game:'a1',p_player:'p1',p_status:'absent'}]);
  assert.match(await progress.innerText(), /סומנו 4 מתוך 4.*הגיעו 3/s);
  assert.equal(await bulk().count(), 0);
  await choice('מוחמד','ללא סימון').click();
  await bulk().click();
  assert.deepEqual((await calls()).at(-1), ['admin_mark_roster_present',{p_game:'a1',p_expected:['p9']}]);
  assert.equal(await choice('נועם','לא הגיע').getAttribute('aria-pressed'), 'true');
});

test('a stale bulk request reloads the server marks and never claims the absent player arrived', async () => {
  await page.evaluate(() => render());
  await toggle().click();
  await bulk().waitFor();
  await page.evaluate(() => { list[0].attendance = 'absent'; });
  await bulk().click();
  const alert = page.getByRole('alert');
  assert.match(await alert.innerText(), /הרשימה השתנתה/);
  assert.doesNotMatch(await alert.innerText(), /private-roster-state/);
  assert.deepEqual(await calls(), [
    ['admin_game_attendance', {p_game:'a1'}],
    ['admin_mark_roster_present', {p_game:'a1',p_expected:['p1']}],
    ['admin_game_attendance', {p_game:'a1'}]
  ]);
  assert.equal(await choice('נועם','לא הגיע').getAttribute('aria-pressed'), 'true');
  assert.match(await page.locator('.yfm-attendance-count').innerText(), /הגיעו 0/);
  assert.equal(await bulk().count(), 0);
});

test('the focused attendance pane waits for the exact write count and refreshes after a partial response', async () => {
  await page.evaluate(() => {
    window.recorded = window.refreshed = 0;
    render({pane:'attendance',attendanceRows:structuredClone(list),onRecorded:()=>recorded++,refresh:()=>refreshed++});
    window.nextResponse = new Promise(resolve => { window.finish = resolve; });
  });
  await bulk().click();
  assert.ok(await choice('נועם','לא הגיע').isDisabled());
  assert.equal(await choice('נועם','ללא סימון').getAttribute('aria-pressed'), 'true');
  assert.match(await page.locator('.yfm-attendance-count').innerText(), /הגיעו 0/);
  await page.evaluate(() => finish({data:{marked:0},error:null}));
  await page.getByRole('alert').waitFor();
  assert.deepEqual(await page.evaluate(() => [recorded,refreshed]), [0,1]);
  assert.equal(await choice('נועם','ללא סימון').getAttribute('aria-pressed'), 'true');
  await bulk().click();
  assert.deepEqual(await page.evaluate(() => [recorded,refreshed]), [1,1]);
  assert.equal(await choice('נועם','הגיע').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByRole('alert').count(), 0);
});

test('failed loads and saves can be retried without a false success or disclosure of server errors', async () => {
  await page.evaluate(() => { window.nextResponse = { data: null, error: { message: 'private-error' } }; render(); });
  await toggle().click();
  assert.doesNotMatch(await page.getByRole('alert').innerText(), /private-error/);
  await retry().click();
  await page.evaluate(() => { window.nextResponse = { data: { ok: false }, error: null }; });
  await choice('נועם', 'הגיע').click();
  await row('נועם').getByRole('alert').waitFor();
  assert.equal(await choice('נועם', 'ללא סימון').getAttribute('aria-pressed'), 'true');
  await retry().click();
  assert.equal(await choice('נועם', 'הגיע').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByRole('alert').count(), 0);
  assert.deepEqual((await calls()).at(-1), ['admin_set_attendance', { p_game: 'a1', p_player: 'p1', p_status: 'present' }]);
});

test('pending saves lock only the affected row and cannot overwrite another player on completion', async () => {
  await page.evaluate(() => render());
  await toggle().click();
  await row('נועם').waitFor();
  await page.evaluate(() => { window.nextResponse = new Promise(resolve => { window.finish = resolve; }); });
  await choice('נועם', 'הגיע').click();
  assert.ok(await choice('נועם', 'לא הגיע').isDisabled());
  assert.ok(await bulk().isDisabled());
  await choice('יוסף', 'הגיע').click();
  await page.evaluate(() => finish({ data: { ok: true }, error: null }));
  await page.getByRole('status').filter({ hasText: /הגיעו 2/ }).waitFor();
  assert.equal(await choice('נועם', 'הגיע').getAttribute('aria-pressed'), 'true');
  assert.equal(await choice('יוסף', 'הגיע').getAttribute('aria-pressed'), 'true');
});
