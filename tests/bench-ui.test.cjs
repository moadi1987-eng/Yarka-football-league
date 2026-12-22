// Real match cards, synthetic Supabase responses and device permissions. No external messaging.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const file = name => path.join(__dirname, '..', name);
const errors = [];
const button = name => page.getByRole('button', { name, exact: true });
const panel = () => page.getByRole('region', { name: 'אישורי הגעה מהספסל' });
const calls = () => page.evaluate(() => window.calls);
let browser, page;

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 320, height: 650 }, timezoneId: 'America/Los_Angeles' });
  page.setDefaultTimeout(3000);
  page.on('pageerror', err => errors.push(err.message));
  const base = fs.readFileSync(file('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.route('**/*', r => r.fulfill({ contentType: 'text/html', body:
    '<!doctype html><html dir="rtl" lang="he"><meta charset="utf-8">' + base +
    '<body style="background:#0c0c0b"><main style="padding:16px"></main></body></html>' }));
  await page.clock.install({ time: new Date('2026-12-21T10:00:00Z') });
  await page.goto('https://league.example/');
  for (const lib of ['react', 'react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js') });
  }
  for (const name of ['schedule.js', 'bench.js', 'match-ui.js']) await page.addScriptTag({ path: file(name) });
  for (const name of ['match-ui.css', 'bench.css', 'league.css']) await page.addStyleTag({ path: file(name) });
  await page.evaluate(() => {
    const root = ReactDOM.createRoot(document.querySelector('main'));
    const { GameCard } = window.LeagueMatchUI({ formatGameDate: () => 'יום רביעי · 23/12' });
    const game = { id: 'g1', game_date: '2026-12-23', status: 'closed', start_time: '20:00:00', end_time: '22:00:00',
      field: 'סינטטי', max_players: 3 };
    const me = { id: 'me', full_name: 'שם שחקן לבדיקה' };
    const other = { id: 'other', full_name: 'שחקן אחר' };
    const db = { async rpc(name, args) {
      calls.push([name, args]);
      if (state.fail) return { error: { message: 'private error' } };
      if (name === 'admin_game_promotions') return { data: structuredClone(state.rows) };
      if (name === 'league_my_promotion') return { data: structuredClone(state.promotion) };
      if (name === 'league_answer_promotion') {
        if (state.checkedIn) return { error: { message: 'כבר סומנה נוכחות. יש לפנות למנהל' } };
        if (state.delay) await new Promise(resolve => { state.resume = resolve; });
        return { data: args.p_promotion === state.promotion?.id };
      }
      throw Error('unknown RPC');
    } };
    window.LeaguePush = {
      async benchStatus(db, game, phone) { calls.push(['status', game, phone]); return state.push; },
      async toggleBench(db, game, phone, status) {
        calls.push(['toggle', game, phone, status]);
        window.dispatchEvent(new Event('focus'));
        return state.push = status === 'on' ? 'off' : 'on';
      }
    };
    window.render = (mode, options = {}) => {
      const manager = mode === 'manager';
      const waiting = mode === 'waiting';
      const defaults = { game, me, isAdmin: manager, roster: waiting ? [other] : [other, me],
        waitlist: waiting ? [me] : [], reminderDb: db, attendanceDb: manager && db,
        playerPhone: '0500000000', onPromotionAnswer: answer => calls.push(['refresh', answer]) };
      ReactDOM.flushSync(() => root.render(mode ? React.createElement(GameCard, { ...defaults, ...options }) : null));
    };
  });
});
beforeEach(() => page.evaluate(() => {
  render(null);
  window.state = { push: 'off', promotion: { id: 'p1', confirmed: false }, rows: [] };
  window.calls = [];
}));
after(async () => {
  await browser?.close();
  assert.deepEqual(errors, []);
});

test('bench push is opt-in per player and game, with cancellation and permission help', async () => {
  await page.evaluate(() => render('waiting'));
  const enable = button('עדכנו אותי כשיתפנה מקום');
  await enable.waitFor();
  assert.deepEqual(await calls(), [['status', 'g1', '0500000000']]);
  await enable.click();
  await button('ביטול ההתראה').click();
  await enable.waitFor();
  assert.deepEqual((await calls()).slice(1), [['toggle', 'g1', '0500000000', 'off'], ['toggle', 'g1', '0500000000', 'on']]);
  await page.evaluate(() => { state.push = 'denied'; window.dispatchEvent(new Event('focus')); });
  await page.getByText(/ההתראות חסומות/).waitFor();
  assert.equal(await enable.count(), 0);
  await page.evaluate(() => render('waiting', { isPast: true }));
  assert.equal(await page.locator('.yfb-notice').count(), 0);
});

test('a returning subscriber sees the existing setting without a new prompt or automatic answer', async () => {
  await page.evaluate(() => { state.push = 'on'; render('waiting'); });
  await button('ביטול ההתראה').waitFor();
  await page.evaluate(() => { state.promotion.confirmed = true; render('roster'); });
  await page.getByText(/אישרת הגעה אחרי/).waitFor();
  assert.deepEqual((await calls()).map(([name]) => name), ['status', 'league_my_promotion']);
  assert.equal(await button('אישור הגעה').count(), 0);
});

test('promotion after registration closes replaces the generic response and confirms exactly once', async () => {
  await page.evaluate(() => { state.delay = true; render('waiting'); });
  await button('עדכנו אותי כשיתפנה מקום').waitFor();
  await page.evaluate(() => render('roster'));
  await button('אישור הגעה').waitFor();
  assert.equal(await page.locator('.yfm-answer, .yfb-notice').count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await button('אישור הגעה').evaluate(node => { node.click(); node.click(); });
  await page.waitForFunction(() => !!state.resume);
  assert.ok(await button('ויתור על המקום').isDisabled());
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); state.resume(); });
  await page.getByText(/אישרת הגעה אחרי/).waitFor();
  assert.deepEqual((await calls()).slice(1), [
    ['league_my_promotion', { p_game: 'g1', p_phone: '0500000000' }],
    ['league_answer_promotion', { p_game: 'g1', p_phone: '0500000000', p_promotion: 'p1', p_accept: true }],
    ['refresh', true]
  ]);
});

test('declining after kickoff requires confirmation and refreshes the parent', async () => {
  await page.evaluate(() => render('roster', { now: Date.parse('2026-12-23T18:05:00Z') }));
  await page.getByText(/המשחק כבר התחיל/).waitFor();
  page.once('dialog', d => d.dismiss());
  await button('ויתור על המקום').click();
  assert.equal((await calls()).length, 1);
  page.once('dialog', d => d.accept());
  await button('ויתור על המקום').click();
  await page.getByText(/ההרשמה שלך בוטלה/).waitFor();
  assert.deepEqual((await calls()).slice(1), [
    ['league_answer_promotion', { p_game: 'g1', p_phone: '0500000000', p_promotion: 'p1', p_accept: false }],
    ['refresh', false]
  ]);
});

test('a player already checked in gets an actionable message if attempting to decline', async () => {
  await page.evaluate(() => { state.checkedIn = true; render('roster'); });
  page.once('dialog', d => d.accept());
  await button('ויתור על המקום').click();
  await page.getByText(/המנהל כבר סימן/).waitFor();
  assert.equal(await button('ויתור על המקום').count(), 0);
  assert.equal((await calls()).at(-1)[0], 'league_answer_promotion');
});

test('a stale offer cannot confirm a later invitation, retries read-only and respects a change of identity', async () => {
  await page.evaluate(() => render('roster'));
  await button('אישור הגעה').waitFor();
  await page.evaluate(() => { state.promotion.id = 'p2'; });
  await button('אישור הגעה').click();
  await page.getByRole('alert').waitFor();
  assert.equal(await button('אישור הגעה').count(), 0);
  await button('בדיקה חוזרת').click();
  await button('אישור הגעה').waitFor();
  await page.evaluate(() => { state.promotion = null; render('roster', { playerPhone: '0500000001' }); });
  await page.getByText(/נרשמת למשחק/).waitFor();
  assert.equal(await button('אישור הגעה').count(), 0);
  assert.equal((await calls()).at(-1)[1].p_phone, '0500000001');
  assert.equal((await calls()).filter(([name]) => name === 'league_answer_promotion').length, 1);
  assert.ok(!(await calls()).some(([name]) => name === 'refresh'));
});

test('manager sees unconfirmed first with a targeted WhatsApp draft and no private scores', async () => {
  await page.evaluate(() => {
    state.rows = [
      { id: 'p1', player_id: 'other', full_name: 'שחקן אחר', confirmed: true },
      { id: 'p2', player_id: 'me', full_name: 'שם ארוך מאוד לבדיקת התצוגה במסך צר', phone: '+972 50-000-0000',
        confirmed: false, age: 39, rating: 3.99 }
    ];
    render('manager', { promotionAlert: true });
  });
  await panel().waitFor();
  assert.match(await panel().innerText(), /ממתינים לאישור אחד/);
  assert.match(await panel().locator('li').first().innerText(), /שם ארוך/);
  assert.equal(await panel().getByRole('link').count(), 1);
  const url = new URL(await panel().getByRole('link').getAttribute('href'));
  assert.equal(url.hostname, 'api.whatsapp.com');
  assert.equal(url.searchParams.get('phone'), '972500000000');
  const message = url.searchParams.get('text');
  for (const part of ['שם ארוך', 'יום רביעי', '23/12', '20:00', '22:00', 'סינטטי', 'לאשר הגעה', 'לוותר', 'https://league.example/?game=g1']) {
    assert.ok(message.includes(part), part);
  }
  assert.doesNotMatch(message, /טלפון|שחקן אחר|3\.99|39|0500000000|p2|דירוג/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.evaluate(() => { state.rows[1].confirmed = true; });
  await page.clock.fastForward(31000);
  await panel().getByText('כולם אישרו הגעה').waitFor();
  assert.equal(await panel().getByRole('link').count(), 0);
  assert.ok((await calls()).every(([name]) => name === 'admin_game_promotions'));
});

test('invalid numbers, missing promotions and failed refreshes cannot leave a stale WhatsApp action', async () => {
  await page.evaluate(() => {
    state.rows = [{ id: 'p3', full_name: 'שם לדוגמה', phone: '050-1', confirmed: false }];
    render('manager', { promotionAlert: true });
  });
  await page.getByText(/מספר נייד ישראלי/).waitFor();
  assert.equal(await panel().getByRole('link').count(), 0);
  await page.evaluate(() => { state.rows[0].phone = '500000000'; window.dispatchEvent(new Event('focus')); });
  await panel().getByRole('link').waitFor();
  assert.equal(new URL(await panel().getByRole('link').getAttribute('href')).searchParams.get('phone'), '972500000000');
  await page.evaluate(() => { state.fail = true; window.dispatchEvent(new Event('focus')); });
  await page.getByRole('alert').waitFor();
  assert.equal(await panel().count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /private error/);
  await page.evaluate(() => { state.fail = false; state.rows = []; render('manager', { roster: [], promotionAlert: true }); });
  await page.getByText(/אין כרגע שחקנים/).waitFor();
  assert.equal(await panel().count(), 0);
});
