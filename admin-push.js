// Optional, device-specific administrator notifications. Only toggle() may prompt.
window.LeaguePush = (() => {
  'use strict';
  let revision = 0;
  let pending = null;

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

  async function current() {
    const registration = await window.navigator.serviceWorker?.getRegistration('/');
    return registration?.pushManager?.getSubscription();
  }

  async function status(db) {
    try {
      const state = unavailable();
      if (state) return state;
      if (window.Notification.permission !== 'granted') return 'off';
      const sub = await current();
      if (!sub) return 'off';
      const enabled = await rpc(db, 'admin_push_enabled', { p_endpoint: sub.endpoint });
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

  async function remove(db, sub) {
    // Either side can stop delivery. Try both even if one is already unavailable.
    const local = Promise.resolve().then(() => sub.unsubscribe()).catch(() => false);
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

  async function enable(db, start) {
    let created;
    try {
      const state = unavailable();
      if (state) return state;
      // Keep requestPermission on the click call stack, before any network await.
      const notifications = window.Notification;
      const permission = notifications.permission === 'granted' ? 'granted' : await notifications.requestPermission();
      if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
      if (start !== revision) return 'off';

      const key = applicationKey(await rpc(db, 'admin_push_key'));
      const sw = window.navigator.serviceWorker;
      await sw.register('/admin-push-sw.js', { scope: '/' });
      const { pushManager } = await bounded(sw.ready, 15000);
      let sub = await pushManager.getSubscription();
      if (start !== revision) return 'off';
      const previous = sub?.options?.applicationServerKey;
      const bytes = previous && new Uint8Array(previous);
      if (bytes && (bytes.length !== key.length || key.some((byte, i) => bytes[i] !== byte))) {
        await bounded(remove(db, sub), 3500);
        sub = null;
      }
      if (start !== revision) return 'off';
      if (!sub) {
        created = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        sub = created;
      }
      if (start !== revision) return await bounded(remove(db, sub), 3500);
      const saved = await rpc(db, 'admin_push_subscribe', { p_subscription: sub.toJSON() });
      // A logout may have raced with the server write.
      if (start !== revision) return await bounded(remove(db, sub), 3500);
      if (saved === false) throw Error('Subscription rejected');
      return 'on';
    } catch {
      if (created) await created.unsubscribe().catch(() => {});
      return window.Notification?.permission === 'denied' ? 'denied' : 'error';
    }
  }

  async function toggle(db, currentState) {
    if (currentState === 'on') return disconnect(db);
    if (!pending) pending = enable(db, revision).finally(() => { pending = null; });
    return pending;
  }

  return { status, toggle, disconnect };
})();
