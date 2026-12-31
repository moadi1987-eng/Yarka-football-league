const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

test('Chrome dispatches field notifications to a background worker with no site tab', {timeout: 45000}, async t => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'admin-push-sw.js'));
  const host = '127.0.0.1';
  const server = http.createServer((req, res) => {
    if (req.url === '/admin-push-sw.js') {
      res.setHeader('content-type', 'application/javascript');
      return res.end(script);
    }
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><title>Local worker test</title>');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  const origin = 'http://' + host + ':' + server.address().port;
  let browser;
  t.after(async () => {
    server.close();
    await browser?.close();
  });
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || undefined, args: ['--disable-background-networking']
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const registration = Promise.withResolvers();
  cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    const found = registrations.find(item => item.scopeURL === origin + '/');
    if (found) registration.resolve(found.registrationId);
  });
  await cdp.send('ServiceWorker.enable');
  await page.goto(origin);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/admin-push-sw.js');
    await navigator.serviceWorker.ready;
  });
  const registrationId = await registration.promise;
  const [worker] = context.serviceWorkers();
  assert.ok(worker, 'service worker registration failed');
  // Keep the real browser event and client lifecycle. Do not show OS alerts,
  // ask for notification permission or open any real decision page.
  await worker.evaluate(() => {
    self.notices = [];
    self.opened = [];
    self.registration.showNotification = async (title, options) => self.notices.push({ title, options });
    self.clients.openWindow = async url => self.opened.push(url);
  });
  await page.goto('about:blank');
  const tabs = await worker.evaluate(async () =>
    (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).length);
  assert.equal(tabs, 0);

  const id = 'db456789-1000-4000-8000-133456789abc';
  const slot = { club: 'אריות ירכא', club_id: 2, weekday: 3, start: '20:00', end: '22:00' };
  const cases = [
    ['field_request', '2027-01-06', /חדשה/],
    ['field_approved', null, /אושרה/],
    ['field_rejected', null, /נדחתה/]
  ];
  for (const [activity, date, outcome] of cases) {
    const payload = { id, kind: 'booking', activity, field_request: { ...slot, date } };
    await cdp.send('ServiceWorker.deliverPushMessage', { origin, registrationId, data: JSON.stringify(payload) });
    const notice = await worker.evaluate(async () => {
      const deadline = Date.now() + 5000;
      while (!self.notices.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      return self.notices.shift();
    });
    assert.ok(notice, 'missing background notification for ' + activity);
    assert.match(notice.options.body, outcome);
    assert.match(notice.options.body, date ? /06\/01\/2027/ : /בכל יום רביעי/);
    const opened = await worker.evaluate(async notification => {
      const event = new Event('notificationclick');
      let work;
      Object.assign(event, {
        notification: { data: notification.data, close() {} },
        action: notification.actions?.[0].action,
        waitUntil: promise => { work = promise; }
      });
      self.dispatchEvent(event);
      await work;
      return self.opened.splice(0);
    }, notice.options);
    assert.deepEqual(opened, [origin + '/?club=2&alert=' + id]);
  }
});
