// Manager alerts, game reminders and bench alerts share one browser subscription.
// Permission is requested only by an explicit opt-in.
window.LeaguePush = (() => {
  'use strict';
  let revision = 0;
  let pending = null;
  let preparing = null;
  let gameRevision = 0;
  let checkedWorker = false;
  const gameWrites = new Map();

  function reminder(gameId) {
    return { key: 'reminder:' + gameId, prefix: 'league_reminder_', params: { p_game: gameId } };
  }

  function reports(phone) {
    if (typeof phone !== 'string' || !phone.trim()) return null;
    return { key: 'report:' + phone, prefix: 'league_report_', params: { p_phone: phone },
      report: true, read: 'league_report_subscribed', remove: 'league_report_unsubscribe' };
  }

  function bench(gameId, phone) {
    if (!gameId || typeof phone !== 'string' || !phone.trim()) return null;
    return {
      key: 'bench:' + gameId + ':' + phone, prefix: 'league_bench_',
      params: { p_game: gameId, p_phone: phone }
    };
  }

  function unavailable() {
    const nav = window.navigator;
    if (window.isSecureContext === false) return 'unsupported';
    const ios = /iPhone|iPad|iPod/.test(nav.userAgent) ||
      (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
    if (ios && !nav.standalone && !window.matchMedia?.('(display-mode: standalone)').matches) return 'install';
    if (!nav.serviceWorker || !window.PushManager || !window.Notification?.requestPermission) return 'unsupported';
    return window.Notification.permission === 'denied' ? 'denied' : null;
  }

  async function rpc(db, name, args) {
    const { data, error } = await bounded(db.rpc(name, args), 15000);
    if (error) throw error;
    return data;
  }

  async function current(refreshWorker = false) {
    const registration = await window.navigator.serviceWorker?.getRegistration('/');
    // Refresh the existing worker for new alert types without another permission prompt.
    if (refreshWorker && registration?.update && !checkedWorker) {
      checkedWorker = true;
      registration.update().catch(() => { checkedWorker = false; });
    }
    return registration?.pushManager?.getSubscription();
  }

  async function readStatus(db, game) {
    try {
      const state = unavailable();
      if (state) return state;
      if (window.Notification.permission !== 'granted') return 'off';
      const sub = await current(true);
      if (!sub) return 'off';
      const enabled = game
        ? await rpc(db, game.read || game.prefix + 'enabled', { ...game.params, p_endpoint: sub.endpoint })
        : await rpc(db, 'admin_push_enabled', { p_endpoint: sub.endpoint });
      if (game && typeof enabled !== 'boolean') return 'error';
      return enabled === true ? 'on' : 'off';
    } catch {
      return 'error';
    }
  }

  function status(db, gameId) {
    return readStatus(db, gameId ? reminder(gameId) : null);
  }

  function benchStatus(db, gameId, phone) {
    const game = bench(gameId, phone);
    return game ? readStatus(db, game) : Promise.resolve('error');
  }

  function applicationKey(value) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{87}=?$/.test(value)) throw Error('Invalid public key');
    const bytes = window.atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    if (bytes.length !== 65 || bytes.charCodeAt(0) !== 4) throw Error('Invalid public key');
    return Uint8Array.from(bytes, c => c.charCodeAt(0));
  }

  // Neither a stalled worker installation nor an offline server should trap the UI.
  async function bounded(task, ms) {
    let timer;
    try {
      return await Promise.race([task, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Timed out')), ms);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  // An existing push subscription may outlive the worker that first created it.
  // Check for the specific feature before saving a subscription.
  async function supportsFeature(registration, report) {
    const worker = registration.active;
    if (worker?.state !== 'activated' || !window.MessageChannel) return false;
    const channel = new window.MessageChannel();
    try {
      return await bounded(new Promise(resolve => {
        channel.port1.onmessage = event => resolve(
          event.data === (report ? 'league-push-report-v1' : 'league-push-receipt-v1') && registration.active === worker
        );
        worker.postMessage({ type: 'league-push-capabilities', ...(report ? {feature:'report'} : {}) }, [channel.port2]);
      }), 1200);
    } catch {
      return false;
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  }

  async function workerReady(registration, report) {
    if (await supportsFeature(registration, report)) return true;
    try { await bounded(registration.update(), 5000); }
    catch { /* register() may have started the update already. Recheck the live worker. */ }
    const until = Date.now() + 6000;
    do {
      const active = registration.active;
      if (await supportsFeature(registration, report)) return true;
      if (!registration.installing && !registration.waiting && registration.active === active &&
          active?.state !== 'activating') return false;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < until);
    return false;
  }

  async function removeIfUnused(db, sub) {
    // The server checks reminders and bench alerts. Its answer can be stale
    // if an opt-in finishes while a manager is signing out.
    const checked = gameRevision;
    const active = await rpc(db, 'league_reminders_active', { p_endpoint: sub.endpoint });
    if (active !== false || gameWrites.size || gameRevision !== checked) return false;
    return sub.unsubscribe();
  }

  async function remove(db, sub) {
    const local = removeIfUnused(db, sub).catch(() => false);
    const remote = rpc(db, 'admin_push_unsubscribe', { p_endpoint: sub.endpoint })
      .then(result => result !== false, () => false);
    const [removed, disabled] = await Promise.all([local, remote]);
    return removed || disabled ? 'off' : 'error';
  }

  async function disconnect(db) {
    revision++;
    try {
      const sub = await current();
      return sub ? await bounded(remove(db, sub), 3500) : 'off';
    } catch {
      return 'error';
    }
  }

  async function enable(db, start, game, drill = false) {
    let created;
    // A manager signing out does not revoke a device's game notifications.
    const signedOut = () => !game && start !== revision;
    try {
      const state = unavailable();
      if (state) return state;
      // Keep requestPermission on the click call stack, before any network await.
      const notifications = window.Notification;
      const permission = notifications.permission === 'granted' ? 'granted' : await notifications.requestPermission();
      if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
      if (signedOut()) return 'off';

      const key = applicationKey(await rpc(db, game ? 'league_reminder_key' : 'admin_push_key'));
      const sw = window.navigator.serviceWorker;
      let registration;
      try {
        await bounded(sw.register('/admin-push-sw.js', { scope: '/' }), 12000);
        registration = await bounded(sw.ready, 15000);
        if ((drill || game?.report) && !await workerReady(registration, game?.report)) return 'worker';
      } catch {
        return drill || game?.report ? 'worker' : 'error';
      }
      const { pushManager } = registration;
      let sub = await bounded(pushManager.getSubscription(), 10000);
      if (signedOut()) return 'off';
      const previous = sub?.options?.applicationServerKey;
      const bytes = previous && new Uint8Array(previous);
      if (bytes && (bytes.length !== key.length || key.some((byte, i) => bytes[i] !== byte))) {
        // A diagnostic must never revoke a device used by other notifications.
        if (game || drill) return 'error';
        await bounded(remove(db, sub), 3500);
        sub = null;
      }
      if (signedOut()) return 'off';
      if (!sub) {
        created = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        sub = created;
      }
      if (game) {
        const saved = await rpc(db, game.prefix + 'subscribe', { ...game.params, p_subscription: sub.toJSON() });
        return saved === true ? 'on' : 'error';
      }
      if (signedOut()) return await bounded(remove(db, sub), 3500);
      const saved = await rpc(db, 'admin_push_subscribe', { p_subscription: sub.toJSON() });
      // A logout may have raced with the server write.
      if (signedOut()) return await bounded(remove(db, sub), 3500);
      if (saved === false || (drill && saved !== true)) throw Error('Subscription rejected');
      return drill ? { state: 'on', endpoint: sub.endpoint } : 'on';
    } catch {
      if (created && !game) await removeIfUnused(db, created).catch(() => {});
      return window.Notification?.permission === 'denied' ? 'denied' : 'error';
    }
  }

  // Called directly by the manager's click handler. No test is sent here.
  function prepareTest(db) {
    if (!preparing) {
      preparing = enable(db, revision, null, true)
        .then(result => typeof result === 'string' ? { state: result } : result)
        .finally(() => { preparing = null; });
    }
    return preparing;
  }

  async function toggle(db, currentState) {
    if (currentState === 'on') return disconnect(db);
    if (!pending) pending = enable(db, revision).finally(() => { pending = null; });
    return pending;
  }

  async function cancelGameAlert(db, game) {
    try {
      const sub = await current();
      if (!sub) return 'off';
      const removed = await rpc(db, game.remove || game.prefix + 'cancel', { ...game.params, p_endpoint: sub.endpoint });
      return removed === true ? 'off' : 'error';
    } catch {
      return 'error';
    }
  }

  function toggleGameAlert(db, game, state) {
    if (!game || !['on', 'off'].includes(state)) return Promise.resolve('error');
    if (!gameWrites.has(game.key)) {
      const write = state === 'on' ? cancelGameAlert(db, game) : enable(db, revision, game);
      gameWrites.set(game.key, write.finally(() => {
        gameRevision++;
        gameWrites.delete(game.key);
      }));
    }
    return gameWrites.get(game.key);
  }

  function toggleReminder(db, gameId, state) {
    return toggleGameAlert(db, gameId && reminder(gameId), state);
  }

  function toggleBench(db, gameId, phone, state) {
    return toggleGameAlert(db, bench(gameId, phone), state);
  }

  function reportStatus(db, phone) {
    const game = reports(phone);
    return game ? readStatus(db, game) : Promise.resolve('error');
  }

  function toggleReport(db, phone, state) {
    return toggleGameAlert(db, reports(phone), state);
  }

  async function disconnectReport(db, phone) {
    const game = reports(phone);
    if (!game) return 'off';
    // A player switch may coincide with the notification permission prompt.
    const pending = gameWrites.get(game.key);
    if (pending) await pending;
    return cancelGameAlert(db, game);
  }

  return { status, toggle, disconnect, toggleReminder, benchStatus, toggleBench, prepareTest,
    reportStatus, toggleReport, disconnectReport };
})();
