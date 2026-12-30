'use strict';

// Phone numbers are lookup hints only. Membership and player status come from the server.
function LeagueRemember(host = globalThis, adminScope = 'admin') {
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
    const nameKey = scope('ym_player_club_label');
    const store = storage(scope(role), role==='player' ? [key, deviceKey, nameKey] : [key, deviceKey]);
    // Retire old verification tokens while keeping the remembered player.
    if (role === 'player') store.removeItem('ym_player_device');
    function valid(phone) {
      return typeof phone === 'string' && /^[+\d\s().-]+$/.test(phone) &&
        /^\d{9,15}$/.test(phone.replace(/\D/g, ''));
    }
    // These are navigation hints on this browser only. Never look up the
    // phone in another club or infer approval from a remembered number.
    function otherClubs() {
      if (role!=='player' || !store.isRemembered()) return [];
      const normalize = phone => valid(phone) ? phone.replace(/\D/g, '').replace(/^972/, '0') : '';
      const optedOut = suffix => {
        const pref = 'ym_remember_player'+suffix;
        return (read(tab, pref) ?? read(local, pref)) === '0';
      };
      const phone = normalize(read(local, key));
      if (!phone || phone!==normalize(store.getItem(key)) || optedOut(key.slice('ym_player_phone'.length))) return [];
      const choices = [];
      try {
        for (let i=0; i<host.localStorage.length; i++) {
          const target = host.localStorage.key(i);
          const match = /^ym_player_phone(?::club:([1-9]\d{0,14}))?$/.exec(target);
          if (!match || target===key || match[1]==='1') continue;
          const suffix = target.slice('ym_player_phone'.length);
          if (optedOut(suffix) || normalize(read(local,target))!==phone) continue;
          const name = read(local,'ym_player_club_label'+suffix) || '';
          choices.push({id:Number(match[1] || 1), name:name.slice(0,80)});
        }
      } catch { return []; }
      return choices.sort((a,b)=>a.id-b.id);
    }
    return {
      otherClubs,
      read() {
        const phone = store.getItem(key);
        return valid(phone) ? phone : '';
      },
      save(phone) {
        if (valid(phone)) {
          if (store.getItem(key)!==phone) store.removeItem(deviceKey);
          store.setItem(key, phone);
          const club = host.LeagueClub?.current?.();
          if (role==='player' && store.isRemembered() && club?.name && !club.frozen)
            store.setItem(nameKey,club.name);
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

  return { player: phoneIdentity('player'), member: phoneIdentity('member'), admin: storage(adminScope) };
}

if (typeof module !== 'undefined' && module.exports) module.exports = LeagueRemember;
