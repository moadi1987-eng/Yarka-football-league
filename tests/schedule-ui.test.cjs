// To run the browser checks, provide Playwright (with Chromium), React 18 and
// ReactDOM 18 in NODE_PATH. No browser dependencies are needed by the app.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const root = path.resolve(__dirname, '..');
const available = ['react', 'react-dom', 'playwright'].every(name => {
  try { require.resolve(name); return true; } catch { return false; }
});

test('schedule controls on a narrow screen outside Israel', {
  skip: !available && 'Requires Playwright, React 18 and ReactDOM 18'
}, async t => {
  const browser = await require('playwright').chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 320, height: 630 }, timezoneId: 'America/Los_Angeles'
  });
  page.setDefaultTimeout(3000);
  await page.clock.setFixedTime(new Date('2026-12-19T10:00:00Z'));
  const browserErrors = [];
  page.on('pageerror', e => browserErrors.push(e.message));
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  await page.setContent('<html lang="he" dir="rtl"><head>' + html.match(/<style>[\s\S]*?<\/style>/)[0] +
    '</head><body><div id="root" style="padding:16px"></div></body></html>');
  for (const name of ['react', 'react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(name)), 'umd', name + '.production.min.js') });
  }
  await page.addScriptTag({ path: path.join(root, 'schedule.js') });
  assert.equal(await page.evaluate(() => typeof window.LeagueScheduleUI), 'function');
  await page.addStyleTag({ path: path.join(root, 'schedule.css') });
  await page.addStyleTag({ path: path.join(root, 'league.css') });
  await page.evaluate(() => {
    const rows = [
      { id: 'sat', weekday: 6, start_time: '08:00:00', end_time: '10:00:00', opening_time: '12:00:00', active: true },
      { id: 'wed', weekday: 3, start_time: '20:00', end_time: '22:00', opening_time: '12:00', active: true }
    ];
    window.actions = [];
    window.changed = 0;
    const supabase = {
      from: table => ({
        select: async fields => {
          if (table !== 'league_series' || fields !== '*') throw Error('unexpected query');
          return { data: rows.map(row => ({ ...row })) };
        }
      }),
      rpc: async (name, args) => {
        actions.push([name, args]);
        const row = rows.find(r => r.id === args.p_id);
        if (name === 'league_series_active') row.active = args.p_active;
        if (name === 'league_series_opening') row.opening_time = args.p_time;
        return { error: null };
      }
    };
    const { SchedulePanel, EditGameDialog } = window.LeagueScheduleUI({ supabase });
    const root = ReactDOM.createRoot(document.getElementById('root'));
    window.showSchedule = scope => {
      const panel = React.createElement(SchedulePanel, {
        showToast: () => {}, onChanged: () => window.changed++
      });
      root.render(scope ? React.createElement(LeagueResume.Provider, { value: scope }, panel) : panel);
    };
    window.showSchedule();
    const game = {
      id: 'only-this-game', game_date: '2026-12-23', start_time: '20:00:00', end_time: '22:00:00',
      opens_at: '2026-12-22T10:00:00Z', field: 'דשא', title: 'ערב'
    };
    window.edit = () => root.render(React.createElement(EditGameDialog, {
      game, onClose: () => root.render(null),
      onSave: async (original, patch) => {
        actions.push([original.id, patch]);
        return window.saveOK;
      }
    }));
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const input = name => page.locator('[name="' + name + '"]');
  const checkWidth = async () => assert.ok(await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('dialog, form')].every(el => el.scrollWidth <= el.clientWidth + 1)));

  const toggle = button('משחקים קבועים');
  await t.test('the weekly schedule starts collapsed and has no duplicate single-game link', async () => {
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await button('הוספת משחק קבוע').isVisible(), false);
    assert.equal(await page.getByRole('article').count(), 0);
    await checkWidth();
    await toggle.press('Enter');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await button('הוספת משחק קבוע').isVisible(), true);
    assert.equal(await page.getByText(/ניהול משחק בודד/).count(), 0);
  });

  await t.test('series are ordered by weekday and opening changes address just one series', async () => {
    await page.getByText(/רביעי/).first().waitFor();
    await page.getByText(/שבת/).first().waitFor();
    await checkWidth();
    const first = page.getByRole('article').first();
    assert.match(await first.innerText(), /רביעי/);
    await first.locator('input[type=time]').fill('13:45');
    await first.getByRole('button', { name: /שמיר|שמירה|שמור/ }).click();
    await page.waitForFunction(() => changed === 1);
    assert.deepEqual(await page.evaluate(() => actions.at(-1)), ['league_series_opening', { p_id: 'wed', p_time: '13:45' }]);
  });

  await t.test('pausing and resuming each require an explicit confirmation', async () => {
    page.once('dialog', d => d.dismiss());
    await button('השהיה').first().click();
    assert.equal(await page.evaluate(() => actions.length), 1);
    for (const [label, active] of [['השהיה', false], ['הפעלה מחדש', true]]) {
      page.once('dialog', d => d.accept());
      await button(label).first().click();
      await page.waitForFunction(n => changed === n, active ? 3 : 2);
      assert.deepEqual(await page.evaluate(() => actions.at(-1)), ['league_series_active', { p_id: 'wed', p_active: active }]);
    }
  });

  await t.test('adding a weekly game validates the range and sends the selected day and times', async () => {
    await button('הוספת משחק קבוע').click();
    assert.equal(await input('opening_time').inputValue(), '12:00');
    await input('weekday').selectOption('1');
    await input('start_time').fill('17:30');
    await input('end_time').fill('17:30');
    await button('שמירת משחק קבוע').click();
    await page.getByRole('alert').waitFor();
    assert.equal(await page.evaluate(() => actions.length), 3);
    await input('end_time').fill('19:00');
    await input('field').fill(' דשא ');
    await input('title').fill(' משחק שני ');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await input('title').isVisible(), false);
    await toggle.click();
    assert.equal(await input('title').inputValue(), ' משחק שני ');
    await checkWidth();
    await button('שמירת משחק קבוע').click();
    await page.waitForFunction(() => changed === 4);
    assert.deepEqual(await page.evaluate(() => actions.at(-1)), ['league_add_series', {
      p_weekday: 1, p_start: '17:30', p_end: '19:00', p_opening: '12:00', p_title: 'משחק שני', p_field: 'דשא'
    }]);
  });

  await t.test('rescheduling moves the opening date and keeps a failed edit open', async () => {
    await page.evaluate(() => window.edit());
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    assert.equal(await input('opening_time').inputValue(), '12:00');
    await input('game_date').fill('2026-12-15');
    await button('שמירת שינויים').click();
    assert.notEqual((await page.evaluate(() => actions.at(-1)))[0], 'only-this-game');
    await page.clock.setFixedTime(new Date('2027-06-25T10:00:00Z'));
    await input('game_date').fill('2027-07-03');
    await input('opening_time').fill('14:30');
    await input('field').fill(' סינתטי ');
    await checkWidth();
    await button('שמירת שינויים').click();
    await dialog.getByRole('alert').waitFor();
    assert.deepEqual(await page.evaluate(() => actions.at(-1)), ['only-this-game', {
      game_date: '2027-07-03', start_time: '20:00', end_time: '22:00',
      field: 'סינתטי', title: 'ערב', opens_at: '2027-07-02T11:30:00.000Z'
    }]);
    await page.evaluate(() => { window.saveOK = true; });
    await button('שמירת שינויים').click();
    await dialog.waitFor({ state: 'hidden' });
  });
  await t.test('the saved disclosure state is restored when returning to the admin view', async () => {
    await page.addScriptTag({ path: path.join(root, 'resume.js') });
    await page.evaluate(() => window.showSchedule(window.scope = { data: {} }));
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await toggle.click();
    await page.evaluate(() => window.edit());
    await page.getByRole('dialog').waitFor();
    await page.evaluate(() => window.showSchedule(window.scope));
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await button('הוספת משחק קבוע').isVisible(), true);
  });
  assert.deepEqual(browserErrors, []);
});
