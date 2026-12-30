// Isolated React 18 browser checks. Network, service workers and native notifications are unnecessary.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const file = name => path.resolve(__dirname, '..', name);
const errors = [];
let browser, page;

before(async () => {
  assert.ok(fs.existsSync(file('admin-alerts-ui.js')), 'Missing admin alerts component');
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 320, height: 620 }, timezoneId: 'America/Los_Angeles' });
  page.setDefaultTimeout(2200);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.abort());
  await page.clock.install({ time: new Date('2026-12-20T08:00:00Z') });
  const base = fs.readFileSync(file('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.setContent('<html lang="he" dir="rtl"><meta charset="utf-8">' + base +
    '<header style="overflow:hidden;transform:translateZ(0);padding:12px;display:flex;justify-content:space-between">' +
    '<strong>ירכא ליג</strong><div id="alerts"></div></header>' +
    '<button id="outside" style="position:absolute;top:12px;right:8px">ניהול</button></html>');
  for (const lib of ['react', 'react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js') });
  }
  await page.addStyleTag({ path: file('admin-alerts.css') });
  await page.addScriptTag({ path: file('admin-alerts-ui.js') });
  await page.evaluate(() => {
    const root = ReactDOM.createRoot(document.querySelector('#alerts'));
    window.events = [
      { id: 'b', title: 'שחקן חדש נרשם', body: 'בקשה חדשה מחכה לאישור', created_at: '2026-12-19T23:10:00Z', read: false },
      { id: 'a', title: 'הזמנה חדשה למגרש', body: 'יום רביעי בשעה 20:00', created_at: '2026-12-19T17:00:00Z', read: true }
    ];
    window.render = (options = {}) => {
      const record = action => (...args) => calls.push(args.length ? [action, args.length] : action);
      ReactDOM.flushSync(() => root.render(options === null ? null : React.createElement(LeagueAlertsUI, {
        items: events, latest: null, pushState: 'off', onReadAll: record('read-all'), onRetry: record('retry'),
        onOpen: item => { calls.push(['open', item.id]); render(); },
        onDismiss: (...args) => { record('dismiss')(...args); render(); },
        onTogglePush: record('toggle'), ...options
      })));
    };
  });
});

beforeEach(async () => {
  await page.setViewportSize({ width: 320, height: 620 });
  await page.mouse.move(0, 0);
  await page.evaluate(() => { window.calls = []; render(null); render(); });
});
after(async () => {
  await browser?.close();
  assert.deepEqual(errors, []);
});

const bell = () => page.getByRole('button', { name: /התראות מנהלים/ });
const panel = () => page.getByRole('dialog', { name: 'התראות אחרונות' });
const button = name => page.getByRole('button', { name });
const calls = () => page.evaluate(() => window.calls);

test('the unread badge, Israel time, open and mark-all actions use the supplied items', async () => {
  assert.equal(await bell().innerText(), '1');
  assert.equal(await bell().getAttribute('aria-expanded'), 'false');
  await bell().click();
  assert.equal(await bell().getAttribute('aria-expanded'), 'true');
  assert.equal(await panel().count(), 1);
  assert.deepEqual(await panel().locator('time').allInnerTexts().then(rows => rows.map(s => s.slice(-5))),
    ['01:10', '19:00']);
  assert.deepEqual(await calls(), []);
  await button(/הכול כנקרא/).click();
  assert.deepEqual(await calls(), ['read-all']);
  await page.evaluate(() => render({ items: events.map(event => ({ ...event, read: true })) }));
  assert.equal(await bell().innerText(), '');
  await button(/הזמנה חדשה למגרש/).click();
  assert.deepEqual(await calls(), ['read-all', ['open', 'a']]);
  assert.equal(await panel().count(), 0);
});

test('Escape restores focus and tapping outside does not mark an alert read', async () => {
  await bell().focus();
  await page.keyboard.press('Enter');
  assert.ok(await panel().evaluate(el => el.contains(document.activeElement)));
  await page.keyboard.press('Escape');
  assert.equal(await panel().count(), 0);
  assert.ok(await bell().evaluate(el => el === document.activeElement));
  await bell().click();
  await page.locator('#outside').click();
  assert.equal(await panel().count(), 0);
  assert.deepEqual(await calls(), []);
});

test('events get ten seconds each, independent of parent rerenders and earlier timers', async () => {
  await page.evaluate(() => render({ latest: events[0] }));
  assert.match(await page.getByRole('status').innerText(), /שחקן חדש נרשם/);
  await page.clock.fastForward(6500);
  await page.evaluate(() => render({ latest: events[1] }));
  await page.clock.fastForward(6000);
  assert.match(await page.getByRole('status').innerText(), /הזמנה חדשה למגרש/);
  await page.evaluate(() => render({ latest: { ...events[1] } }));
  await page.clock.fastForward(3000);
  assert.deepEqual(await calls(), []);
  await page.clock.fastForward(1200);
  assert.deepEqual(await calls(), ['dismiss']);
  assert.equal(await page.getByRole('status').count(), 0);
});

test('the in-page toast allows opening, closing, or using the rest of the page', async () => {
  await page.evaluate(() => render({ latest: events[0] }));
  await page.locator('#outside').click();
  assert.deepEqual(await calls(), []);
  await button('פתיחת ההתראה').click();
  assert.deepEqual(await calls(), [['open', 'b']]);
  await page.evaluate(() => render({ latest: events[1] }));
  await button('סגירת ההתראה').click();
  await page.clock.fastForward(12000);
  assert.deepEqual(await calls(), [['open', 'b'], 'dismiss']);
});

