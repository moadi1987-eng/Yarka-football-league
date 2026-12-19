// Isolated touch/keyboard checks. Uses the local React 18 and Playwright test dependencies.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const file = name => path.resolve(__dirname, '..', name);
const scores = [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];
const failures = [];
let browser, page;

before(async () => {
  assert.ok(fs.existsSync(file('rating-input.js')), 'Missing half-star selector');
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport: { width: 270, height: 460 }, hasTouch: true });
  page.setDefaultTimeout(2000);
  page.on('pageerror', error => failures.push(error.message));
  await page.route('**/*', route => route.abort());
  const base = fs.readFileSync(file('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.setContent('<html lang="he" dir="rtl"><meta charset="utf-8">' + base +
    '<button id="before">לפני</button><main></main><button id="after">אחרי</button></html>');
  for (const lib of ['react', 'react-dom']) {
    await page.addScriptTag({ path: path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js') });
  }
  await page.addStyleTag({ path: file('rating-input.css') });
  await page.addScriptTag({ path: file('rating-input.js') });
  await page.evaluate(() => {
    const root = ReactDOM.createRoot(document.querySelector('main'));
    window.render = (value, disabled = false) => ReactDOM.flushSync(() => root.render(
      React.createElement(LeagueRatingInput, { value, disabled, onRate: score => {
        window.ratings.push(score);
        window.render(score);
      } })
    ));
  });
});

beforeEach(async () => {
  await page.setViewportSize({ width: 270, height: 460 });
  await page.evaluate(() => {
    window.ratings = [];
    window.render(undefined);
    document.querySelector('#before').focus();
  });
});

after(async () => {
  await browser?.close();
  assert.deepEqual(failures, []);
});

const choice = n => page.getByRole('radio', { name: 'דירוג ' + n + ' מתוך 5', exact: true });
const changes = () => page.evaluate(() => ratings);

test('a touch on each RTL star region selects one exact number, starting at one', async () => {
  assert.equal(await page.getByRole('radiogroup').count(), 1);
  assert.equal(await page.getByRole('radio').count(), 9);
  assert.equal(await page.getByRole('radio', { checked: true }).count(), 0);
  let right = Infinity;
  for (const score of scores) {
    const option = choice(score);
    const rect = await option.boundingBox();
    assert.ok(rect.width >= 23.9 && rect.height >= 44, 'tap area too small for ' + score);
    assert.ok(rect.x + rect.width <= right + 0.1, 'overlapping or reversed RTL choices');
    right = rect.x;
    // Tap the star itself, above the score label.
    await page.touchscreen.tap(rect.x + rect.width / 2, rect.y + 16);
    assert.equal(await option.isChecked(), true);
    assert.equal(await page.locator('output').innerText(), String(score));
  }
  assert.deepEqual(await changes(), scores);
});

test('keyboard focus enters at the current rating, moves by half a star and tabs out once', async () => {
  await page.evaluate(() => render(3));
  await page.keyboard.press('Tab');
  assert.ok(await choice(3).evaluate(el => el === document.activeElement));
  for (const [key, expected] of [['ArrowLeft', 3.5], ['ArrowRight', 3], ['ArrowUp', 3.5],
    ['ArrowDown', 3], ['Home', 1], ['End', 5]]) {
    await page.keyboard.press(key);
    assert.ok(await choice(expected).evaluate(el => el === document.activeElement));
    assert.equal(await choice(expected).isChecked(), true);
  }
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'after');
  assert.deepEqual(await changes(), [3.5, 3, 3.5, 3, 1, 5]);
});

test('Space and Enter choose an unrated score, while disabled rows cannot submit', async () => {
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await choice(4.5).focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await changes(), [1, 4.5]);
  await page.evaluate(() => render(2.5, true));
  assert.equal(await choice(2.5).isChecked(), true);
  assert.equal(await choice(3).isDisabled(), true);
  await choice(3).evaluate(el => el.click());
  assert.deepEqual(await changes(), [1, 4.5]);
  assert.equal(await page.locator('output').innerText(), '2.5');
});

test('controlled ratings render one RTL half-star and fit very narrow player cards', async () => {
  await page.evaluate(() => render('3.5'));
  assert.equal(await choice(3.5).isChecked(), true);
  assert.equal(await page.locator('output').innerText(), '3.5');
  const stars = page.locator('main svg');
  assert.equal(await stars.count(), 5);
  const clips = await stars.evaluateAll(items => items.map(el => getComputedStyle(el.lastElementChild).clipPath));
  assert.deepEqual(clips.slice(0, 3), ['none', 'none', 'none']);
  assert.equal(clips[3], 'inset(0px 0px 0px 50%)');
  for (const width of [200, 240, 270, 540]) {
    await page.setViewportSize({ width, height: 460 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll('main button, main output')].every(el => {
        const box = el.getBoundingClientRect();
        return box.left >= -0.1 && box.right <= innerWidth + 0.1 && el.scrollWidth <= el.clientWidth + 1;
      })), 'overflow at ' + width + 'px');
  }
});

test('a pending save preserves keyboard focus without accepting another score', async () => {
  await page.evaluate(() => render(3.5));
  await page.keyboard.press('Tab');
  await page.evaluate(() => render(3.5, true));
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  assert.deepEqual(await changes(), []);
  await page.evaluate(() => render(3.5, false));
  assert.ok(await choice(3.5).evaluate(el => el === document.activeElement));
  await page.keyboard.press('ArrowLeft');
  assert.deepEqual(await changes(), [4]);
});

test('a hover previews a half-star without saving and leaving restores the stored score', async () => {
  await page.evaluate(() => render(2));
  await choice(4.5).hover();
  assert.equal(await page.locator('output').innerText(), '4.5');
  assert.equal(await choice(2).isChecked(), true);
  await page.mouse.move(0, 0);
  assert.equal(await page.locator('output').innerText(), '2');
  assert.deepEqual(await changes(), []);
});
