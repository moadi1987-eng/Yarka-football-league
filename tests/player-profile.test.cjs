// Exercise the profile in a real browser. No player data or WhatsApp requests leave this page.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const file = name => path.resolve(__dirname, '..', name);
let browser, page;
const errors = [];
const button = name => page.getByRole('button', { name });
const edit = () => button('עריכת פרופיל').click();
const save = () => button('שמירת שינויים').click();
const body = () => page.locator('main').innerText();
const changes = () => page.evaluate(() => patches);
const load = (profile = {}, admin = false) => page.evaluate(args => render(...args), [profile, admin]);
const game = (game_id, game_date, state, started, details = {}) => ({
  game_id, game_date, state, started, field: 'מגרש ירכא', start_time: '20:30:00', end_time: '22:00:00',
  team: null, place: 0, ...details
});
const player = {
  id: 'one', full_name: 'נועם כהן', phone: '054-1234567', age: 28, strong_foot: 'right', role: 'forward',
  avatar: null, status: 'approved', created_at: '2025-03-19T23:15:00+00:00', rated_count: 3, peer_count: 8,
  // Even if a response is malformed, a self view must never render a received score or any individual vote.
  rating: 4.576, ratings_count: 147, votes: [{ name: 'private voter', score: 1.5 }],
  history: [
    game('present1', '2026-01-04', 'present', true),
    game('later', '2027-04-09', 'waiting', false, { place: 3 }),
    game('no', '2026-01-10', 'declined', true),
    game('miss', '2026-01-08', 'absent', true),
    game('cancel', '2026-01-07', 'cancelled', true),
    game('pending', '2026-01-06', 'registered', true),
    game('next', '2027-03-09', 'registered', false, { team: 'הירוקים' }),
    game('present2', '2026-01-05', 'present', true),
    game('skip', '2027-02-01', 'declined', false)
  ]
};

before(async () => {
  assert.ok(fs.existsSync(file('player-profile.js')), 'Missing player profile component');
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 320, height: 680 }, timezoneId: 'America/Los_Angeles' });
  page.setDefaultTimeout(3000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => { errors.push(route.request().url()); return route.abort(); });
  const base = fs.readFileSync(file('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.setContent('<html lang="he" dir="rtl"><meta charset="utf-8">' + base +
    '<main style="max-width:900px;padding:16px;margin:auto"></main></html>');
  for (const lib of ['react', 'react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js') });
  }
  for (const css of ['league.css', 'player-profile.css']) await page.addStyleTag({ path: file(css) });
  for (const js of ['balance.js', 'player-profile.js']) await page.addScriptTag({ path: file(js) });
  await page.evaluate(original => {
    const root = ReactDOM.createRoot(document.querySelector('main'));
    window.render = (overrides = {}, isAdmin = false) => {
      const profile = { ...original, ...overrides };
      ReactDOM.flushSync(() => root.render(React.createElement(LeaguePlayerProfile, {
        profile, isAdmin, showToast: message => eventsLog.push(message),
        onBack: () => eventsLog.push('back'), onGame: isAdmin ? undefined : id => eventsLog.push(id),
        onRate: () => eventsLog.push('rate'),
        onSave: async patch => {
          patches.push(patch);
          if (window.saveFailure) throw Error(saveFailure);
          render({ ...profile, ...patch }, isAdmin);
          return true;
        }
      })));
    };
    window.reset = () => {
      ReactDOM.flushSync(() => root.render(null));
      window.eventsLog = [];
      window.patches = [];
      window.saveFailure = '';
      render();
    };
  }, player);
});
beforeEach(async () => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.evaluate(() => reset());
});
after(async () => {
  await browser?.close();
  assert.deepEqual(errors, []);
});

async function fits() {
  assert.deepEqual(await page.evaluate(() => {
    const bad = [...document.querySelectorAll('main button,main a,main select,main input:not([type=file])')]
      .filter(el => el.scrollWidth > el.clientWidth + 1 || el.offsetHeight < 44 || el.offsetWidth < 44);
    return { fits: document.documentElement.scrollWidth <= innerWidth, bad: bad.map(el => el.outerHTML.slice(0, 160)) };
  }), { fits: true, bad: [] });
}

test('self view keeps received ratings and admin actions private and counts only recorded outcomes', async () => {
  const html = await page.locator('main').innerHTML();
  assert.doesNotMatch(html, /4\.57|4\.58|147 דירוגים|private voter|whatsapp\.com|יצירת קוד|ממוצע/);
  const text = await body();
  for (const token of ['נועם כהן', '054-1234567', '28', 'ימין', 'חלוץ', '20.3.2025', '67%', '25%', '3 מתוך 8']) {
    assert.ok(text.includes(token), token);
  }
  assert.match(text, /לא הגיע\s*1|1\s*לא הגיע/);
  assert.match(await button(/המשחק הבא/).innerText(), /הירוקים/);
  assert.match(await button(/המשחק הבא/).innerText(), /20:30–22:00/);
  assert.match(text, /המתנה.*3/);
  await button(/המשחק הבא/).click();
  await button(/לדירוג שחקנים/).click();
  await button(/חזרה/).click();
  assert.deepEqual(await page.evaluate(() => eventsLog), ['next', 'rate', 'back']);
  await fits();
});

