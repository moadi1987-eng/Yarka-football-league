// Run with node --test tests/match-ui.test.cjs and React 18 + ReactDOM 18 + Playwright + Chromium installed.
// This isolated page loads only the app's pinned React scripts. No database connection.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const local = file => path.join(__dirname, '..', file);
const index = fs.readFileSync(local('index.html'), 'utf8');
let browser, page;
const errors = [];

before(async () => {
  assert.ok(fs.existsSync(local('match-ui.js')), 'Missing standalone match components');
  const libraries = ['react', 'react-dom'].map(lib =>
    path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js'));
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 360, height: 740 }, timezoneId: 'America/Los_Angeles' });
  page.setDefaultTimeout(2500);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html',
    body: '<html dir="rtl" lang="he"><meta charset="utf-8">' + index.match(/<style>[\s\S]*?<\/style>/)[0] +
      '<main style="padding:16px" id="demo"></main></html>' }));
  await page.goto('https://league.example/');
  for (const path of libraries) await page.addScriptTag({ path });
  for (const file of ['schedule.js', 'balance.js', 'match-ui.js']) {
    await page.addScriptTag({ path: local(file) });
  }
  await page.addStyleTag({ path: local('match-ui.css') });
  await page.evaluate(() => {
    window.players = Array.from({ length: 21 }, (_, i) => ({
      id: 'p' + (i + 1), full_name: 'שחקן ' + (i + 1), rating: 1 + i % 5, ratings_count: 1,
      pos: i < 3 ? 'GK' : 'MID', age: i < 2 ? [21, 38][i] : null, strong_foot: 'left'
    }));
    window.game = {
      id: 'a1', field: 'ירכא & מרכז', game_date: '2026-12-23', start_time: '20:00:00',
      end_time: '22:00:00', opens_at: '2026-12-22T10:00:00Z', status: 'open', max_players: 18
    };
    window.actions = [];
    const root = ReactDOM.createRoot(document.getElementById('demo'));
    window.reset = () => { actions.length = 0; ReactDOM.flushSync(() => root.render(null)); };
    const ui = LeagueMatchUI({
      formatGameDate: day => LeagueTime.day(day) + ' ' + day.slice(8) + '/' + day.slice(5, 7),
      buildTeamsShareText: (_, teams) => {
        window.sharedLineup = teams;
        return teams.flatMap(t => t.players.map(p => p.name)).join('\n');
      },
      TEAM_STYLES: ['א', 'ב', 'ג'].map(s => ({ name: 'קבוצה ' + s })),
      TeamsView: ({ teams }) => {
        window.publicLineup = teams;
        return React.createElement('div', null, 'הקבוצות שפורסמו');
      }
    });
    const record = action => (...args) => { actions.push([action, ...args]); return true; };
    window.renderCard = (props = {}) => ReactDOM.flushSync(() => root.render(React.createElement(ui.GameCard, {
      game, roster: [], waitlist: [], freePlayers: [], now: Date.parse(game.opens_at), me: players[0],
      onJoin: record('join'), onLeave: record('leave'), onDecline: record('decline'), onSchedule: record('schedule'),
      onRate: record('rate'), onClearTeams: record('clear'), ...props
    })));
    window.renderSplit = (n, props = {}) => ReactDOM.flushSync(() => root.render(React.createElement(ui.TeamSplitDialog, {
      game, roster: players.slice(0, n), onSave: record('save'), onClose: record('close'), ...props
    })));
  });
});

beforeEach(() => page.evaluate(() => reset()));

after(async () => {
  await browser?.close();
  assert.deepEqual(errors, []);
});

const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
const last = () => page.evaluate(() => actions.at(-1));
const fits = async () => assert.ok(await page.evaluate(() =>
  document.documentElement.scrollWidth <= innerWidth &&
  [...document.querySelectorAll('article,dialog')].every(el => el.scrollWidth <= el.clientWidth + 1)
));

