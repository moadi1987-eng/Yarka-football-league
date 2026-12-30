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
    const scope = host.LeagueClub?.scope || (value => value);
    const key = scope('ym_' + role + '_phone');
    const deviceKey = scope('ym_' + role + '_registration_device');
    const store = storage(scope(role), [key, deviceKey]);
    // Retire old verification tokens while keeping the remembered player.
    if (role === 'player') store.removeItem('ym_player_device');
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
        if (valid(phone)) {
          if (store.getItem(key)!==phone) store.removeItem(deviceKey);
          store.setItem(key, phone);
        }
      },
      bindDevice(phone, ticket) {
        if (role === 'player' && valid(phone) && store.getItem(key) === phone)
          store.setItem(deviceKey, ticket);
      },
      device: () => store.getItem(deviceKey),
      clearDevice: () => store.removeItem(deviceKey),
      forget: store.forget,
      setRemember: store.setRemember,
      isRemembered: store.isRemembered
    };
  }

  return { player: phoneIdentity('player'), member: phoneIdentity('member'), admin: storage('admin') };
}

if (typeof module !== 'undefined' && module.exports) module.exports = LeagueRemember;
