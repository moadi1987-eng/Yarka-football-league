const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const file = name => path.resolve(__dirname, '..', name);
const errors = [];
let browser, page;
const draw = (rows, admin = true) => page.evaluate(args => render(...args), [rows, admin]);
const card = () => page.locator('.yfp-reliability');
const row = (day, state, extra = {}) => ({
  game_id: 'g' + day, game_date: '2026-12-' + String(day).padStart(2,'0'),
  start_time: '20:00', end_time: '22:00', place: 0, state, started: true,
  report_server_now: '2026-12-26T18:25:00Z', ...extra
});

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 320, height: 640 }, timezoneId: 'Pacific/Honolulu' });
  await page.clock.setFixedTime(new Date('2031-09-01T15:00:00Z'));
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(2500);
  const base = fs.readFileSync(file('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.setContent('<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8">' +
    base + '<main style="padding:16px"></main></html>');
  for (const lib of ['react','react-dom']) {
    await page.addScriptTag({ path:path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js') });
  }
  await page.addStyleTag({ path: file('player-profile.css') });
  for (const js of ['schedule.js','balance.js','player-profile.js']) await page.addScriptTag({ path:file(js) });
  await page.evaluate(() => {
    const root = ReactDOM.createRoot(document.querySelector('main'));
    window.render = (history,isAdmin) => {
      const profile = { id:'player', full_name:'ישראל ישראלי', phone:'0501111111', rating:3.5,
        ratings_count:10, status:'approved', history };
      ReactDOM.flushSync(() => root.render(React.createElement(LeaguePlayerProfile,
        { profile,isAdmin,onGame:id => {window.chosen = id;} })));
    };
  });
});
after(async () => { await browser?.close(); assert.deepEqual(errors, []); });

test('only completed, explicitly marked games affect reliability and withdrawals are separate', async () => {
  await draw([
    row(2,'absent'), row(3,'cancelled'), row(1,'present'), row(4,'present',{ place: 2 }),
    row(5,'cancelled',{ place: 1 }), row(6,'absent',{ place: 1 }), row(7,'declined'),
    row(8,'registered'), row(9,'waiting'), row(10,'absent',{ cancelled:true }),
    row(11,'absent',{ series_paused:true }), row(26,'absent'), row(27,'cancelled',{ started:false })
  ]);
  assert.equal(await card().locator('.yfp-reliability-score').innerText(), '67%');
  assert.deepEqual(await card().locator('.yfp-counts strong').allTextContents(), ['2','1','1']);
  assert.match(await card().innerText(), /ביטולים והסרות מהסגל/);
  assert.equal(await card().locator('details[open]').count(), 0);
  await card().locator('summary').click();
  assert.match(await card().locator('details').innerText(), /25%/);
  const events = card().getByRole('button');
  assert.equal(await events.count(), 2);
  await events.first().click();
  assert.equal(await page.evaluate(() => window.chosen), 'g3');
  await events.last().click();
  assert.equal(await page.evaluate(() => window.chosen), 'g2');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const draft = new URL(await page.locator('.yfp-share').getAttribute('href'));
  assert.doesNotMatch(draft.searchParams.get('text'), /67%|אמינות|ביטול|הסרה|היעדרות/);
  await draw([row(1,'absent')], false);
  assert.equal(await card().count(), 0);
  assert.doesNotMatch(await page.locator('main').innerHTML(), /מדד אמינות|פירוט היעדרויות/);
});

test('zero percent is distinct from no marks and crossing midnight uses the server instant', async () => {
  const withdrawal = row(1,'cancelled');
  await draw([withdrawal, row(2,'registered'),row(3,'waiting')]);
  assert.equal(await card().locator('.yfp-reliability-score').innerText(), '—');
  assert.deepEqual(await card().locator('.yfp-counts strong').allTextContents(), ['0','0','1']);
  const overnight = row(26,'absent',{ start_time:'23:00',end_time:'01:00',report_server_now:'2026-12-26T22:59:59Z' });
  await draw([overnight]);
  assert.equal(await card().locator('.yfp-reliability-score').innerText(), '—');
  await draw([{ ...overnight,report_server_now:'2026-12-26T23:00:00Z' }]);
  assert.equal(await card().locator('.yfp-reliability-score').innerText(), '0%');
  await draw([row(1,'present')]);
  assert.equal(await card().locator('.yfp-reliability-score').innerText(), '100%');
  assert.equal(await card().locator('details').count(), 0);
});
