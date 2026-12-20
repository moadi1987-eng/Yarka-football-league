'use strict';

// Phone numbers are lookup hints only. Membership and player status come from the server.
function LeagueRemember(host = globalThis) {
  const local = 'localStorage';
  const tab = 'sessionStorage';
  function read(store, key) {
    try { return host[store].getItem(key); } catch { return null; }
  }
  function write(store, key, value) {
    try { host[store].setItem(key, value); return true; } catch { return false; }
  }
  function remove(store, key) {
    try { host[store].removeItem(key); } catch { /* Storage can be disabled. */ }
  }

  function storage(role, initialKeys = []) {
    const preference = 'ym_remember_' + role;
    const keys = new Set(initialKeys);
    const memory = new Map();
    let persistent = (read(tab, preference) ?? read(local, preference)) !== '0';

    function getItem(key) {
      keys.add(key);
      return memory.get(key) ?? (persistent ? read(local, key) : null) ?? read(tab, key);
    }
    function removeItem(key) {
      memory.delete(key);
      remove(tab, key);
      remove(local, key);
    }
    function setItem(key, value) {
      keys.add(key);
      memory.delete(key);
      if (persistent && write(local, key, value)) {
        remove(tab, key);
        return;
      }
      remove(local, key);
      if (!write(tab, key, value)) memory.set(key, value);
    }
    function forget() {
      keys.forEach(removeItem);
    }
    function setRemember(enabled) {
      if (persistent !== enabled) forget();
      persistent = enabled;
      const choice = enabled ? '1' : '0';
      if (write(local, preference, choice)) remove(tab, preference);
      else write(tab, preference, choice);
    }
    return { getItem, setItem, removeItem, forget, setRemember, isRemembered: () => persistent };
  }

  function phoneIdentity(role) {
    const key = 'ym_' + role + '_phone';
    const accessKey='ym_'+role+'_device';
    const store = storage(role, [key,accessKey]);
    function valid(phone) {
      return typeof phone === 'string' && /^[+\d\s().-]+$/.test(phone) &&
        /^\d{9,15}$/.test(phone.replace(/\D/g, ''));
    }
    return {
      read() {
        const phone = store.getItem(key);
        return valid(phone) ? phone : '';
      },
      save(phone) {
        if (!valid(phone)) return;
        if (phone !== store.getItem(key)) store.removeItem(accessKey);
        store.setItem(key, phone);
      },
      device(phone) {
        return phone && phone === store.getItem(key) ? store.getItem(accessKey) : null;
      },
      authorize(phone, token) {
        if (phone === store.getItem(key) && valid(phone) && typeof token === 'string' && token) store.setItem(accessKey, token);
      },
      revoke() {
        store.removeItem(accessKey);
      },
      forget: store.forget,
      setRemember: store.setRemember,
      isRemembered: store.isRemembered
    };
  }

  return { player: phoneIdentity('player'), member: phoneIdentity('member'), admin: storage('admin') };
}

if (typeof module !== 'undefined' && module.exports) module.exports = LeagueRemember;
