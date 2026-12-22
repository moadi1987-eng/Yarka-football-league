// Fake the device and the manager RPCs. No prompts, real pushes or outside requests.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const file = name => path.join(__dirname, '..', name);
const endpoint = 'https://push.example.test/private-browser';
const errors = [];
const button = () => page.getByRole('button', { name: 'הפעלת התראות ובדיקה במכשיר הזה', exact: true });
const calls = () => page.evaluate(() => window.calls);
const text = () => page.locator('section.ypt').innerText();
let browser, page;

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 320, height: 650 }, timezoneId: 'America/Los_Angeles' });
  page.setDefaultTimeout(3000);
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', route => route.abort());
  await page.clock.install({ time: new Date('2026-12-22T07:00:00Z') });
  const base = fs.readFileSync(file('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.setContent('<!doctype html><html dir="rtl" lang="he"><meta charset="utf-8">' + base +
    '<div class="yfa-layer" style="top:50px"><article class="yfa-panel" style="--yfa-left:12px">' +
    '<main class="yfa-content"></main></article></div></html>');
  for (const lib of ['react', 'react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js') });
  }
  for (const name of ['admin-alerts.css', 'push-test.css']) await page.addStyleTag({ path: file(name) });
  await page.addScriptTag({ path: file('push-test.js') });
  await page.evaluate(endpoint => {
    const root = ReactDOM.createRoot(document.querySelector('main'));
    Object.defineProperty(document, 'hidden', { get: () => !!state.hidden });
    Object.defineProperty(navigator, 'serviceWorker', { value: {
      async getRegistration(scope) {
        calls.push(['device', scope]);
        return { pushManager: { getSubscription: async () => state.device ? { endpoint } : null } };
      }
    } });
    const db = { async rpc(name, args) {
      calls.push([name, args]);
      if (name === state.failure) return { error: { message: 'private error ' + endpoint } };
      if (name === 'admin_device_test_status' && state.holdRead)
        await new Promise(resolve => { state.finishRead = resolve; });
      if (name === 'admin_device_test') state.result = 'scheduled';
      if (name !== 'admin_device_test_status' && name !== 'admin_device_test') throw Error('unknown');
      return { data: state.result ? { id: 'sample', state: state.result, due_at: '2026-12-22T07:00:20Z' } : null };
    } };
    window.LeaguePush = { async prepareTest(client) {
      calls.push(['prepare', client === db, !!state.direct]);
      if (state.delay) await new Promise(resolve => { state.resume = resolve; });
      if (state.permission !== 'on') return { state: state.permission };
      state.device = true;
      return { state: 'on', endpoint };
    } };
    window.render = (show = true) => ReactDOM.flushSync(() => root.render(show ?
      React.createElement(LeaguePushTest, { db, onEnabled: () => calls.push(['enabled']) }) : null));
  }, endpoint);
});
beforeEach(() => page.evaluate(() => {
  render(false);
  window.calls = [];
  window.state = { permission: 'on' };
}));
after(async () => { await browser?.close(); assert.deepEqual(errors, []); });

test('a manager without a subscription sees help and a manual action, without any RPC or browser prompt', async () => {
  await page.evaluate(() => render());
  await page.getByText('לא קיבלתם התראה באנדרואיד?').click();
  assert.match(await text(), /Chrome/);
  assert.match(await text(), /20 עד 80/);
  assert.deepEqual(await calls(), [['device', '/']]);
  assert.ok(await button().isEnabled());
  assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth));
});

test('one click prepares synchronously, schedules this device only and displays a Jerusalem time range', async () => {
  await page.evaluate(() => { state.delay = true; render(); });
  await page.waitForFunction(() => !document.querySelector('.ypt button').disabled);
  await button().evaluate(node => {
    state.direct = true; node.click(); node.click(); state.direct = false;
    window.dispatchEvent(new Event('focus'));
  });
  assert.ok(await button().isDisabled());
  await page.evaluate(() => state.resume());
  await page.getByText('אפשר לסגור את האתר עכשיו').waitFor();
  assert.deepEqual(await calls(), [['device', '/'], ['prepare', true, true], ['enabled'],
    ['admin_device_test', { p_endpoint: endpoint }]]);
  assert.match(await text(), /09:00:20.*09:01:20/);
  assert.doesNotMatch(await text(), /private-browser/);
  assert.equal(await button().count(), 0);
});