test('Israel opening time gates both replies, and start and manual close disable them', async () => {
  await page.evaluate(() => renderCard({ now: Date.parse(game.opens_at) - 1 }));
  const text = await page.locator('article').innerText();
  for (const s of ['שלישי', '22/12', '12:00', '20:00', '22:00', 'ישראל']) assert.ok(text.includes(s), s);
  assert.equal(await button('אני מגיע').count(), 0);
  assert.equal(await button('לא מגיע').count(), 0);
  await page.evaluate(() => renderCard());
  await button('לא מגיע').click();
  assert.equal((await last())[0], 'decline');
  await page.evaluate(() => renderCard({ meDeclined: true }));
  await button('אני מגיע').click();
  assert.equal((await last())[0], 'join');
  await page.evaluate(() => renderCard({ now: Date.parse('2026-12-23T18:00:00Z') }));
  assert.equal(await button('אני מגיע').count(), 0);
  await page.evaluate(() => renderCard({ game: { ...game, status: 'closed' } }));
  assert.equal(await button('לא מגיע').count(), 0);
  await fits();
});

test('capacity and waitlist show actual queue numbers and cancellation stays separate from declining', async () => {
  await page.evaluate(() => renderCard({ game: { ...game, max_players: 12 }, roster: players.slice(0, 12), me: players[16] }));
  await button(/הצטרף.*המתנה/).click();
  assert.equal((await last())[0], 'join');
  await page.evaluate(() => renderCard({ roster: players.slice(0, 18), waitlist: players.slice(18), me: players[19] }));
  assert.match(await page.locator('article').innerText(), /מקום 2 .*המתנה/);
  assert.deepEqual(await page.locator('ol').last().locator('li').allInnerTexts().then(rows =>
    rows.map(row => row.match(/שחקן \d+/)?.[0])), ['שחקן 19', 'שחקן 20', 'שחקן 21']);
  await button(/ביטול|בטל/).click();
  assert.equal((await last())[0], 'leave');
  await fits();
});

test('player and manager cards count every substitute once under the active roster',async()=>{
  for(const isAdmin of [true,false]){
    await page.evaluate(isAdmin=>renderCard({isAdmin,roster:players.slice(0,19),waitlist:players.slice(19)}),isAdmin);
    const bench=page.locator('article .yfm-meter + .yfl-bench');
    assert.equal(await bench.locator('.yfl-bench-filled').count(),3);
    assert.match(await bench.innerText(),/3 בהמתנה/);
    await fits();
  }
});

test('only admins can share a poll or move its previous-day opening, even in another client timezone', async () => {
  await page.evaluate(() => renderCard());
  assert.equal(await page.locator('a[href*="whatsapp.com/send"]').count(), 0);
  await page.evaluate(() => renderCard({ isAdmin: true, now: Date.parse(game.opens_at) - 1 }));
  await page.locator('summary').first().click();
  const share = page.getByRole('link', { name: 'שלח סקר בוואטסאפ' });
  const url = new URL(await share.getAttribute('href'));
  assert.equal(url.origin + url.pathname, 'https://api.whatsapp.com/send/');
  const msg = url.searchParams.get('text');
  for (const s of ['ירכא & מרכז', '20:00', '22:00', '12:00', '23/12', 'https://league.example/?game=a1']) assert.ok(msg.includes(s), s);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }));
  await button('העתקה').click();
  assert.equal(await page.locator('textarea').inputValue(), msg);
  await page.locator('input[type=time]').fill('17:30');
  await button(/שמור.*פתיחה/).click();
  assert.deepEqual((await last()).slice(2), [{ opens_at: '2026-12-22T15:30:00.000Z' }]);
  await button('הסר תזמון').click();
  assert.deepEqual((await last()).slice(2), [{ opens_at: null }]);
  await fits();
});

