// Exercise the report's reload contract separately from the app's identity and route handling.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const errors = [];
let browser, page;

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage();
  page.setDefaultTimeout(2200);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><main></main></html>' }));
  await page.goto('https://league.example/');
});
beforeEach(() => page.evaluate(() => history.replaceState(null, '')));
after(async () => {
  await browser?.close();
  assert.deepEqual(errors, []);
});

async function reload(result = 'initial') {
  await page.reload();
  for (const lib of ['react', 'react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js') });
  }
  await page.addScriptTag({ path: path.resolve(__dirname, '..', 'resume.js') });
  await page.addScriptTag({ path: path.resolve(__dirname, '..', 'rating-progress.js') });
  await page.evaluate(result => {
    const db = { async rpc(name) {
      if (name !== 'admin_rating_progress') throw Error('Unexpected request');
      if (result === 'denied') return { error: { message: 'Private backend error' } };
      return { data: [
        { id: 'p1', full_name: 'אמיר', rated_ids: ['p2'] },
        { id: 'p2', full_name: result === 'fresh' ? 'דניאל' : 'דני', rated_ids: ['p3'], phone: 'private' },
        { id: 'p3', full_name: 'יוסף', rated_ids: [] }
      ] };
    } };
    function Report() {
      const page = LeagueResume.usePage('progress',null,'manager',null);
      return React.createElement(LeagueResume.Provider, { value:page }, React.createElement(LeagueRatingProgress, { db }));
    }
    ReactDOM.createRoot(document.querySelector('main')).render(React.createElement(Report));
  }, result);
  await page.getByRole(result === 'denied' ? 'alert' : 'searchbox').waitFor();
}

const button = name => page.getByRole('button', { name });

test('a manager reload restores direction, filter and expanded ID using fresh data and an empty search', async () => {
  await reload();
  await button('דירוגים שקיבלו').click();
  await button(/קיבלו מחלקם/).click();
  await page.getByRole('searchbox').fill('דני');
  await button(/דני/).click();
  assert.deepEqual(await page.evaluate(() => history.state.data), {
    'progress.mode': 'received', 'progress.filter': 2, 'progress.expanded': 'p2'
  });
  await reload('fresh');
  assert.equal(await page.getByRole('searchbox').inputValue(), '');
  assert.equal(await button('דירוגים שקיבלו').getAttribute('aria-pressed'), 'true');
  assert.equal(await button(/קיבלו מחלקם/).getAttribute('aria-pressed'), 'true');
  assert.equal(await button(/דניאל/).getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('[aria-expanded]').count(), 2);
  await button(/דניאל/).click();
  await reload();
  assert.equal(await button(/דני/).getAttribute('aria-expanded'), 'false');
});

test('invalid saved controls fall back to all approved players and no unrelated expanded row', async () => {
  await page.evaluate(() => history.replaceState({
    appNav:true,version:1,path:'/',view:'progress',game:null,owner:'manager',data:{
    'progress.mode': '__proto__', 'progress.filter': 9, 'progress.expanded': 'unapproved' }
  }, ''));
  await reload();
  assert.equal(await button('דירוגים שנתנו').getAttribute('aria-pressed'), 'true');
  assert.equal(await button(/הכול/).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[aria-expanded]').count(), 3);
  assert.equal(await page.locator('[aria-expanded=true]').count(), 0);
});

test('a previous row selection cannot display anything if a fresh manager request is denied', async () => {
  await reload();
  await button(/דני/).click();
  await reload('denied');
  assert.doesNotMatch(await page.locator('main').innerText(), /אמיר|דני|יוסף|private/i);
  assert.equal(await page.locator('[aria-expanded]').count(), 0);
});