test('the next bench spot can open its game and an empty record never implies 0% attendance', async () => {
  await load({ history: [player.history[1]], rated_count: 0, peer_count: 0, strong_foot: null, role: null, age: null });
  assert.match(await button(/המשחק הבא/).innerText(), /המתנה.*3/);
  await button(/המשחק הבא/).click();
  assert.deepEqual(await page.evaluate(() => eventsLog), ['later']);
  await load({ history: [], peer_count: 0, rated_count: 0 });
  assert.doesNotMatch(await body(), /NaN|undefined|null|\d+%|0 מתוך 0/);
  assert.equal(await button(/המשחק הבא/).count(), 0);
  await fits();
});

test('player and manager cards have no access-code control, including for an approved player', async () => {
  for (const admin of [true, false]) {
    await load({ status: 'approved' }, admin);
    assert.equal(await button(/קוד כניסה|יצירת קוד|בקשת קוד/).count(), 0);
    assert.equal(await page.locator('input[autocomplete="one-time-code"]').count(), 0);
    await edit();
    assert.doesNotMatch(await body(), /קוד כניסה|יצירת קוד|בקשת קוד/);
    await button('ביטול').click();
  }
});

test('only a manager can open a private WhatsApp rating draft for the selected registered phone', async () => {
  for (const [input, output] of [['054-1234567', '972541234567'], ['+972 52-700-8899', '972527008899']]) {
    await load({ phone: input, full_name: 'נועם & כהן' }, true);
    const link = page.getByRole('link', { name: /וואטסאפ/ });
    const url = new URL(await link.getAttribute('href'));
    assert.equal(url.origin + url.pathname, 'https://api.whatsapp.com/send/');
    assert.deepEqual(url.searchParams.getAll('phone'), [output]);
    assert.deepEqual([...url.searchParams.keys()].sort(), ['phone', 'text']);
    assert.match(url.searchParams.get('text'), /4\.58/);
    assert.doesNotMatch(url.searchParams.get('text'), /private voter|1\.5/);
    assert.match(await link.getAttribute('rel'), /noreferrer/);
    assert.match(await body(), /147 דירוגים/);
    assert.match(await body(), /הירוקים/);
    assert.equal(await button(/המשחק הבא|מגרש ירכא/).count(), 0);
    assert.equal(await button(/לדירוג שחקנים/).count(), 0);
    await fits();
  }
  assert.deepEqual(await page.evaluate(() => eventsLog), []);
  await load({ id: 'another', phone: '0507777777', rating: 3.25 }, true);
  const draft = new URL(await page.getByRole('link').getAttribute('href'));
  assert.equal(draft.searchParams.get('phone'), '972507777777');
  assert.match(draft.searchParams.get('text'), /3\.25/);
  assert.doesNotMatch(draft.searchParams.get('text'), /4\.58|קוד כניסה/);
  await load();
  assert.equal(await page.getByRole('link').count(), 0);
  assert.doesNotMatch(await body(), /4\.58|3\.25|דירוג ממוצע/);
});

test('no draft link for invalid targets or an absent average', async () => {
  for (const overrides of [{ phone: null }, { phone: '' }, { phone: '0541234567?phone=0542222222' }, { phone: '123456789' },
    { phone: '+9720541234567' }, { rating: null }, { ratings_count: 0 }, { rating: 6 }]) {
    await load(overrides, true);
    assert.equal(await page.getByRole('link').count(), 0);
    assert.ok(await button(/וואטסאפ/).isDisabled());
  }
});

test('edits validate and save only changed fields, survive errors, and never include a self phone change', async () => {
  await edit();
  assert.equal(await page.locator('input[type=tel]').count(), 0);
  assert.match(await body(), /מנהל/);
  await fits();
  const name = page.getByLabel('שם מלא');
  const age = page.getByLabel('גיל', { exact: true });
  await name.fill('  ');
  await age.fill('121');
  await save();
  assert.deepEqual(await changes(), []);
  assert.equal(await age.getAttribute('aria-invalid'), 'true');
  await name.fill('  נועם לוי   ');
  await age.fill('32');
  await button('שמאל').click();
  await page.getByRole('combobox', { name: /עמדה/ }).selectOption('');
  await page.evaluate(() => { window.saveFailure = 'לא ניתן לשמור כרגע'; });
  await save();
  assert.match(await page.getByRole('alert').innerText(), /לא ניתן לשמור כרגע/);
  assert.equal(await age.inputValue(), '32');
  await page.evaluate(() => { window.saveFailure = ''; });
  await save();
  await button('עריכת פרופיל').waitFor();
  const expected = { full_name: 'נועם לוי', age: 32, strong_foot: 'left', role: null };
  assert.deepEqual(await changes(), [expected, expected]);
  assert.match(await body(), /נועם לוי/);
  await edit();
  await name.fill('לא לשמור');
  await page.keyboard.press('Escape');
  assert.doesNotMatch(await body(), /לא לשמור/);
  assert.ok(await button('עריכת פרופיל').evaluate(el => el === document.activeElement));
});