test('WhatsApp invitation retains the icons, RTL reading order and one direct game URL', async () => {
  await page.evaluate(() => renderCard({
    isAdmin: true, game: { ...game, title: 'קטרגל & חברים' }, now: Date.parse(game.opens_at) - 1
  }));
  await page.locator('.yfm-admin > summary').click();
  const invite = new URL(await page.getByRole('link', { name: 'שלח סקר בוואטסאפ' }).getAttribute('href'));
  const text = invite.searchParams.get('text');
  assert.doesNotMatch(text, /�|undefined|null|%F0%9F/);
  assert.ok(text.includes('⚽ *קטרגל & חברים*'));
  assert.match(text, /📅 .*23\/12/);
  assert.match(text, /🕗 מ־20:00 עד 22:00/);
  assert.match(text, /🏟️ מגרש ירכא & מרכז/);
  assert.match(text, /⏰ \*פתיחת ההרשמה\*\n.*22\/12.*12:00/);
  assert.match(text, /18 הראשונים.*המתנה/);
  assert.equal(text.split('https://').length, 2);
  assert.equal(new URL(text.split('\n').at(-1)).searchParams.get('game'), 'a1');
  await page.locator('.yfm-invite > summary').click();
  assert.equal(await page.locator('.yfm-invite img').getAttribute('src'), '/futsal-share.jpg');
  const preview = page.locator('.yfm-invite-body');
  assert.equal((await preview.innerText()).trim(), text.replaceAll('*',''));
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { async writeText(s) { window.copiedText = s; } }, configurable: true
  }));
  await button('העתקה').click();
  assert.equal(await page.evaluate(() => copiedText), text);
  await fits();
});

test('morning, full, half-hour and fieldless invitations stay accurate', async () => {
  const read = async () => new URL(await page.locator('.yfm-admin a').getAttribute('href')).searchParams.get('text');
  await page.evaluate(() => renderCard({ isAdmin: true,
    game: { ...game, field: 'מגרש סינטטי', start_time: '08:00', end_time: '10:00', opens_at: null, max_players: 12 }
  }));
  const sat = await read();
  assert.match(sat, /🕗 מ־08:00 עד 10:00/);
  assert.match(sat, /ההרשמה פתוחה/);
  assert.match(sat, /12 הראשונים/);
  assert.doesNotMatch(sat, /מגרש מגרש|22\/12/);
  await page.evaluate(() => renderCard({ isAdmin: true, roster: players.slice(0,18),
    game: { ...game, field: '', start_time: '18:30', end_time: null }
  }));
  const full = await read();
  assert.match(full, /🕡 .*18:30/);
  assert.match(full, /רשימת ההמתנה/);
  assert.doesNotMatch(full, /🏟|עד null|עד undefined|ההרשמה פתוחה/);
});

test('link preview exposes a real, compact football image in the static HTML', () => {
  const meta = key => index.match(new RegExp('<meta property="og:' + key + '" content="([^"]+)"'))?.[1];
  const image = new URL(meta('image'));
  assert.equal(image.origin,'https://yarka-football-league.vercel.app');
  assert.match(meta('title'),/⚽/);
  assert.match(meta('description'),/מגרש/);
  assert.ok(fs.statSync(local(image.pathname.slice(1))).size < 300000);
});