test('push is opt-in and each permission state gives an appropriate action or instructions', async () => {
  await bell().click();
  for (const [state, label] of [['off', /הפעלת התראות/], ['on', /כיבוי התראות/], ['error', /ניסיון נוסף/]]) {
    await page.evaluate(pushState => render({ pushState }), state);
    await button(label).click();
  }
  for (const [state, message] of [['busy', /מעדכ/], ['denied', /הגדרות/], ['unsupported', /תומך/], ['install', /מסך הבית/]]) {
    await page.evaluate(pushState => render({ pushState }), state);
    assert.match(await panel().innerText(), message);
    assert.equal(await button(/הפעלת התראות|כיבוי התראות/).count(), 0);
  }
  assert.deepEqual(await calls(), ['toggle', 'toggle', 'toggle']);
});

test('empty, loading and error states keep the panel usable without exposing backend messages', async () => {
  await page.evaluate(() => render({ items: [], loading: true }));
  await bell().click();
  assert.match(await panel().innerText(), /טוען/);
  await page.evaluate(() => render({ items: [], error: 'private backend error' }));
  assert.doesNotMatch(await panel().innerText(), /private backend error/);
  await button(/טעינה מחדש/).click();
  assert.deepEqual(await calls(), ['retry']);
  await page.evaluate(() => render({ items: [] }));
  assert.match(await panel().innerText(), /אין.*התראות/);
});

test('long content and a large queue fit a narrow screen alongside a new alert', async () => {
  await page.evaluate(() => {
    const items = Array.from({ length: 102 }, (_, i) => ({ ...events[0], id: i, body: 'א'.repeat(90) }));
    render({ items, latest: items[0] });
  });
  assert.equal(await bell().innerText(), '99+');
  await bell().click();
  for (const [width, height] of [[320, 620], [280, 500], [920, 650]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const box = await panel().boundingBox();
    const toast = await page.getByRole('status').boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y + box.height <= toast.y);
    assert.ok(toast.x >= 0 && toast.x + toast.width <= width && toast.y + toast.height <= height);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
});

test('the focused toast stays available for keyboard users and unmount cancels the timer', async () => {
  await page.evaluate(() => render({ latest: events[0] }));
  await button('פתיחת ההתראה').focus();
  await page.clock.fastForward(12000);
  assert.deepEqual(await calls(), []);
  await page.keyboard.press('Escape');
  assert.deepEqual(await calls(), ['dismiss']);
  await page.evaluate(() => { render({ latest: events[1] }); render(null); });
  await page.clock.fastForward(11000);
  assert.deepEqual(await calls(), ['dismiss']);
});

test('a hidden tab removes in-app details until it is visible again', async () => {
  await page.evaluate(() => render({ latest: events[0] }));
  await bell().click();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await panel().waitFor({ state: 'detached' });
  assert.doesNotMatch(await page.locator('body').innerText(), /שחקן חדש נרשם|לאישור/);
  await page.clock.fastForward(11000);
  assert.deepEqual(await calls(), []);
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.getByRole('status').waitFor();
  assert.equal(await panel().count(), 0);
  assert.match(await page.getByRole('status').innerText(), /שחקן חדש נרשם/);
});

test('switching clubs clears the private inbox immediately and preserves separate seen lists', async () => {
  await page.addScriptTag({ path: file('admin-alerts.js') });
  await page.evaluate(() => {
    render(null);
    const root = ReactDOM.createRoot(document.querySelector('header').appendChild(document.createElement('div')));
    let current = 1;
    const store = new Map();
    Object.defineProperty(window,'localStorage',{ configurable:true, value:{
      getItem:key=>store.get(key), setItem:(key,value)=>store.set(key,value)
    }});
    window.LeagueClub = { current:()=>({id:current}) };
    window.LeaguePush = { status:async ()=>'off' };
    const db = {
      channel:()=>({
        on(event,{filter}) { calls.push(filter); return this; },
        subscribe() { return this; }
      }),
      removeChannel() {},
      rpc:()=>new Promise(resolve=>{
        const id = String(current);
        window.respond = () => resolve({data:[{id,name:'private-'+id,kind:'member'}]});
      })
    };
    window.switchInbox = id => {
      current = id;
      ReactDOM.flushSync(()=>root.render(id ? React.createElement(LeagueAdminAlerts,{db,userId:'manager'}) : null));
    };
    switchInbox(1);
    respond();
  });
  await page.getByText('private-1', {exact:true}).waitFor();
  await page.evaluate(()=>switchInbox(2));
  assert.equal(await bell().innerText(),'');
  assert.equal(await page.getByRole('status').count(),0);
  await page.evaluate(()=>respond());
  await page.getByText('private-2', {exact:true}).waitFor();
  await page.evaluate(()=>{switchInbox(1); respond();});
  await bell().getByText('1').waitFor();
  assert.equal(await page.getByRole('status').count(),0);
  await bell().click();
  assert.match(await panel().innerText(),/private-1/);
  assert.doesNotMatch(await panel().innerText(),/private-2/);
  assert.deepEqual(await calls(),['club_id=eq.1','club_id=eq.2','club_id=eq.1']);
  await page.evaluate(()=>{switchInbox(null);delete window.localStorage;});
});
