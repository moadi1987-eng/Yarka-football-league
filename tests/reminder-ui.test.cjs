// Exercise the real GameCard, anonymous reminder and push client without native notifications or network.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const local = name => path.resolve(__dirname, '..', name);
const gameId = '11111111-1111-4111-8111-111111111111';
const endpoint = 'https://push.example.test/device';
const errors = [];
let browser, page;

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 320, height: 650 } });
  page.setDefaultTimeout(2200);
  page.on('pageerror', error => errors.push(error.message));
  const base = fs.readFileSync(local('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><html dir="rtl" lang="he"><meta charset="utf-8">' + base +
      '<main style="padding:16px" id="root"></main></html>' }));
  await page.goto('https://league.example/');
  for (const name of ['react', 'react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(name)), 'umd', name + '.production.min.js') });
  }
  for (const name of ['schedule.js', 'admin-push.js', 'match-ui.js']) await page.addScriptTag({ path: local(name) });
  for (const name of ['match-ui.css', 'league.css']) await page.addStyleTag({ path: local(name) });
  await page.evaluate(({ gameId, endpoint }) => {
    const root = ReactDOM.createRoot(document.getElementById('root'));
    const { GameCard } = LeagueMatchUI({ formatGameDate: d => d });
    const game = { id: gameId, game_date: '2099-01-15', status: 'open', start_time: '19:00', opens_at: '2099-01-14T08:00:00Z' };
    const json = { endpoint, keys: { p256dh: 'sample', auth: 'sample' } };
    const sub = { endpoint, toJSON: () => json, async unsubscribe() { calls.push(['unsubscribe']); state.sub = false; return true; } };
    const registration = { pushManager: {
      async getSubscription() { return state.sub ? sub : null; },
      async subscribe(options) {
        calls.push(['subscribe', options.userVisibleOnly, options.applicationServerKey.length]);
        state.sub = true;
        return sub;
      }
    } };
    Object.defineProperty(navigator, 'serviceWorker', { value: {
      async getRegistration() { return state.sub ? registration : undefined; },
      async register(path, options) { calls.push(['register', path, options.scope]); return registration; },
      ready: Promise.resolve(registration)
    } });
    window.Notification = {
      get permission() { return state.permission; },
      async requestPermission() { calls.push(['prompt']); return state.permission = state.answer; }
    };
    window.PushManager = function () {};
    window.db = { async rpc(name, args) {
      calls.push([name, args]);
      if (state.fail === name) return { error: { message: 'private failure' } };
      if (name === 'league_reminder_key') return { data: btoa('\x04' + 'x'.repeat(64)).replace(/=$/, '') };
      if (name === 'admin_push_unsubscribe') { state.admin = false; return { data: true }; }
      if (name === 'league_reminders_active') return { data: state.games.size > 0 };
      if (name === 'league_reminder_enabled') return { data: state.games.has(args.p_game) };
      if (name === 'league_reminder_subscribe') state.games.add(args.p_game);
      else if (name === 'league_reminder_cancel') state.games.delete(args.p_game);
      else throw Error('Unexpected RPC');
      return { data: true };
    } };
    window.render = (override = {}, card = false) => {
      const item = { ...game, ...override };
      const element = card ? React.createElement(GameCard, { game: item, reminderDb: db, roster: [] })
        : window.LeagueReminder && React.createElement(LeagueReminder, { game: item, db });
      ReactDOM.flushSync(() => root.render(override && element));
    };
    window.reset = () => {
      render(null);
      window.state = { games: new Set(), admin: false, permission: 'default', answer: 'granted', sub: false };
      window.calls = [];
      Object.defineProperty(navigator, 'userAgent', { value: 'Desktop', configurable: true });
    };
  }, { gameId, endpoint });
});
beforeEach(() => page.evaluate(() => reset()));
after(async () => {
  await browser?.close();
  assert.deepEqual(errors, []);
});

const enroll = () => page.getByRole('button', { name: 'תזכורת לפתיחת ההרשמה' });
const cancel = () => page.getByRole('button', { name: 'ביטול התזכורת' });
const calls = () => page.evaluate(() => window.calls);

