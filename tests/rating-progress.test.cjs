// Local React 18/Playwright tests. No live accounts, network or real registrations.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const file = name => path.resolve(__dirname, '..', name);
const errors = [];
let browser, page;

before(async () => {
  assert.ok(fs.existsSync(file('rating-progress.js')), 'Missing administrator rating progress component');
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 320, height: 680 } });
  page.setDefaultTimeout(2200);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.abort());
  await page.clock.install({ time: new Date('2026-12-20T08:00:00Z') });
  const base = fs.readFileSync(file('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.setContent('<html lang="he" dir="rtl"><meta charset="utf-8">' + base +
    '<main style="max-width:680px;padding:16px;margin:auto"></main></html>');
  for (const lib of ['react', 'react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js') });
  }
  await page.addStyleTag({ path: file('rating-progress.css') });
  await page.addScriptTag({ path: file('rating-progress.js') });
  await page.evaluate(() => {
    const root = ReactDOM.createRoot(document.querySelector('main'));
    const db = { rpc: async (...args) => {
      calls.push(args);
      return typeof response === 'function' ? response() : response;
    } };
    window.small = [
      { id: 'a', full_name: 'אמיר', rated_ids: ['b', 'b', 'c', 'a', 'admin', 'unapproved'], phone: '0545557788', rating: 4.57 },
      { id: 'b', full_name: 'באסם', rated_ids: ['a', 'c', 'd'] },
      { id: 'c', full_name: 'גדי', rated_ids: [] },
      { id: 'd', full_name: 'דני', rated_ids: null }
    ];
    window.unmount = () => ReactDOM.flushSync(() => root.render(null));
    window.start = data => {
      unmount();
      window.calls = [];
      window.response = { data, error: null };
      ReactDOM.flushSync(() => root.render(React.createElement(LeagueRatingProgress, { db })));
    };
    window.fullLeague = () => Array.from({ length: 42 }, (_, i) => ({
      id: 'p' + (i + 1), full_name: 'שחקן ' + (i + 1),
      rated_ids: i ? [] : ['p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9']
    }));
  });
});

beforeEach(async () => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.evaluate(() => start(small));
  await page.getByRole('searchbox').waitFor();
});
after(async () => {
  await browser?.close();
  assert.deepEqual(errors, []);
});

const button = name => page.getByRole('button', { name });
const calls = () => page.evaluate(() => window.calls);
const details = () => page.locator('main button[aria-expanded=true] + div');
const rows = () => page.locator('main button[aria-expanded]');
const fits = async () => assert.ok(await page.evaluate(() =>
  document.documentElement.scrollWidth <= innerWidth &&
  [...document.querySelectorAll('main button')].every(el => el.scrollWidth <= el.clientWidth + 1)));

test('given ratings count only unique approved peers and disclose neither scores nor contact details', async () => {
  assert.deepEqual(await calls(), [['admin_rating_progress']]);
  assert.equal(await rows().count(), 4);
  assert.match(await button(/דירגו את כולם/).innerText(), /1/);
  assert.match(await button(/דירגו חלק/).innerText(), /1/);
  assert.match(await button(/טרם דירגו/).innerText(), /2/);
  const amir = button(/אמיר/);
  assert.match(await amir.innerText(), /2\/3/);
  assert.match(await amir.innerText(), /נותר.*1/);
  await amir.click();
  const text = await details().innerText();
  assert.match(text, /טרם דירג[\s\S]*דני[\s\S]*כבר דירג[\s\S]*באסם[\s\S]*גדי/);
  assert.doesNotMatch(text, /אמיר|admin|unapproved/);
  assert.doesNotMatch(await page.locator('main').innerHTML(), /0545557788|4\.57/);
  await fits();
});

test('received ratings reverse the relationship and list missing voters with clear direction', async () => {
  await button('דירוגים שקיבלו').click();
  assert.match(await button(/אמיר/).innerText(), /1\/3/);
  assert.match(await button(/גדי/).innerText(), /2\/3/);
  await button(/אמיר/).click();
  const text = await details().innerText();
  assert.match(text, /טרם דירגו אותו[\s\S]*גדי[\s\S]*דני[\s\S]*כבר דירגו אותו[\s\S]*באסם/);
  assert.doesNotMatch(text, /אמיר/);
  assert.equal((await calls()).length, 1);
  await fits();
});

