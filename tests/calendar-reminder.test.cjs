// Real React components and Chromium downloads. The page has no network or device access.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const file = name => path.resolve(__dirname, '..', name);
const gameId = '11111111-1111-4111-8111-111111111111';
const origin = 'https://league.example';
const errors = [];
let browser, page;

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 320, height: 680 }, timezoneId: 'America/Los_Angeles' });
  page.setDefaultTimeout(2500);
  page.on('pageerror', error => errors.push(error.message));
  const base = fs.readFileSync(file('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.route('**/*', route => {
    if (route.request().isNavigationRequest() && new URL(route.request().url()).origin === origin)
      return route.fulfill({ contentType: 'text/html', body:
        '<!doctype html><html dir="rtl" lang="he"><meta charset="utf-8">' + base +
        '<main style="padding:16px" id="root"></main></html>' });
    if (!route.request().url().startsWith(origin + '/')) errors.push('Unexpected remote request');
    return route.abort();
  });
  await page.goto(origin + '/?phone=private&token=secret#profile');
  for (const lib of ['react', 'react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js') });
  }
  for (const name of ['schedule.js', 'match-ui.js']) await page.addScriptTag({ path: file(name) });
  for (const name of ['match-ui.css', 'league.css']) await page.addStyleTag({ path: file(name) });
  await page.evaluate(id => {
    const root = ReactDOM.createRoot(document.getElementById('root'));
    const ui = LeagueMatchUI({ formatGameDate: d => d });
    const fixture = { id, game_date: '2027-01-08', status: 'open', start_time: '20:30:00',
      opens_at: '2027-01-07T12:00:00+02:00', roster: [{ name: 'PRIVATE' }], phone: 'SECRET' };
    const db = { rpc() { throw Error('Calendar should be local'); } };
    const h = React.createElement;
    window.render = (mode = 'anonymous', patch = {}, now = Date.parse('2026-12-20T00:00:00Z')) => {
      const game = { ...fixture, ...patch };
      let element = null;
      if (mode === 'anonymous') element = h(LeagueReminder, { db, game, now });
      if (mode === 'player') element = h(ui.GameCard, { reminderDb: db, game, now, me: { id: 'p1' }, roster: [] });
      if (mode === 'share') {
        const text = ui.invitation(game, true, false);
        element = h(ui.Share, { text, label: 'שיתוף בוואטסאפ', preview: true });
      }
      ReactDOM.flushSync(() => root.render(element));
    };
  }, gameId);
});
beforeEach(() => page.evaluate(() => {
  render(null);
  window.LeaguePush = { status: async () => 'unsupported' };
}));
after(async () => {
  await browser?.close();
  assert.deepEqual(errors, []);
});

test('the manager can reuse the game invitation outside the card with the same public deep link', async () => {
  await page.evaluate(() => render('share'));
  const link = await page.getByRole('link', { name: 'שיתוף בוואטסאפ' }).getAttribute('href');
  const text = new URL(link).searchParams.get('text');
  assert.match(text, /פתיחת ההרשמה/);
  assert.ok(text.endsWith(origin + '/?game=' + gameId + '&invite=1'));
  assert.doesNotMatch(text, /PRIVATE|SECRET|phone|token/);
});

const add = () => page.getByRole('button', { name: 'הוספה ליומן בטלפון' });
const google = () => page.getByRole('link', { name: /Google/ });
async function calendar() {
  assert.equal(await add().count(), 1, 'missing calendar action');
  const [download] = await Promise.all([page.waitForEvent('download'), add().click()]);
  assert.match(download.suggestedFilename(), /\.ics$/);
  const raw = fs.readFileSync(await download.path());
  await download.delete();
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  assert.match(text, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/);
  assert.match(text, /END:VEVENT\r\nEND:VCALENDAR\r\n$/);
  for (const line of text.split('\r\n')) {
    assert.doesNotMatch(line, /[\r\n]/);
    assert.ok(Buffer.byteLength(line) <= 75, 'unfolded line too long: ' + line);
  }
  return text.replace(/\r\n /g, '');
}

test('an anonymous calendar download uses the actual winter opening and a zero-offset display alarm', async () => {
  await page.evaluate(() => render('anonymous', {
    field: 'ירכא, מרכז; אגף \\ צפוני\r\nATTENDEE:invalid ' + '⚽'.repeat(24)
  }));
  const text = await calendar();
  assert.match(text, /\r\nDTSTAMP:\d{8}T\d{6}Z\r\n/);
  assert.match(text, /\r\nDTSTART:20270107T100000Z\r\n/);
  assert.match(text, /\r\nDTEND:20270107T101500Z\r\n/);
  assert.match(text, /SUMMARY:.*ירכא ליג.*פתיחת ההרשמה/);
  assert.match(text, /DESCRIPTION:.*08\/01\/2027.*20:30.*שעון ישראל/);
  assert.ok(text.includes('ירכא\\, מרכז\\; אגף \\\\ צפוני\\nATTENDEE:invalid ' + '⚽'.repeat(24)));
  assert.ok(text.includes('\r\nURL:' + origin + '/?game=' + gameId + '\r\n'));
  assert.match(text, /BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:PT0S\r\nDESCRIPTION:.*\r\nEND:VALARM/);
  assert.doesNotMatch(text, /\r\nATTENDEE:|PRIVATE|SECRET|phone=|token=|#profile/);
});

test('summer registration is the event, not kickoff, including the explicit Google Calendar option', async () => {
  await page.evaluate(() => {
    window.LeaguePush = { status: async () => 'denied' };
    render('player', { opens_at: '2027-07-04T00:15:00+03:00', game_date: '2027-07-05' });
  });
  await page.getByText(/חסומ/).waitFor();
  const text = await calendar();
  assert.match(text, /DTSTART:20270703T211500Z/);
  assert.match(text, /DTEND:20270703T213000Z/);
  const url = new URL(await google().getAttribute('href'));
  assert.equal(url.origin, 'https://calendar.google.com');
  assert.equal(url.searchParams.get('action'), 'TEMPLATE');
  assert.equal(url.searchParams.get('dates'), '20270703T211500Z/20270703T213000Z');
  assert.match(url.searchParams.get('text'), /ירכא ליג/);
  const details = url.searchParams.get('details');
  assert.match(details, /05\/07\/2027.*20:30.*שעון ישראל/);
  assert.ok(details.includes(origin + '/?game=' + gameId));
  assert.doesNotMatch(details, /PRIVATE|SECRET|phone=|token=|#profile/);
  assert.match(await google().getAttribute('rel'), /noreferrer/);
});

test('the same game keeps its UID and increases its sequence even when registration is moved earlier', async () => {
  await page.evaluate(() => render());
  const first = await calendar();
  const uid = text => text.match(/\r\nUID:(.+)\r\n/)[1];
  const sequence = text => Number(text.match(/\r\nSEQUENCE:(\d+)\r\n/)[1]);
  await page.evaluate(() => render('player'));
  const same = await calendar();
  assert.equal(uid(first), uid(same));
  assert.equal(sequence(first), sequence(same));
  await page.evaluate(() => render('player', { opens_at: '2027-01-07T09:30:00Z' }));
  const earlier = await calendar();
  assert.equal(uid(first), uid(earlier));
  assert.ok(sequence(earlier) > sequence(same));
  assert.match(earlier, /DTSTART:20270107T093000Z/);
  assert.match(new URL(await google().getAttribute('href')).searchParams.get('dates'), /^20270107T093000Z/);
  await page.evaluate(() => render('player', { id: 'different' }));
  assert.notEqual(uid(first), uid(await calendar()));
});

test('calendar remains usable with no push client and no browser storage, and fits a small phone', async () => {
  await page.evaluate(() => {
    window.LeaguePush = undefined;
    Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw Error('Disabled'); } });
    render('player');
  });
  try {
    await calendar();
    const copy = await page.locator('main').innerText();
    assert.match(copy, /שמרו.*התראה/s);
    assert.match(copy, /הוסיפו.*מחדש/s);
    for (const width of [320, 375, 680]) {
      await page.setViewportSize({ width, height: 680 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      for (const control of [add(), google()]) {
        const { x, width: w, height } = await control.boundingBox();
        assert.ok(x >= 0 && x + w <= width && height >= 44);
      }
    }
  } finally {
    await page.evaluate(() => delete window.localStorage);
    await page.setViewportSize({ width: 320, height: 680 });
  }
});

test('both calendar choices disappear when opening arrives or a scheduled game becomes ineligible', async () => {
  for (const mode of ['anonymous', 'player']) {
    await page.evaluate(mode => render(mode), mode);
    assert.equal(await add().count(), 1);
    for (const patch of [{ status: 'closed' }, { series_paused: true }, { cancelled: true },
      { opens_at: null }, { opens_at: '2026-12-20T00:00:00Z' }, { opens_at: '2027-01-08T18:30:00Z' }]) {
      await page.evaluate(({ mode, patch }) => render(mode, patch), { mode, patch });
      assert.equal(await add().count(), 0);
      assert.equal(await google().count(), 0);
    }
  }
});
