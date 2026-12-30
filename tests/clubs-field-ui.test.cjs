const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const available = ['react', 'react-dom', 'playwright'].every(name => {
  try { require.resolve(name); return true; } catch { return false; }
});
test('club schedule requests, approvals and manager editing at mobile width', {
  skip: !available && 'Requires Playwright, React 18 and ReactDOM 18'
}, async t => {
  const browser = await require('playwright').chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 740 }, timezoneId: 'America/Los_Angeles' });
  page.setDefaultTimeout(3500);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.clock.setFixedTime(new Date('2026-12-19T10:00:00Z'));
  const html = fs.readFileSync('index.html','utf8');
  await page.setContent('<html lang="he" dir="rtl"><head>' + html.match(/<style>[\s\S]*?<\/style>/)[0] +
    '</head><body><div id="root" style="padding:16px"></div></body></html>');
  for (const name of ['react', 'react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(name)), 'umd', name + '.production.min.js') });
  }
  await page.addScriptTag({ path: path.resolve('schedule.js') });
  for (const file of ['schedule.css','league.css']) await page.addStyleTag({ path: path.resolve(file) });
  await page.evaluate(() => {
    const club = { id: 2, name: 'מועדון ב׳', owner: false, manager: true, frozen: false };
    window.LeagueClub = { current: () => club };
    const series = [{ id: 's', club_id: 2, weekday: 3, start_time: '20:00', end_time: '22:00', opening_time: '11:00', active: true }];
    const requests = [];
    window.calls = [];
    window.saved = [];
    const db = {
      from: name => ({
        select: () => name === 'league_series' ? { data: series } : {
          eq: (key, id) => ({ order: () => ({ order: () => ({ data: requests.filter(row => row[key] === id) }) }) })
        }
      }),
      rpc: async (name, args) => {
        window.calls.push([name, args]);
        if (name === 'club_field_request') requests.push({
          id: requests.length + 1, club_id: 2, game_date: args.p_game_date, weekday: args.p_weekday,
          start_time: args.p_start, end_time: args.p_end, opening_time: args.p_opening, status: 'pending'
        });
        if (name === 'club_field_decide') requests.find(r => r.id === args.p_id).status = args.p_approve ? 'approved' : 'rejected';
        return { error: null };
      }
    };
    const { SchedulePanel, EditGameDialog } = window.LeagueScheduleUI({ supabase: db });
    const root = ReactDOM.createRoot(document.getElementById('root'));
    window.show = (owner, id) => {
      Object.assign(club, { owner, id });
      root.render(React.createElement(SchedulePanel, { key: id + '-' + owner, showToast: () => {}, onChanged: () => {} }));
    };
    const game = { id: 'test', title: 'משחק', game_date: '2026-12-23', start_time: '20:00', end_time: '22:00',
      opens_at: '2026-12-22T10:00:00Z', field: 'דשא' };
    window.edit = () => root.render(React.createElement(EditGameDialog, {
      game, onClose: () => root.render(null),
      onSave: async (_, data) => { window.saved.push(data); return true; }
    }));
    window.request = () => window.LeagueScheduleRequest(db, game);
    window.show(false, 2);
  });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const width = async () => assert.ok(await page.evaluate(() =>
    [document.documentElement,...document.querySelectorAll('form,dialog')].every(el => el.scrollWidth <= el.clientWidth + 1)));
  const submit = 'שליחה לאישור מנהל האתר';
  await click('משחקים קבועים');
  assert.equal(await page.getByText('השהיה').count(), 0);
  await click('בקשה למשחק קבוע');
  await width();
  await click(submit);
  await page.getByText('בקשות למשחקים (1)').waitFor();
  assert.deepEqual(await page.evaluate(() => calls[0]), ['club_field_request', {
    p_game_date: null, p_weekday: 3, p_start: '20:00', p_end: '22:00', p_opening: '12:00', p_title: null, p_field: null
  }]);
  await click('בקשות למשחקים (1)');
  await click('בקשה למשחק חד־פעמי');
  await width();
  await click(submit);
  await page.getByText('בקשות למשחקים (2)').waitFor();
  assert.equal(await page.evaluate(() => calls[1][1].p_game_date), '2026-12-20');
  assert.equal(await page.getByText('אישור ושריון').count(),0);
  await page.evaluate(() => window.edit());
  for (const name of ['game_date','start_time','end_time','field']) {
    assert.equal(await page.locator('[name="'+name+'"]').isDisabled(),true);
  }
  await page.locator('[name=title]').fill('עריכה');
  await page.locator('[name=opening_time]').fill('14:15');
  await click('שמירת שינויים');
  assert.deepEqual(await page.evaluate(() => saved[0]), { title: 'עריכה', opens_at: '2026-12-22T12:15:00.000Z' });
  await page.evaluate(() => window.show(true, 2));
  await click('בקשות למשחקים (2)');
  await width();
  page.once('dialog', d => d.accept());
  await page.getByRole('button',{name: 'אישור ושריון'}).first().click();
  await page.getByText('בקשות למשחקים (1)').waitFor();
  page.once('dialog', d => d.accept());
  await click('דחייה');
  await page.getByText('אין בקשות ממתינות.').waitFor();
  assert.deepEqual(await page.evaluate(() => calls.slice(2)), [
    ['club_field_decide',{p_id:1,p_approve:true}], ['club_field_decide',{p_id:2,p_approve:false}]
  ]);
  await page.evaluate(() => window.show(true, 3));
  await click('בקשות למשחקים');
  await page.getByText('אין בקשות ממתינות.').waitFor();
  assert.equal(await page.getByText('החלטות אחרונות').count(), 0);
  await page.evaluate(() => window.request());
  assert.equal(await page.evaluate(() => calls.at(-1)[1].p_opening), '12:00');
  assert.deepEqual(errors,[]);
});
