// Manager alerts and optional game reminders share one browser subscription.
// Permission is requested only by an explicit opt-in.
window.LeaguePush = (() => {
  'use strict';
  let revision = 0;
  let pending = null;
  const reminderWrites = new Map();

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
    // Refresh an existing manager worker for new alert types without another permission prompt.
    if (refreshWorker && registration?.update) registration.update().catch(() => {});
    return registration?.pushManager?.getSubscription();
  }

  async function status(db, gameId) {
    try {
      const state = unavailable();
      if (state) return state;
      if (window.Notification.permission !== 'granted') return 'off';
      const sub = await current(!gameId);
      if (!sub) return 'off';
      const enabled = gameId
        ? await rpc(db, 'league_reminder_enabled', { p_game: gameId, p_endpoint: sub.endpoint })
        : await rpc(db, 'admin_push_enabled', { p_endpoint: sub.endpoint });
      if (gameId && typeof enabled !== 'boolean') return 'error';
      return enabled === true ? 'on' : 'off';
    } catch {
      return 'error';
    }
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

  async function removeIfUnused(db, sub) {
    // Keep a shared endpoint if reminders exist or their status cannot be verified.
    const active = await rpc(db, 'league_reminders_active', { p_endpoint: sub.endpoint });
    if (active !== false || reminderWrites.size) return false;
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

  async function enable(db, start, gameId) {
    let created;
    // A manager signing out does not revoke a device's game reminders.
    const signedOut = () => !gameId && start !== revision;
    try {
      const state = unavailable();
      if (state) return state;
      // Keep requestPermission on the click call stack, before any network await.
      const notifications = window.Notification;
      const permission = notifications.permission === 'granted' ? 'granted' : await notifications.requestPermission();
      if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
      if (signedOut()) return 'off';

      const key = applicationKey(await rpc(db, gameId ? 'league_reminder_key' : 'admin_push_key'));
      const sw = window.navigator.serviceWorker;
      await sw.register('/admin-push-sw.js', { scope: '/' });
      const { pushManager } = await bounded(sw.ready, 15000);
      let sub = await pushManager.getSubscription();
      if (signedOut()) return 'off';
      const previous = sub?.options?.applicationServerKey;
      const bytes = previous && new Uint8Array(previous);
      if (bytes && (bytes.length !== key.length || key.some((byte, i) => bytes[i] !== byte))) {
        if (gameId) return 'error';
        await bounded(remove(db, sub), 3500);
        sub = null;
      }
      if (signedOut()) return 'off';
      if (!sub) {
        created = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        sub = created;
      }
      if (gameId) {
        const saved = await rpc(db, 'league_reminder_subscribe', { p_game: gameId, p_subscription: sub.toJSON() });
        return saved === true ? 'on' : 'error';
      }
      if (signedOut()) return await bounded(remove(db, sub), 3500);
      const saved = await rpc(db, 'admin_push_subscribe', { p_subscription: sub.toJSON() });
      // A logout may have raced with the server write.
      if (signedOut()) return await bounded(remove(db, sub), 3500);
      if (saved === false) throw Error('Subscription rejected');
      return 'on';
    } catch {
      if (created && !gameId) await removeIfUnused(db, created).catch(() => {});
      return window.Notification?.permission === 'denied' ? 'denied' : 'error';
    }
  }

  async function toggle(db, currentState) {
    if (currentState === 'on') return disconnect(db);
    if (!pending) pending = enable(db, revision).finally(() => { pending = null; });
    return pending;
  }

  async function cancelReminder(db, gameId) {
    try {
      const sub = await current();
      if (!sub) return 'off';
      const removed = await rpc(db, 'league_reminder_cancel', { p_game: gameId, p_endpoint: sub.endpoint });
      return removed === true ? 'off' : 'error';
    } catch {
      return 'error';
    }
  }

  function toggleReminder(db, gameId, state) {
    if (!gameId || !['on', 'off'].includes(state)) return Promise.resolve('error');
    if (!reminderWrites.has(gameId)) {
      const write = state === 'on' ? cancelReminder(db, gameId) : enable(db, revision, gameId);
      reminderWrites.set(gameId, write.finally(() => reminderWrites.delete(gameId)));
    }
    return reminderWrites.get(gameId);
  }

  return { status, toggle, disconnect, toggleReminder };
})();
