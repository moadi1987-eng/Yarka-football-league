const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const key = require('node:crypto').createECDH('prime256v1').generateKeys();
const script = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const endpoint = 'https://push.example.test/endpoint';
const json = { endpoint, keys: { p256dh: 'test-public', auth: 'test-auth' } };

function device({ permission = 'default', answer = 'granted', subscribed = false, reminders = false,
  enabled = subscribed, fail, userAgent = 'Desktop', standalone = false } = {}) {
  const log = [];
  const subscription = {
    endpoint, toJSON: () => json,
    async unsubscribe() {
      log.push('unsubscribe');
      if (fail === 'unsubscribe') throw Error('Offline');
      subscribed = false;
      return true;
    }
  };
  const registration = { pushManager: {
    async getSubscription() { return subscribed ? subscription : null; },
    async subscribe(options) {
      log.push('subscribe');
      assert.equal(options.userVisibleOnly, true);
      assert.deepEqual(Buffer.from(options.applicationServerKey), key);
      subscribed = true;
      return subscription;
    }
  }};
  const sw = {
    async getRegistration() { return subscribed ? registration : undefined; },
    async register(url) { log.push('register'); assert.equal(url, '/admin-push-sw.js'); return registration; },
    ready: Promise.resolve(registration)
  };
  const window = {
    isSecureContext: true, PushManager: function () {}, MessageChannel, Uint8Array, atob, setTimeout, clearTimeout,
    navigator: { serviceWorker: sw, userAgent, standalone },
    Notification: {
      permission,
      async requestPermission() {
        log.push('request');
        this.permission = answer;
        return answer;
      }
    }
  };
  window.window = window;
  vm.runInNewContext(script('admin-push.js'), window);
  const db = {
    async rpc(name, args) {
      log.push(name);
      if (fail === name) return { error: { message: 'Offline' } };
      if (name === 'admin_push_key') return { data: key.toString('base64url') };
      if (name === 'admin_push_subscribe') {
        assert.deepEqual(structuredClone(args), { p_subscription: json });
        enabled = true;
        return { data: true };
      } else {
        assert.deepEqual(structuredClone(args), { p_endpoint: endpoint });
        if (name === 'league_reminders_active') return { data: reminders };
        if (name === 'admin_push_enabled') return { data: enabled };
        assert.equal(name, 'admin_push_unsubscribe');
        enabled = false;
      }
      return { data: null, error: null };
    }
  };
  return { api: window.LeaguePush, window, log, db, subscribed: () => subscribed };
}

test('checking status neither prompts nor registers a worker, even at login', async () => {
  const d = device();
  assert.equal(await d.api.status(d.db), 'off');
  d.window.Notification.permission = 'granted';
  assert.equal(await d.api.status(d.db), 'off');
  assert.deepEqual(d.log, []);
  for (const enabled of [true, false]) {
    const current = device({ permission: 'granted', subscribed: true, enabled });
    assert.equal(await current.api.status(current.db), enabled ? 'on' : 'off');
    assert.deepEqual(current.log, ['admin_push_enabled']);
  }
});

test('a click prompts immediately, subscribes with the supplied VAPID key, then enables status', async () => {
  const d = device();
  const result = d.api.toggle(d.db, 'off');
  assert.deepEqual(d.log, ['request']);
  assert.equal(await result, 'on');
  assert.equal(await d.api.status(d.db), 'on');
  assert.equal(d.log.filter(x => x === 'subscribe').length, 1);
  assert.ok(d.log.includes('admin_push_subscribe'));
});

test('a dismissed or denied prompt cannot create a subscription', async () => {
  for (const answer of ['default', 'denied']) {
    const d = device({ answer });
    assert.equal(await d.api.toggle(d.db, 'off'), answer === 'denied' ? 'denied' : 'off');
    assert.deepEqual(d.log, ['request']);
  }
  const d = device({ permission: 'denied' });
  assert.equal(await d.api.status(d.db), 'denied');
  assert.equal(await d.api.toggle(d.db, 'off'), 'denied');
  assert.deepEqual(d.log, []);
});