test('status filters and search combine without changing totals or exposing unrelated names', async () => {
  await button(/טרם דירגו/).click();
  assert.equal(await rows().count(), 2);
  const search = page.getByRole('searchbox');
  await search.fill('  דני ');
  assert.equal(await rows().count(), 1);
  assert.match(await rows().innerText(), /דני/);
  assert.match(await button(/טרם דירגו/).innerText(), /2/);
  await search.fill('אמיר');
  assert.equal(await rows().count(), 0);
  await button(/הכול/).click();
  assert.equal(await rows().count(), 1);
  assert.match(await rows().innerText(), /אמיר/);
});

test('42 players fit mobile and desktop, with all 41 peers listed exactly once', async () => {
  await page.evaluate(() => start(fullLeague()));
  const first = button(/שחקן 1\b/);
  await first.click();
  assert.match(await first.innerText(), /8\/41/);
  assert.match(await first.innerText(), /33/);
  const names = await details().locator('li').allInnerTexts();
  assert.equal(names.length, 41);
  assert.equal(new Set(names).size, 41);
  assert.ok(!names.includes('שחקן 1') && names.includes('שחקן 42'));
  for (const width of [320, 280, 980]) {
    await page.setViewportSize({ width, height: 740 });
    await fits();
  }
});

test('zero and one eligible player never show a division by zero or a false completion', async () => {
  await page.evaluate(() => start([]));
  await page.getByText(/אין שחקנים מאושרים/).waitFor();
  await page.evaluate(() => start([small[0]]));
  await page.getByText(/לפחות שני שחקנים/).waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(), /0\/0|NaN|100%/);
  assert.equal(await rows().count(), 0);
});

test('only visible pages refresh on the timer or focus and unmount stops polling', async () => {
  await page.clock.fastForward(45100);
  assert.equal((await calls()).length, 2);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    window.dispatchEvent(new Event('focus'));
  });
  await page.clock.fastForward(45100);
  assert.equal((await calls()).length, 2);
  await page.evaluate(() => {
    delete document.hidden;
    window.dispatchEvent(new Event('focus'));
  });
  assert.equal((await calls()).length, 3);
  await page.evaluate(() => { unmount(); window.dispatchEvent(new Event('focus')); });
  await page.clock.fastForward(45100);
  assert.equal((await calls()).length, 3);
});

test('manual refresh handles failure privately, retries and ignores late responses after remount', async () => {
  await page.evaluate(() => { window.response = { error: { message: 'private backend error' } }; });
  await button(/רענון/).click();
  await page.getByRole('alert').waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(), /private backend error/);
  await page.evaluate(() => { window.response = { data: small }; });
  await button(/רענון/).click();
  await button(/אמיר/).waitFor();
  await page.evaluate(() => { window.response = () => new Promise(resolve => { window.finish = resolve; }); });
  await button(/רענון/).click();
  await page.evaluate(() => { start([]); window.finish({ data: small }); });
  await page.getByText(/אין שחקנים מאושרים/).waitFor();
  assert.equal(await rows().count(), 0);
});

test('refresh keeps the current search, direction and details while counting new peer votes', async () => {
  await button('דירוגים שקיבלו').click();
  await page.getByRole('searchbox').fill('אמיר');
  await button(/אמיר/).click();
  assert.match(await button(/אמיר/).innerText(), /1\/3/);
  await page.evaluate(() => {
    window.response = { data: small.map(p => p.id === 'c' ? { ...p, rated_ids: ['a'] } : p) };
  });
  await button(/רענון/).click();
  assert.equal(await rows().count(), 1);
  assert.equal(await page.getByRole('searchbox').inputValue(), 'אמיר');
  assert.equal(await button('דירוגים שקיבלו').getAttribute('aria-pressed'), 'true');
  assert.match(await button(/אמיר/).innerText(), /2\/3/);
  assert.match(await details().innerText(), /טרם דירגו אותו[\s\S]*דני[\s\S]*כבר דירגו אותו[\s\S]*באסם[\s\S]*גדי/);
});