test('returning to the bell reads the existing test and polls only while visible and pending', async () => {
  await page.evaluate(() => { Object.assign(state, { device: true, result: 'sending' }); render(); });
  await page.getByText('התראת הבדיקה נשלחת').waitFor();
  assert.deepEqual(await calls(), [['device', '/'], ['admin_device_test_status', { p_endpoint: endpoint }]]);
  await page.evaluate(() => { state.result = 'accepted'; });
  await page.clock.fastForward(8200);
  await page.getByText('שירות ההתראות קיבל את הבקשה').waitFor();
  assert.doesNotMatch(await text(), /אישר את הצגת/);
  const count = (await calls()).length;
  await page.evaluate(() => { state.hidden = true; state.result = 'shown'; });
  await page.clock.fastForward(16000);
  assert.equal((await calls()).length, count);
  await page.evaluate(() => { state.hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
  await page.getByText('הדפדפן אישר את הצגת ההתראה').waitFor();
  const complete = (await calls()).length;
  await page.clock.fastForward(18000);
  assert.equal((await calls()).length, complete);
  assert.ok(await button().isEnabled());
  assert.ok((await calls()).every(([name]) => name === 'device' || name === 'admin_device_test_status'));
});

test('slow pending reads are not overlapped or superseded by focus or the next timer tick', async () => {
  await page.evaluate(() => { state.device = true; state.result = 'scheduled'; render(); });
  await page.getByText('אפשר לסגור את האתר עכשיו').waitFor();
  await page.evaluate(() => { state.holdRead = true; window.dispatchEvent(new Event('focus')); });
  await page.waitForFunction(() => !!state.finishRead);
  await page.clock.fastForward(8500);
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); state.result = 'shown'; state.finishRead(); });
  await page.getByText('הדפדפן אישר את הצגת ההתראה').waitFor();
  assert.equal((await calls()).filter(([name]) => name === 'admin_device_test_status').length, 2);
});

test('closed bell stops reading and ignores an unfinished permission prompt', async () => {
  await page.evaluate(() => { state.device = true; state.result = 'scheduled'; render(); });
  await page.getByText('אפשר לסגור את האתר עכשיו').waitFor();
  await page.evaluate(() => { render(false); calls.length = 0; window.dispatchEvent(new Event('focus')); });
  await page.clock.fastForward(18000);
  assert.deepEqual(await calls(), []);
  await page.evaluate(() => { state.delay = true; state.result = null; render(); });
  await button().click();
  await page.evaluate(() => { render(false); state.resume(); });
  assert.ok(!(await calls()).some(([name]) => name === 'enabled' || name === 'admin_device_test'));
});

test('permission, browser and worker preparation errors never trigger a test', async () => {
  for (const [permission, message] of [['denied', /חוסם/], ['install', /Safari/], ['off', /הרשאה/],
    ['unsupported', /לא תומך/], ['worker', /עדיין לא מוכן/], ['error', /הפעלת ההתראות נכשלה/]]) {
    await page.evaluate(permission => { render(false); state.permission = permission; render(); }, permission);
    await button().click();
    await page.locator('.ypt-warning').waitFor();
    assert.match(await text(), message);
  }
  assert.ok((await calls()).every(([name]) => name === 'device' || name === 'prepare'));
});

test('status explains display errors, expiration and send failure separately without claiming delivery', async () => {
  for (const [result, message] of [['blocked', /לא הצליח להציג/], ['expired', /לא התקבל אישור/], ['failed', /שליחת הבדיקה נכשלה/]]) {
    await page.evaluate(result => { render(false); Object.assign(state, { device: true, result }); render(); }, result);
    await page.locator('.ypt-result').waitFor();
    assert.match(await text(), message);
    assert.doesNotMatch(await text(), /אישר את הצגת/);
    assert.ok(await button().isEnabled());
  }
});

test('a scheduling failure does not expose the endpoint or report a scheduled test', async () => {
  await page.evaluate(() => { state.failure = 'admin_device_test'; render(); });
  await button().click();
  await page.locator('.ypt-warning').waitFor();
  assert.match(await text(), /לא הצלחנו לוודא/);
  assert.doesNotMatch(await text(), /private|אפשר לסגור/);
  assert.equal((await calls()).filter(([name]) => name === 'admin_device_test').length, 1);
});