test('iOS requires Home Screen mode and unsupported browsers do not prompt', async () => {
  const d = device({ userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit Safari' });
  assert.equal(await d.api.status(d.db), 'install');
  assert.equal(await d.api.toggle(d.db, 'off'), 'install');
  d.window.navigator.standalone = true;
  assert.equal(await d.api.status(d.db), 'off');
  delete d.window.PushManager;
  assert.equal(await d.api.toggle(d.db, 'off'), 'unsupported');
  assert.deepEqual(d.log, []);
});

test('reactivation saves a local subscription missing on the server without a second prompt', async () => {
  const d = device({ permission: 'granted', subscribed: true, enabled: false });
  assert.equal(await d.api.toggle(d.db, 'off'), 'on');
  assert.equal(await d.api.status(d.db), 'on');
  assert.ok(!d.log.includes('subscribe') && !d.log.includes('request'));
});

test('a rotated server key replaces the stale endpoint once even on a double click', async () => {
  const d = device({ permission: 'granted', subscribed: true, enabled: false });
  const { pushManager } = await d.window.navigator.serviceWorker.ready;
  const old = await pushManager.getSubscription();
  const previous = require('node:crypto').createECDH('prime256v1').generateKeys();
  old.options = { applicationServerKey: Uint8Array.from(previous).buffer };
  const results = await Promise.all([d.api.toggle(d.db, 'off'), d.api.toggle(d.db, 'off')]);
  assert.deepEqual(results, ['on', 'on']);
  for (const action of ['unsubscribe', 'admin_push_unsubscribe', 'subscribe', 'admin_push_subscribe']) {
    assert.equal(d.log.filter(x => x === action).length, 1);
  }
});

test('failed or missing server configuration does not leave a new subscription behind', async () => {
  for (const fail of ['admin_push_key', 'admin_push_subscribe']) {
    const d = device({ permission: 'granted', fail });
    assert.equal(await d.api.toggle(d.db, 'off'), 'error');
    assert.equal(d.subscribed(), false);
  }
  const d = device({ permission: 'granted' });
  assert.equal(await d.api.toggle({ rpc: async () => ({ data: null }) }, 'off'), 'error');
  assert.ok(!d.log.includes('subscribe'));
});

test('opt-out and explicit logout remove both copies without prompting or registering', async () => {
  for (const logout of [false, true]) {
    const d = device({ permission: 'granted', subscribed: true });
    if (logout) await d.api.disconnect(d.db);
    else assert.equal(await d.api.toggle(d.db, 'on'), 'off');
    assert.equal(d.subscribed(), false);
    assert.deepEqual(d.log.sort(), ['admin_push_unsubscribe', 'league_reminders_active', 'unsubscribe']);
    assert.equal(await d.api.status(d.db), 'off');
  }
});

test('logout tries both removals even if one fails and cancels a pending opt-in', async () => {
  for (const fail of ['admin_push_unsubscribe', 'unsubscribe']) {
    const d = device({ permission: 'granted', subscribed: true, fail });
    await d.api.disconnect(d.db);
    assert.deepEqual(d.log.sort(), ['admin_push_unsubscribe', 'league_reminders_active', 'unsubscribe']);
    assert.equal(await d.api.status(d.db), 'off');
  }
  const d = device();
  const enabling = d.api.toggle(d.db, 'off');
  await d.api.disconnect(d.db);
  assert.notEqual(await enabling, 'on');
  assert.equal(d.subscribed(), false);
});

test('signing out or turning off manager alerts preserves active reminders on the same device', async () => {
  for (const logout of [true, false]) {
    const d = device({ permission: 'granted', subscribed: true, reminders: true });
    assert.equal(await (logout ? d.api.disconnect(d.db) : d.api.toggle(d.db, 'on')), 'off');
    assert.equal(d.subscribed(), true);
    assert.equal(await d.api.status(d.db), 'off');
    assert.ok(!d.log.includes('unsubscribe'));
  }
  const unavailable = device({ permission: 'granted', subscribed: true, fail: 'league_reminders_active' });
  assert.equal(await unavailable.api.disconnect(unavailable.db), 'off');
  assert.equal(unavailable.subscribed(), true);
  assert.equal(await unavailable.api.status(unavailable.db), 'off');
});

test('a late save after explicit logout is undone on both sides', async () => {
  const d = device({ permission: 'granted' });
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const db = { async rpc(name, args) {
    if (name === 'admin_push_subscribe') { started.resolve(); await resume.promise; }
    return d.db.rpc(name, args);
  }};
  const enrolling = d.api.toggle(db, 'off');
  await started.promise;
  await d.api.disconnect(db);
  resume.resolve();
  assert.equal(await enrolling, 'off');
  assert.equal(d.subscribed(), false);
  assert.equal((await db.rpc('admin_push_enabled', { p_endpoint: endpoint })).data, false);
});

const id = '32143214-5678-42bc-a234-123456789abc';
const origin = 'https://league.example.test';
const target = origin + '/?alert=' + id;

test('bench opt-in requests permission only on click, binds to one player and game, and reuses the device', async () => {
  const d = device();
  const phone = '0501234567';
  const calls = [];
  const db = { async rpc(name, args) {
    calls.push([name, structuredClone(args)]);
    if (name === 'league_reminder_key') return { data: key.toString('base64url') };
    return { data: true };
  }};
  assert.equal(await d.api.benchStatus(db, id, phone), 'off');
  assert.equal(await d.api.toggleBench(db, id, '', 'off'), 'error');
  assert.equal(await d.api.toggleBench(db, id, phone, 'busy'), 'error');
  assert.deepEqual(d.log, []);
  assert.deepEqual(calls, []);
  const enabling = d.api.toggleBench(db, id, phone, 'off');
  assert.deepEqual(d.log, ['request']);
  assert.deepEqual(await Promise.all([enabling, d.api.toggleBench(db, id, phone, 'off')]), ['on', 'on']);
  const registration = await d.window.navigator.serviceWorker.getRegistration('/');
  let refreshed = 0;
  registration.update = async () => { refreshed++; };
  assert.equal(await d.api.benchStatus(db, id, phone), 'on');
  assert.equal(refreshed, 1);
  assert.equal(await d.api.toggleBench(db, id, phone, 'on'), 'off');
  assert.deepEqual(calls, [
    ['league_reminder_key', undefined],
    ['league_bench_subscribe', { p_game: id, p_phone: phone, p_subscription: json }],
    ['league_bench_enabled', { p_game: id, p_phone: phone, p_endpoint: endpoint }],
    ['league_bench_cancel', { p_game: id, p_phone: phone, p_endpoint: endpoint }]
  ]);
  assert.deepEqual(d.log, ['request', 'register', 'subscribe']);
  assert.equal(d.subscribed(), true);
});

test('post-game reminders prompt only on a click and save the phone without a game or manager credential', async () => {
  const d = device(), phone = '0501234567';
  const registration = await d.window.navigator.serviceWorker.ready;
  registration.active = worker().active;
  const calls = [];
  const db = { async rpc(name, args) {
    calls.push([name, structuredClone(args)]);
    return { data: name === 'league_reminder_key' ? key.toString('base64url') : true };
  }};
  assert.equal(await d.api.reportStatus(db, phone), 'off');
  assert.equal(await d.api.toggleReport(db, '', 'off'), 'error');
  assert.equal(await d.api.toggleReport(db, phone, 'busy'), 'error');
  assert.deepEqual(d.log, []);
  assert.deepEqual(calls, []);
  const enabling = d.api.toggleReport(db, phone, 'off');
  assert.deepEqual(d.log, ['request']);
  assert.deepEqual(await Promise.all([enabling, d.api.toggleReport(db, phone, 'off')]), ['on', 'on']);
  assert.equal(await d.api.reportStatus(db, phone), 'on');
  assert.equal(await d.api.toggleReport(db, phone, 'on'), 'off');
  assert.deepEqual(calls, [
    ['league_reminder_key', undefined],
    ['league_report_subscribe', { p_phone: phone, p_subscription: json }],
    ['league_report_subscribed', { p_phone: phone, p_endpoint: endpoint }],
    ['league_report_unsubscribe', { p_phone: phone, p_endpoint: endpoint }]
  ]);
  assert.deepEqual(d.log, ['request', 'register', 'subscribe']);
  assert.equal(d.subscribed(), true);
});

test('report status and player disconnect use only the selected phone and keep the shared device alive', async () => {
  const d = device({ permission: 'granted', subscribed: true });
  const calls = [], phone = '0501234567', other = '0501234568';
  const db = { async rpc(name, args) {
    calls.push([name, structuredClone(args)]);
    return { data: args.p_phone === phone };
  }};
  assert.equal(await d.api.reportStatus(db, other), 'off');
  assert.equal(await d.api.reportStatus(db, phone), 'on');
  assert.equal(await d.api.disconnectReport(db, phone), 'off');
  assert.deepEqual(calls, [
    ['league_report_subscribed', { p_phone: other, p_endpoint: endpoint }],
    ['league_report_subscribed', { p_phone: phone, p_endpoint: endpoint }],
    ['league_report_unsubscribe', { p_phone: phone, p_endpoint: endpoint }]
  ]);
  assert.deepEqual(d.log, []);
  assert.ok(d.subscribed());
});

test('report subscriptions require a worker that recognizes the report link before saving', async () => {
  const d = device({ permission: 'granted', subscribed: true }), phone = '0501234567';
  const registration = await d.window.navigator.serviceWorker.ready;
  const calls = [], handshakes = [];
  registration.active = { state: 'activated', postMessage(data, [port]) {
    handshakes.push(structuredClone(data));
    port.postMessage('league-push-receipt-v1');
  }};
  registration.update = async () => { throw Error('Offline'); };
  const db = { async rpc(name) {
    calls.push(name);
    return { data: name === 'league_reminder_key' ? key.toString('base64url') : true };
  }};
  assert.equal(await d.api.toggleReport(db, phone, 'off'), 'worker');
  assert.deepEqual(handshakes[0], { type: 'league-push-capabilities', feature: 'report' });
  assert.ok(!calls.includes('league_report_subscribe'));
  registration.update = async () => { registration.active = worker().active; };
  assert.equal(await d.api.toggleReport(db, phone, 'off'), 'on');
  assert.equal(calls.filter(name => name === 'league_report_subscribe').length, 1);
  assert.ok(d.subscribed());
  assert.ok(!d.log.some(action => ['request', 'subscribe', 'unsubscribe'].includes(action)));
});

test('rejected, unavailable and invalid report subscriptions never disable other notifications', async () => {
  const phone = '0501234567';
  for (const [answer, expected] of [['denied','denied'],['default','off']]) {
    const d = device({ answer });
    assert.equal(await d.api.toggleReport(d.db, phone, 'off'), expected);
    assert.deepEqual(d.log, ['request']);
  }
  for (const failure of [{ data: null }, { error: { message: 'Offline' } }]) {
    const d = device({ subscribed: true, permission: 'granted' });
    (await d.window.navigator.serviceWorker.ready).active = worker().active;
    const db = { async rpc(name) {
      return name === 'league_reminder_key' ? { data: key.toString('base64url') } : failure;
    }};
    assert.equal(await d.api.reportStatus(db, phone), 'error');
    for (const state of ['on', 'off']) assert.equal(await d.api.toggleReport(db, phone, state), 'error');
    assert.ok(d.subscribed());
    assert.ok(!d.log.includes('unsubscribe'));
  }
});

test('manager logout during bench enrollment cannot revoke that player subscription', async () => {
  const d = device({ subscribed: true, permission: 'granted' });
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const db = { async rpc(name, args) {
    if (name === 'league_reminder_key') return { data: key.toString('base64url') };
    if (name === 'league_bench_subscribe') { started.resolve(); await resume.promise; return { data: true }; }
    return d.db.rpc(name, args);
  }};
  const optIn = d.api.toggleBench(db, id, '0501234567', 'off');
  await started.promise;
  assert.equal(await d.api.disconnect(db), 'off');
  resume.resolve();
  assert.equal(await optIn, 'on');
  assert.ok(d.subscribed());
  assert.ok(!d.log.some(name => ['subscribe', 'request', 'unsubscribe'].includes(name)));
});

test('a failed or denied bench opt-in never disables the shared endpoint or reports success', async () => {
  const phone = '0501234567';
  const denied = device({ answer: 'denied' });
  assert.equal(await denied.api.toggleBench(denied.db, id, phone, 'off'), 'denied');
  assert.deepEqual(denied.log, ['request']);
  const d = device({ subscribed: true, permission: 'granted' });
  const db = { async rpc(name) {
    return { data: name === 'league_reminder_key' ? key.toString('base64url') : null };
  }};
  assert.equal(await d.api.benchStatus(db, id, phone), 'error');
  for (const state of ['on','off']) assert.equal(await d.api.toggleBench(db, id, phone, state), 'error');
  assert.ok(d.subscribed());
});

test('an outdated logout check cannot revoke a bench opt-in completed while that check was in flight', async () => {
  const d = device({ subscribed: true, permission: 'granted' });
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const db = { async rpc(name, args) {
    if (name === 'league_reminders_active') { started.resolve(); await resume.promise; return { data: false }; }
    if (name === 'league_reminder_key') return { data: key.toString('base64url') };
    if (name === 'league_bench_subscribe') return { data: true };
    return d.db.rpc(name, args);
  }};
  const signingOut = d.api.disconnect(db);
  await started.promise;
  assert.equal(await d.api.toggleBench(db, id, '0501234567', 'off'), 'on');
  resume.resolve();
  assert.equal(await signingOut, 'off');
  assert.ok(d.subscribed());
});

function worker(windows = [], maxActions = 0, overrides = {}) {
  const events = {}, notices = [], opened = [], requests = [];
  let activated = false;
  const self = {
    Notification: { maxActions },
    async skipWaiting() { activated = true; },
    location: new URL(origin + '/admin-push-sw.js'),
    registration: { showNotification: async (title, options) => notices.push({ title, options }) },
    clients: { matchAll: async () => windows, openWindow: async url => opened.push(url) },
    addEventListener: (type, handler) => { events[type] = handler; }
  };
  const fetch = async (url, options) => { requests.push({ url, options }); };
  vm.runInNewContext(script('admin-push-sw.js'), {
    self, URL, fetch, AbortController, setTimeout, clearTimeout, ...overrides
  });
  async function dispatch(type, data) {
    let work;
    events[type]({ ...data, waitUntil: task => { work = task; } });
    await work;
  }
  return {
    events, notices, opened, requests, registration: self.registration,
    active: { state: 'activated', postMessage(data, ports) { events.message({ data, ports }); } },
    install: async () => { await dispatch('install', {}); return activated; },
    push: payload => dispatch('push', { data: { json: () => JSON.parse(payload) } }),
    click: data => dispatch('notificationclick', { notification: { data, close() {} } })
  };
}

test('the updated worker can handle reminders without first closing every existing league tab', async () => {
  const w = worker();
  assert.deepEqual(Object.keys(w.events).sort(), ['install', 'message', 'notificationclick', 'push']);
  assert.equal(await w.install(), true);
  assert.deepEqual(w.notices, []);
  assert.deepEqual(w.opened, []);
});

test('worker handles real push and click events and never includes personal payload fields', async () => {
  const w = worker();
  for (const kind of ['player', 'member', 'booking', 'signup']) {
    await w.push(JSON.stringify({ id, kind, name: 'DO_NOT_SHOW', body: 'DO_NOT_SHOW', url: 'https://evil.test' }));
  }
  assert.equal(w.notices.length, 4);
  assert.equal(w.notices[3].options.body, 'הרשמה חדשה למשחק');
  for (const n of w.notices) {
    assert.equal(n.title, 'ירכא ליג');
    assert.match(n.title + n.options.body, /[א-ת]/);
    assert.doesNotMatch(JSON.stringify(n), /DO_NOT_SHOW|evil/);
    assert.ok(n.options.tag.includes(id));
    assert.equal(n.options.icon, '/league-icon.png');
    assert.deepEqual(structuredClone(n.options.data), { id });
  }
});

const fieldSlot = {club:'אריות ירכא',club_id:2,date:'2027-01-06',weekday:3,start:'20:00',end:'22:00'};
const fieldTarget = origin + '/?club=2&alert=' + id;
test('a field request and both decisions open the correct club with no league tab, even without buttons', async () => {
  for (const [activity, message] of [
    ['field_request', /בקשת שריון חדשה/], ['field_approved', /אושרה/], ['field_rejected', /נדחתה/]
  ]) {
    for (const date of [fieldSlot.date,null]) {
      for (const maxActions of [0,2]) {
        const w = worker([],maxActions);
        await w.push(JSON.stringify({ id, kind:'booking', activity, url:'https://evil.test', name:'private',
          field_request:{...fieldSlot,date,phone:'private',title:'private'} }));
        assert.equal(w.notices.length,1);
        const {options}=w.notices[0];
        assert.match(options.body,message);
        assert.match(options.body,/אריות ירכא/);
        assert.match(options.body,date ? /06\/01\/2027/ : /בכל יום רביעי/);
        assert.match(options.body,/\u206620:00–22:00\u2069/);
        assert.doesNotMatch(JSON.stringify(options),/private|evil/);
        assert.deepEqual(structuredClone(options.data),{id,kind:'booking',club_id:2});
        assert.equal(options.actions?.[0].title,maxActions
          ? activity==='field_request' ? 'לבדיקת הבקשה' : 'לצפייה בהחלטה' : undefined);
        await w.click(options.data);
        assert.deepEqual(w.opened,[fieldTarget]);
        assert.deepEqual(w.requests,[]);
      }
    }
  }
});

test('field request clicks revalidate the club and alert IDs and reload stale decisions', async () => {
  const visits=[];
  const tab={url:fieldTarget,navigate:async url=>{visits.push(url);return tab;},focus:async()=>visits.push('focus')};
  const w=worker([tab],2);
  for (const club_id of [undefined,null,0,-5,'2&manage=1',[2],1.1,1e15]) {
    await w.click({id,kind:'booking',club_id});
    await w.push(JSON.stringify({id,kind:'booking',activity:'field_request',field_request:{...fieldSlot,club_id}}));
  }
  await w.click({id:id+'&approve=1',kind:'booking',club_id:2});
  assert.deepEqual(w.notices,[]);
  assert.deepEqual(w.opened,[]);
  assert.deepEqual(visits,[]);
  await w.click({id,kind:'booking',club_id:2});
  assert.deepEqual(visits,[fieldTarget,'focus']);
  assert.deepEqual(w.requests,[]);
});

test('field request navigation remains available when the device rejects action buttons', async () => {
  const w=worker([],2),seen=[];
  w.registration.showNotification=async (_,options)=>{
    seen.push(options);
    if(options.actions)throw Error('unsupported actions');
  };
  await w.push(JSON.stringify({id,kind:'booking',activity:'field_rejected',field_request:fieldSlot}));
  assert.equal(seen.length,2);
  assert.equal(seen[1].actions,undefined);
  assert.match(seen[1].body,/נדחתה/);
  await w.click(seen[1].data);
  assert.deepEqual(w.opened,[fieldTarget]);
  assert.deepEqual(w.requests,[]);
});

test('private confirmation and attendance actions open the matching manager alert', async () => {
  for (const [kind,body,label] of [
    ['confirmation_due',/עדיין לא אישרו/, 'בדיקת הסגל'], ['attendance_due',/חסרים סימוני נוכחות/, 'סימון נוכחות']
  ]) {
    const w=worker([],2);
    await w.push(JSON.stringify({id,kind,name:'private'}));
    assert.match(w.notices[0].options.body,body);
    assert.equal(w.notices[0].options.actions[0].title,label);
    await w.click(w.notices[0].options.data);
    assert.equal(w.opened[0],origin+'/?alert='+id);
  }
});

test('each roster and bench change opens its own private alert, with one WhatsApp action for a replacement', async () => {
  const changes = [
    ['signup', undefined, /הרשמה חדשה למשחק/],
    ['signup', 'bench_signup', /הרשמה חדשה לספסל/],
    ['signup', 'withdrawal', /ביטל.*למשחק/],
    ['signup', 'bench_withdrawal', /ביטל.*לספסל/],
    ['promotion', 'replacement', /ביטל.*מהספסל.*וואטסאפ/]
  ];
  for (const maxActions of [0, 2]) {
    const w = worker([], maxActions);
    for (const [index, [kind, activity, message]] of changes.entries()) {
      const alertId = id.slice(0, -1) + index;
      await w.push(JSON.stringify({ id: alertId, kind, activity, name: 'private', phone: 'private', url: 'https://evil.test' }));
      assert.equal(w.notices.length, index + 1);
      const { options } = w.notices[index];
      assert.match(options.body, message);
      assert.doesNotMatch(JSON.stringify(options), /private|evil/);
      assert.equal(options.tag, 'league-alert-' + alertId);
      if (maxActions && activity === 'replacement') {
        assert.equal(options.actions.length, 1);
        assert.equal(options.actions[0].action, 'share-promotion');
        assert.match(options.actions[0].title, /וואטסאפ/);
      } else assert.equal(options.actions, undefined);
      await w.click(options.data);
      assert.equal(w.opened[index], origin + '/?alert=' + alertId);
    }
    assert.deepEqual(w.requests, []);
  }
});

test('activity markers cannot change player alerts or supply arbitrary notification text', async () => {
  const w = worker([], 2);
  await w.push(JSON.stringify({ id, kind: 'bench', activity: 'bench_withdrawal' }));
  await w.push(JSON.stringify({ id, kind: 'signup', activity: 'replacement' }));
  await w.push(JSON.stringify({ id, kind: 'signup', activity: 'private' }));
  assert.match(w.notices[0].options.body, /נכנסת לסגל/);
  assert.equal(w.notices[0].options.actions[0].action, 'review-place');
  for (const { options } of w.notices.slice(1)) {
    assert.equal(options.body, 'הרשמה חדשה למשחק');
    assert.equal(options.actions, undefined);
  }
});

test('a reminder uses only a validated same-origin game link and its fixed Hebrew message', async () => {
  const w = worker();
  await w.push(JSON.stringify({ kind: 'reminder', id, url: 'https://evil.test', body: 'private' }));
  assert.equal(w.notices.length, 1);
  const notice = w.notices[0];
  assert.equal(notice.title, 'ירכא ליג');
  assert.equal(notice.options.body, '⚽ ההרשמה למשחק נפתחה! לחצו להרשמה');
  assert.doesNotMatch(JSON.stringify(notice), /private|evil/);
  await w.click(notice.options.data);
  await w.click({ id: id + '&admin=1', kind: 'reminder' });
  await w.push(JSON.stringify({ kind: 'reminder', id: id + '#bad' }));
  assert.equal(w.notices.length, 1);
  assert.deepEqual(w.opened, [origin + '/?game=' + id]);
});

test('the reporting worker advertises support while preserving the manager test handshake', () => {
  const w = worker(), replies = [];
  for (const feature of [undefined, 'report']) {
    w.active.postMessage({ type: 'league-push-capabilities', feature }, [{ postMessage: data => replies.push(data) }]);
  }
  assert.deepEqual(replies, ['league-push-receipt-v1', 'league-push-report-v1']);
});

test('report notifications keep private details out and open the matching profile with or without actions', async () => {
  for (const maxActions of [0, 2]) {
    const w = worker([], maxActions);
    for (const kind of ['reminder', 'bench', 'report']) {
      await w.push(JSON.stringify({ kind, id, phone: 'private', body: 'private', url: 'https://evil.test',
        activity: 'replacement', test: true, receipt: id }));
    }
    assert.equal(w.notices.length, 3);
    const { options } = w.notices.at(-1);
    assert.equal(options.tag, 'league-report-' + id);
    assert.equal(new Set(w.notices.map(n => n.options.tag)).size, 3);
    assert.match(options.body, /המשחק הסתיים.*אם שיחקתם.*שערים.*בישולים.*הצלות.*ניצחונות.*24 שעות/);
    assert.doesNotMatch(JSON.stringify(options), /private|evil|וואטסאפ/);
    assert.deepEqual(structuredClone(options.data), { id, kind: 'report' });
    assert.deepEqual(structuredClone(options.actions), maxActions
      ? [{ action: 'report-match', title: 'דיווח נתוני משחק' }] : undefined);
    await w.click(options.data);
    await w.click({ id: id + '&admin=1', kind: 'report' });
    await w.push(JSON.stringify({ id: id + '#bad', kind: 'report' }));
    assert.equal(w.notices.length, 3);
    assert.deepEqual(w.opened, [origin + '/?profile=1&report=' + id]);
    assert.deepEqual(w.requests, []);
  }
});

test('malformed push payloads and forged notification IDs cannot open links', async () => {
  const w = worker();
  for (const payload of ['bad', 'null', JSON.stringify({ id, kind: 'constructor' }),
    JSON.stringify({ id: id + '&evil=1', kind: 'player' })]) await w.push(payload);
  for (const data of [null, { id: [id] }, { id: '//evil.test' }, { id: id + '#evil' }]) await w.click(data);
  assert.deepEqual(w.notices, []);
  assert.deepEqual(w.opened, []);
});

test('a click routes to a verified local alert on an existing tab or a new window', async () => {
  const w = worker([{ url: 'https://evil.test/' }]);
  await w.click({ id, url: 'https://evil.test' });
  assert.deepEqual(w.opened, [target]);
  const log = [];
  const tab = { url: origin + '/', navigate: async url => { log.push(url); return tab; }, focus: async () => log.push('focus') };
  const existing = worker([tab]);
  await existing.click({ id });
  assert.deepEqual(log, [target, 'focus']);
  assert.deepEqual(existing.opened, []);
});

test('a tab closed during navigation does not swallow the alert', async () => {
  const w = worker([{ url: origin + '/', navigate: async () => { throw Error('Closed'); } }]);
  await w.click({ id });
  assert.deepEqual(w.opened, [target]);
});

test('a tab without a usable URL cannot prevent opening the same-origin alert', async () => {
  const w = worker([{ url: '', navigate() {} }, { url: 'about:blank', navigate() {} }]);
  await w.click({ id });
  assert.deepEqual(w.opened, [target]);
});

test('an alert cannot replace another origin, a game, or a non-home page', async () => {
  const navigated = [];
  const windows = ['https://other.test/', origin + '/form', origin + '/?game=123', origin + '/#profile']
    .map(url => ({ url, navigate: async () => navigated.push(url) }));
  const w = worker(windows);
  await w.click({ id });
  assert.deepEqual(navigated, []);
  assert.deepEqual(w.opened, [target]);
});

test('an existing tab for the exact alert is focused without a reload', async () => {
  let focused = false;
  const w = worker([{ url: target, focus: async () => { focused = true; } }]);
  await w.click({ id });
  assert.equal(focused, true);
  assert.deepEqual(w.opened, []);
});

test('opening notification goes to the private inbox with or without native action buttons', async () => {
  for (const actions of [0, 2]) {
    const w = worker([], actions);
    await w.push(JSON.stringify({ id, kind: 'opening', name: 'private', url: 'https://evil.test' }));
    assert.equal(w.notices.length, 1);
    const { options } = w.notices[0];
    assert.match(options.body, /ההרשמה נפתחה/);
    assert.match(options.body, /וואטסאפ/);
    assert.doesNotMatch(JSON.stringify(options), /private|evil/);
    assert.equal(options.actions?.length || 0, actions ? 1 : 0);
    if (actions) assert.match(options.actions[0].title, /וואטסאפ/);
    await w.click(options.data);
    assert.deepEqual(w.opened, [target]);
  }
});

test('existing manager push workers update without prompting, even if the update is offline', async () => {
  const d = device({ permission: 'granted', subscribed: true });
  const registration = await d.window.navigator.serviceWorker.getRegistration('/');
  let checks = 0;
  registration.update = async () => { checks++; throw Error('offline'); };
  assert.equal(await d.api.status(d.db), 'on');
  assert.equal(checks, 1);
  assert.deepEqual(d.log, ['admin_push_enabled']);
});

test('private opening test is labeled and uses the same authenticated action', async () => {
  const w=worker([],2);
  await w.push(JSON.stringify({ id,kind:'opening',test:true }));
  const {options}=w.notices[0];
  assert.match(options.body,/בדיק/);
  assert.match(options.actions[0].title,/וואטסאפ/);
  await w.click(options.data);
  assert.deepEqual(w.opened,[target]);
});

test('a private standby drill is clearly labeled and uses the usual manager action', async () => {
  const w=worker([],2);
  await w.push(JSON.stringify({id,kind:'promotion',test:true}));
  const {options}=w.notices[0];
  assert.match(options.body,/בדיקה.*מהספסל/);
  assert.match(options.actions[0].title,/וואטסאפ/);
  await w.click(options.data);
  assert.deepEqual(w.opened,[target]);
});

test('bench and promotion pushes only open the correct local review page, with or without native actions', async () => {
  for (const actions of [0, 2]) {
    const w = worker([], actions);
    for (const kind of ['bench', 'promotion']) {
      await w.push(JSON.stringify({ kind, id, name: 'private', phone: 'private', url: 'https://evil.test' }));
      const { options } = w.notices.at(-1);
      assert.doesNotMatch(JSON.stringify(options), /private|evil/);
      assert.match(options.body, kind === 'bench' ? /נכנסת לסגל/ : /מהספסל/);
      assert.equal(options.actions?.length || 0, actions ? 1 : 0);
      if (actions) assert.match(options.actions[0].title, kind === 'bench' ? /אישור הגעה/ : /וואטסאפ/);
      await w.click(options.data);
      await w.click({ kind, id: id + '&confirm=1' });
    }
    assert.notEqual(w.notices[0].options.tag, w.notices[1].options.tag);
    assert.deepEqual(w.opened, [origin + '/?game=' + id, target]);
  }
});

test('a promotion or report reopens a stale page to check current status before responding', async () => {
  for (const [kind, url] of [['bench', origin + '/?game=' + id], ['promotion', target],
    ['report', origin + '/?profile=1&report=' + id]]) {
    const visits = [];
    const tab = { url, navigate: async next => { visits.push(next); return tab; }, focus: async () => visits.push('focus') };
    const w = worker([tab]);
    await w.push(JSON.stringify({ kind, id }));
    await w.click(w.notices[0].options.data);
    assert.deepEqual(visits, [url, 'focus']);
    assert.deepEqual(w.opened, []);
  }
});

test('preparing a test prompts on click, rechecks the worker and returns only the saved endpoint', async () => {
  const d = device();
  const w = worker();
  const registration = await d.window.navigator.serviceWorker.ready;
  registration.active = w.active;
  assert.deepEqual(d.log, []);
  const preparing = d.api.prepareTest(d.db);
  assert.deepEqual(d.log, ['request']);
  assert.equal(d.api.prepareTest(d.db), preparing);
  assert.deepEqual(structuredClone(await preparing), { state: 'on', endpoint });
  assert.deepEqual(d.log, ['request', 'admin_push_key', 'register', 'subscribe', 'admin_push_subscribe']);
  assert.deepEqual(w.requests, []);
  assert.deepEqual(w.notices, []);
});

test('an old worker must be replaced and activated before a shared subscription is re-saved', async () => {
  const d = device({ permission: 'granted', subscribed: true, reminders: true });
  const registration = await d.window.navigator.serviceWorker.ready;
  const w = worker();
  let updates = 0;
  registration.active = { state: 'activated', postMessage: (_, [port]) => port.postMessage('stale') };
  registration.update = async () => {
    updates++;
    registration.active = { ...w.active, state: 'activating' };
    setTimeout(() => { registration.active = w.active; }, 10);
  };
  const result = await d.api.prepareTest(d.db);
  assert.deepEqual(structuredClone(result), { state: 'on', endpoint });
  assert.equal(updates, 1);
  assert.deepEqual(d.log, ['admin_push_key', 'register', 'admin_push_subscribe']);
  assert.ok(d.subscribed());
});

test('an unresponsive, obsolete or offline worker cannot cause an unverified test', async () => {
  const d = device({ permission: 'granted', subscribed: true });
  const registration = await d.window.navigator.serviceWorker.ready;
  let updates = 0;
  registration.active = { state: 'activated', postMessage() {} };
  registration.update = async () => { updates++; throw Error('offline'); };
  d.window.setTimeout = (cb, ms) => setTimeout(cb, Math.min(ms, 20));
  assert.equal(await d.api.status(d.db), 'on');
  assert.equal(updates, 1);
  assert.deepEqual(structuredClone(await d.api.prepareTest(d.db)), { state: 'worker' });
  assert.equal(updates, 2);
  assert.ok(!d.log.includes('admin_push_subscribe') && d.subscribed());
});

test('test preparation respects denied permissions, cancellation and shared device settings', async () => {
  for (const [opts, state] of [
    [{ permission: 'denied' }, 'denied'], [{ answer: 'default' }, 'off'],
    [{ userAgent: 'iPhone' }, 'install'], [{ fail: 'admin_push_subscribe' }, 'error']
  ]) {
    const d = device({ ...opts, subscribed: true, reminders: true });
    (await d.window.navigator.serviceWorker.ready).active = worker().active;
    assert.deepEqual(structuredClone(await d.api.prepareTest(d.db)), { state });
    assert.ok(!d.log.includes('unsubscribe') && d.subscribed());
  }
  const d = device({ permission: 'granted', subscribed: true });
  const registration = await d.window.navigator.serviceWorker.ready;
  registration.active = worker().active;
  const sub = await registration.pushManager.getSubscription();
  sub.options = { applicationServerKey: Uint8Array.of(1,2,3).buffer };
  assert.deepEqual(structuredClone(await d.api.prepareTest(d.db)), { state: 'error' });
  assert.deepEqual(d.log, ['admin_push_key', 'register']);
  delete d.window.PushManager;
  assert.deepEqual(structuredClone(await d.api.prepareTest(d.db)), { state: 'unsupported' });
});

const receipt = 'cd345678-3000-4000-8000-123456789abc';
const drill = { id, kind: 'promotion', test: true, receipt };
test('a receipt is sent after the browser accepts display and the worker awaits its POST', async () => {
  const shown = Promise.withResolvers(), started = Promise.withResolvers(), done = Promise.withResolvers();
  const w = worker([], 2, { fetch(url, options) { started.resolve({ url, options }); return done.promise; } });
  let displayed = false, finished = false;
  w.registration.showNotification = async () => { await shown.promise; displayed = true; };
  const event = w.push(JSON.stringify({ ...drill, url: 'https://evil.test', phone: 'private' }))
    .then(() => { finished = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(displayed, false);
  shown.resolve();
  const { url, options } = await started.promise;
  assert.equal(displayed, true);
  assert.equal(finished, false);
  assert.equal(url, 'https://xbrrxdxxfsmxllgtnoep.supabase.co/functions/v1/league-admin-push');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['Content-Type'], 'text/plain');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.equal(options.referrerPolicy, 'no-referrer');
  assert.deepEqual(JSON.parse(options.body), { receipt, shown: true });
  done.resolve();
  await event;
  assert.equal(finished, true);
});

test('unsupported actions retry a simple notification and report the final display outcome once', async () => {
  for (const shown of [true, false]) {
    const w = worker([], 2);
    const seen = [];
    w.registration.showNotification = async (_, options) => {
      seen.push(options);
      if (options.actions || !shown) throw Error('blocked');
    };
    await w.push(JSON.stringify(drill));
    assert.equal(seen.length, 2);
    assert.ok(seen[0].actions);
    assert.equal(seen[1].actions, undefined);
    assert.ok(!JSON.stringify(seen).includes(receipt));
    assert.deepEqual(w.requests.map(r => JSON.parse(r.options.body)), [{ receipt, shown }]);
    await w.click(seen[1].data);
    assert.deepEqual(w.opened, [target]);
    assert.equal(w.requests.length, 1);
  }
});

test('only valid manager promotion tests can submit a receipt', async () => {
  const w = worker([], 2);
  for (const patch of [
    { kind: 'opening' }, { kind: 'bench' }, { test: false }, { test: 'true' },
    { id: 'bad' }, { receipt: null }, { receipt: [receipt] }, { receipt: receipt + '?extra' }
  ]) await w.push(JSON.stringify({ ...drill, ...patch }));
  assert.deepEqual(w.requests, []);
});

test('a stalled receipt request is aborted without redisplaying the notification', async () => {
  let signal;
  const w = worker([], 2, {
    fetch(_, options) { signal = options.signal; return new Promise(() => {}); },
    setTimeout: cb => setTimeout(cb, 15)
  });
  await w.push(JSON.stringify(drill));
  assert.equal(signal.aborted, true);
  assert.equal(w.notices.length, 1);
});