test('preview swaps two players, blocks a stale save, and publishes only active players and team averages', async () => {
  await page.evaluate(() => renderSplit(13));
  const dialog = page.getByRole('dialog');
  const teams = dialog.getByRole('group');
  assert.equal(await teams.count(), 3);
  assert.doesNotMatch(await dialog.innerText(), /שוער|קשר|🧤/);
  const first = teams.nth(0).getByRole('button').first();
  const second = teams.nth(1).getByRole('button').first();
  const original = (await first.innerText()).match(/שחקן \d+/)[0];
  await first.click();
  await second.click();
  assert.ok((await teams.nth(1).innerText()).includes(original));
  await page.evaluate(() => renderSplit(14));
  assert.equal(await button(/שמור.*נעל/).isDisabled(), true);
  await page.evaluate(() => renderSplit(21));
  await button(/ערבב/).click();
  await fits();
  await button(/שמור.*נעל/).click();
  const [action, game, payload] = await last();
  assert.equal(action, 'save');
  assert.equal(game.id, 'a1');
  assert.equal(payload.length, 3);
  assert.equal(payload.filter(team => team.opens_match === true).length, 2);
  for (const team of payload) {
    assert.deepEqual(Object.keys(team).sort(), team.opens_match ? ['name', 'opens_match', 'players'] : ['name', 'players']);
    assert.equal(team.players.length, 6);
    for (const p of team.players) assert.deepEqual(Object.keys(p).sort(), ['id', 'name']);
  }
  assert.deepEqual(payload.flatMap(t => t.players.map(p => +p.id.slice(1))).sort((a, b) => a - b),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
});

test('closed matches share the current bench and never share stale teams', async () => {
  await page.evaluate(() => {
    window.locked = { ...game, status: 'closed', teams: LeagueBalance.split(players.slice(0, 18)) };
    renderCard({ game: locked, roster: players.slice(0, 18), waitlist: players.slice(18), isAdmin: true });
  });
  const links = page.getByRole('link', { name: /שתף.*קבוצות/ });
  assert.equal(await links.count(), 2);
  for (const link of await links.all()) {
    const text = new URL(await link.getAttribute('href')).searchParams.get('text');
    assert.match(text, /שחקן 19[\s\S]*שחקן 20[\s\S]*שחקן 21/);
  }
  await page.evaluate(() => renderCard({ game: locked, roster: players.slice(1, 19), isAdmin: true }));
  assert.equal(await links.count(), 0);
  await page.locator('summary').first().click();
  await button(/בטל חלוקה|הסר נעילה/).click();
  assert.equal((await last())[0], 'clear');
});

test('a simultaneous publication locks both reroll and save until the admin clears it', async () => {
  await page.evaluate(() => renderSplit(13));
  await page.evaluate(() => renderSplit(13, { game: { ...game, teams: LeagueBalance.split(players.slice(0, 13)) } }));
  assert.equal(await button(/שמור.*נעל/).isDisabled(), true);
  assert.equal(await button(/ערבב/).isDisabled(), true);
  assert.match(await page.getByRole('alert').innerText(), /פורסמו/);
});

test('late signup keeps the published sides, refreshes a mixed read and confirms the assigned team', async () => {
  await page.evaluate(() => {
    window.published = size => ({
      ...game, teams:['קבוצה א׳','קבוצה ב׳','קבוצה ג׳'].map((name,i) => ({
        name, opens_match:i!==1, players:players.slice(6*i,Math.min(6*(i+1),size))
          .map(p=>({id:p.id,name:p.full_name}))
      }))
    });
    window.pendingRead = () => renderCard({
      roster:players.slice(0,18), game:published(17), me:players[17],
      onRefreshGame:()=>actions.push('refresh')
    });
    pendingRead();
    pendingRead();
  });
  assert.deepEqual(await page.evaluate(()=>actions),['refresh']);
  assert.equal(await page.locator('.yfm-published').count(),0);
  assert.doesNotMatch(await page.locator('article').innerText(),/חלוקה מחדש/);
  assert.doesNotMatch(await page.locator('.yfm-answer').innerText(),/קבוצה/);
  await page.evaluate(() => renderCard({roster:players.slice(0,18),game:published(18),me:players[17]}));
  assert.match(await page.locator('.yfm-answer').innerText(),/קבוצה ג׳/);
  assert.deepEqual(await page.evaluate(()=>publicLineup.map(t=>[t.players.length,!!t.opens_match])),[[6,true],[6,false],[6,true]]);
  assert.ok(await page.evaluate(()=>publicLineup[2].players.some(p=>p.id==='p18')));
  await fits();
  await page.evaluate(() => renderCard({roster:players.slice(0,19),game:published(18),me:players[18]}));
  assert.match(await page.locator('.yfm-answer').innerText(),/המתנה/);
  assert.doesNotMatch(await page.locator('.yfm-answer').innerText(),/קבוצה/);
});

test('manager sees where new registrations go for partial and full published rosters', async () => {
  for (const n of [17,18]){
    await page.evaluate(n=>renderCard({pane:'roster',isAdmin:true,
      game:{...game,teams:LeagueBalance.split(players.slice(0,n))},
      roster:players.slice(0,n),freePlayers:players.slice(n)}),n);
    await page.getByRole('combobox',{name:/להוספה/}).selectOption('p20');
    const text=await page.locator('.yfm-admin-content').innerText();
    assert.match(text,n===17?/אוטומטית לקבוצה עם הכי מעט שחקנים/:/הסגל מלא.*לספסל/);
    await fits();
  }
});

test('admin add and remove keep the player ID and player object contracts, including the bench', async () => {
  await page.evaluate(() => renderCard({
    roster: players.slice(0, 18), waitlist: players.slice(18, 19), freePlayers: players.slice(19),
    isAdmin: true, onAdminAdd: (game, id) => actions.push([game.id, id]),
    onAdminRemove: (game, player) => actions.push([game.id, player.id, player.full_name])
  }));
  await page.locator('summary').first().click();
  await page.getByRole('combobox', { name: /להוספה/ }).selectOption('p20');
  await button('הוסף').click();
  assert.deepEqual(await last(), ['a1', 'p20']);
  await page.getByRole('combobox', { name: /להסרה/ }).selectOption('p19');
  await button('הסר').click();
  assert.deepEqual(await last(), ['a1', 'p19', 'שחקן 19']);
});

test('confirmed attendance offers ratings before the roster and ignores legacy player roles', async () => {
  const cta = button(/דירוג שחקנים/);
  await page.evaluate(() => renderCard());
  assert.equal(await cta.count(), 0);
  await page.evaluate(() => renderCard({ roster: players.slice(0, 18), waitlist: players.slice(18), me: players[18] }));
  assert.equal(await cta.count(), 0);
  await page.evaluate(() => renderCard({ roster: players.slice(0, 18) }));
  const text = await page.locator('article').innerText();
  assert.doesNotMatch(text, /שוער|🧤/);
  assert.ok(text.indexOf('נרשמת למשחק') < text.indexOf('דירוג שחקנים'));
  assert.ok(text.indexOf('דירוג שחקנים') < text.indexOf('נרשמו למשחק'));
  await cta.click();
  assert.deepEqual(await last(), ['rate']);
  await page.evaluate(() => renderCard({ roster: players.slice(0, 18), onRate: undefined }));
  assert.equal(await cta.count(), 0);
});

test('admin preview updates average ages on swaps and rejects changed ages on refresh', async () => {
  await page.evaluate(() => renderSplit(3));
  const groups = page.getByRole('dialog').getByRole('group');
  const groupFor = n => groups.filter({ hasText: 'שחקן ' + n });
  const first = groups.getByRole('heading').nth(0);
  const rating = await first.innerText();
  assert.match(rating, /★/);
  assert.match(await groupFor(1).innerText(), /גיל ממוצע\s+21\.0/);
  assert.match(await groupFor(2).innerText(), /גיל ממוצע\s+38\.0/);
  assert.match(await groupFor(3).innerText(), /גיל ממוצע\s+—/);
  const original = await groupFor(1).getAttribute('aria-label');
  await groupFor(1).getByRole('button').click();
  await groupFor(2).getByRole('button').click();
  assert.match(await page.getByRole('group', { name: original }).innerText(), /גיל ממוצע\s+38\.0/);
  assert.match(await groupFor(1).innerText(), /גיל ממוצע\s+21\.0/);
  await fits();
  await page.evaluate(() => renderSplit(3, { roster: [{ ...players[0], age: 22 }, players[1], players[2]] }));
  assert.equal(await button(/שמור.*נעל/).isDisabled(), true);
  await button(/ערבב/).click();
  assert.match(await groupFor(1).innerText(), /גיל ממוצע\s+22\.0/);
});

test('public views and WhatsApp receive no age, dominant foot or personal rating from legacy team data', async () => {
  await page.evaluate(() => {
    const teams = players.slice(0, 3).map(p => ({
      name: p.full_name, avg: 3, avgAge: 27.5,
      players: [{ id: p.id, name: p.full_name, age: p.age, strong_foot: p.strong_foot, r: 4.7, rated: true }]
    }));
    renderCard({ game: { ...game, teams }, roster: players.slice(0, 3) });
  });
  for (const teams of await page.evaluate(() => [publicLineup, sharedLineup])) {
    assert.equal(teams.length, 3);
    for (const t of teams) {
      assert.deepEqual(Object.keys(t).sort(), ['name', 'players']);
      assert.deepEqual(Object.keys(t.players[0]).sort(), ['id', 'name']);
    }
  }
  const href = await page.getByRole('link', { name: /שתף.*קבוצות/ }).getAttribute('href');
  assert.equal(new URL(href).searchParams.get('text'), 'שחקן 1\nשחקן 2\nשחקן 3');
  assert.doesNotMatch(await page.locator('article').innerText(), /גיל ממוצע|4\.7|27\.5|left/);
});