test('manager edits retarget the draft and a player switch discards unsaved input', async () => {
  await load({}, true);
  await edit();
  const phone = page.getByLabel(/טלפון/);
  await phone.fill('123');
  await save();
  assert.deepEqual(await changes(), []);
  await phone.fill('0501234567');
  await save();
  assert.deepEqual(await changes(), [{ phone: '0501234567' }]);
  assert.match(await page.getByRole('link').getAttribute('href'), /phone=972501234567&/);
  await edit();
  await phone.fill('0502222222');
  await load({ id: 'two', full_name: 'שחקן אחר', phone: '0521111222' }, true);
  assert.doesNotMatch(await page.locator('main').innerHTML(), /0502222222|נועם כהן/);
  await edit();
  assert.equal(await phone.inputValue(), '0521111222');
});

test('avatars are private, cropped to a bounded JPEG, and removable without changing other fields', async () => {
  await load({ avatar: 'https://tracker.invalid/photo.jpg' });
  assert.equal(await page.locator('main img').count(), 0);
  await edit();
  const upload = page.locator('input[type=file]');
  await upload.setInputFiles({ name: 'fake.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('<svg onload="alert(1)"/>') });
  await page.getByRole('alert').waitFor();
  assert.equal(await page.locator('main img').count(), 0);
  const source = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 720; canvas.height = 320;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 720, 320);
    ctx.fillStyle = 'lime'; ctx.fillRect(200, 0, 320, 320);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await upload.setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(source, 'base64') });
  await page.locator('main img').waitFor();
  await save();
  await button('עריכת פרופיל').waitFor();
  const [patch] = await changes();
  assert.deepEqual(Object.keys(patch), ['avatar']);
  assert.match(patch.avatar, /^data:image\/jpeg;base64,\/9j\//);
  assert.ok(patch.avatar.length <= 90000);
  assert.deepEqual(await page.locator('main img').evaluate(async img => {
    await img.decode();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return [img.naturalWidth, img.naturalHeight, ctx.getImageData(10, 10, 1, 1).data[1] > 245];
  }), [240, 240, true]);
  await edit();
  await button('הסרת תמונה').click();
  await save();
  assert.deepEqual((await changes())[1], { avatar: null });
  assert.equal(await page.locator('main img').count(), 0);
});

test('long mixed-language names and fields keep all actions reachable on mobile and desktop', async () => {
  await load({ full_name: 'A'.repeat(60), history: [{ ...player.history[6], team: 'B'.repeat(65), field: 'C'.repeat(80) }] }, true);
  for (const width of [320, 390, 1024]) {
    await page.setViewportSize({ width, height: 740 });
    await fits();
  }
});

test('saving an edit after a refresh cannot undo a new phone number or reset the age anniversary', async () => {
  await load({}, true);
  await edit();
  await page.getByLabel('שם מלא').fill('נועם לוי');
  await load({ phone: '0501010101', age: 29 }, true);
  await save();
  assert.deepEqual(await changes(), [{ full_name: 'נועם לוי' }]);
  const draft = new URL(await page.getByRole('link').getAttribute('href'));
  assert.equal(draft.searchParams.get('phone'), '972501010101');
  await edit();
  await page.getByLabel(/טלפון/).fill('+972 50-101-0101');
  await save();
  assert.equal((await changes()).length, 1);
});

test('older games expand newest first and a prior withdrawal never counts as a missed game', async () => {
  const games = page.getByRole('list').last();
  assert.equal(await games.getByRole('listitem').count(), 5);
  await button(/הצגת כל המשחקים/).click();
  const rows = games.getByRole('button');
  assert.equal(await rows.count(), 6);
  assert.match(await rows.nth(1).innerText(), /לא הגיע/);
  assert.match(await rows.nth(2).innerText(), /ביטל/);
  assert.match(await rows.nth(3).innerText(), /לא סומנה נוכחות/);
  await rows.last().click();
  assert.deepEqual(await page.evaluate(() => eventsLog), ['present1']);
  await load({ history: [game('future', '2027-03-09', 'cancelled', false, { place: 2 })] });
  assert.equal(await button(/המשחק הבא/).count(), 0);
  assert.match(await body(), /100%/);
  assert.match(await body(), /0\s*לא הגיע/);
});