test('a logged-out visitor can opt in explicitly, reload the same choice on the game card and cancel just that game', async () => {
  await page.evaluate(() => render());
  await enroll().waitFor();
  assert.deepEqual(await calls(), []);
  await enroll().click();
  await cancel().waitFor();
  assert.deepEqual(await calls(), [
    ['prompt'], ['league_reminder_key', undefined], ['register', '/admin-push-sw.js', '/'], ['subscribe', true, 65],
    ['league_reminder_subscribe', { p_game: gameId, p_subscription: { endpoint, keys: { p256dh: 'sample', auth: 'sample' } } }]
  ]);
  await page.evaluate(() => { state.admin = true; state.games.add('other'); render({}, true); });
  await cancel().waitFor();
  assert.deepEqual((await calls()).at(-1), ['league_reminder_enabled', { p_game: gameId, p_endpoint: endpoint }]);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await cancel().click();
  await enroll().waitFor();
  assert.deepEqual((await calls()).at(-1), ['league_reminder_cancel', { p_game: gameId, p_endpoint: endpoint }]);
  assert.deepEqual(await page.evaluate(() => [state.admin, state.sub, ...state.games]), [true, true, 'other']);
});

test('closed, cancelled, paused, unscheduled and already open games never prompt or offer a reminder', async () => {
  await page.evaluate(() => render({}, true));
  await enroll().waitFor();
  for (const props of [{ status: 'closed' }, { cancelled: true }, { series_paused: true },
    { opens_at: null }, { opens_at: '2020-01-02T00:00:00Z' }, { game_date: '2020-01-03' },
    { opens_at: '2099-01-15T17:00:00Z' }]) {
    await page.evaluate(p => render(p, true), props);
    assert.equal(await enroll().count(), 0);
  }
  assert.deepEqual(await calls(), []);
});

test('a failed status check retries read-only and an approaching opening removes the standalone control', async () => {
  await page.evaluate(() => {
    Object.assign(state, { permission: 'granted', sub: true, fail: 'league_reminder_enabled' });
    render();
  });
  await page.getByRole('alert').waitFor();
  await page.evaluate(() => { state.fail = null; });
  await page.getByRole('button', { name: 'ניסיון חוזר' }).click();
  await enroll().waitFor();
  assert.deepEqual((await calls()).map(([name]) => name), ['league_reminder_enabled', 'league_reminder_enabled']);
  await page.evaluate(() => render({ opens_at: new Date(Date.now() + 450).toISOString() }));
  await enroll().waitFor({ state: 'detached' });
  assert.ok(!(await calls()).some(([name]) => name === 'prompt'));
});

test('a shared push endpoint survives manager logout and permission revocation is reflected on focus', async () => {
  await page.evaluate(() => { Object.assign(state, { permission: 'granted', sub: true, admin: true }); render(); });
  await enroll().click();
  await cancel().waitFor();
  assert.equal(await page.evaluate(() => LeaguePush.disconnect(db)), 'off');
  assert.deepEqual(await page.evaluate(() => [state.admin, state.sub, ...state.games]), [false, true, gameId]);
  assert.ok(!(await calls()).some(([name]) => ['prompt', 'subscribe', 'unsubscribe'].includes(name)));
  await page.evaluate(() => { state.permission = 'denied'; window.dispatchEvent(new Event('focus')); });
  await page.getByText(/חסומ/).waitFor();
  assert.equal(await cancel().count(), 0);
  await page.evaluate(() => { state.permission = 'granted'; state.games.clear(); window.dispatchEvent(new Event('focus')); });
  await enroll().waitFor();
});

test('iPhone install guidance and blocked notifications make no subscription requests', async () => {
  await page.evaluate(() => { Object.defineProperty(navigator, 'userAgent', { value: 'iPhone', configurable: true }); render(); });
  await page.getByText(/הוספה למסך הבית/).waitFor();
  assert.equal(await enroll().count(), 0);
  await page.evaluate(() => { reset(); state.answer = 'denied'; render(); });
  await enroll().click();
  await page.getByText(/חסומ/).waitFor();
  assert.deepEqual(await calls(), [['prompt']]);
});

test('failed saves and cancellations keep the last confirmed state and offer a safe retry', async () => {
  await page.evaluate(() => { state.fail = 'league_reminder_subscribe'; render(); });
  await enroll().click();
  const error = page.getByRole('alert');
  assert.doesNotMatch(await error.innerText(), /private/);
  assert.equal(await cancel().count(), 0);
  await page.evaluate(() => { state.fail = null; });
  await enroll().click();
  await cancel().waitFor();
  await page.evaluate(() => { state.fail = 'league_reminder_cancel'; });
  await cancel().click();
  assert.doesNotMatch(await error.innerText(), /private/);
  assert.equal(await enroll().count(), 0);
  await page.evaluate(() => { state.fail = null; });
  await cancel().click();
  await enroll().waitFor();
  assert.equal(await error.count(), 0);
});
