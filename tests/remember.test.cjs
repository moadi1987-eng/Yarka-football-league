const test = require('node:test');
const assert = require('node:assert/strict');
const LeagueRemember = require('../remember.js');

function storage() {
  const items = new Map();
  return {
    get length() { return items.size; },
    key: index => [...items.keys()][index] ?? null,
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: key => items.delete(key)
  };
}

const device = () => ({ localStorage: storage(), sessionStorage: storage() });
const nextVisit = host => LeagueRemember({ localStorage: host.localStorage, sessionStorage: storage() });

function inClub(host, id) {
  return LeagueRemember({ ...host, LeagueClub: {
    current: () => ({id, name:'מועדון '+id}),
    scope: key => id===1 ? key : key+':club:'+id
  } }).player;
}

test('only remembered clubs sharing this player phone are offered, without phone or ticket data', () => {
  const host = device();
  const first = inClub(host, 1), second = inClub(host, 2);
  first.save('+972 50-1234567');
  first.bindDevice('+972 50-1234567', 'private');
  second.save('0501234567');
  inClub(host, 3).save('0509876543');
  host.localStorage.setItem('ym_member_phone:club:4','0501234567');
  host.localStorage.setItem('ym_player_phone:club:5&manage=1','0501234567');
  host.localStorage.setItem('ym_player_phone:club:6','0501234567');
  assert.deepEqual(first.otherClubs(), [{id:2,name:'מועדון 2'},{id:6,name:''}]);
  assert.deepEqual(second.otherClubs(), [{id:1,name:'מועדון 1'},{id:6,name:''}]);
  first.forget();
  assert.deepEqual(first.otherClubs(), []);
  assert.deepEqual(second.otherClubs(), [{id:6,name:''}]);
  assert.equal(second.read(), '0501234567');
  first.save('0509876543');
  assert.deepEqual(first.otherClubs(), [{id:3,name:'מועדון 3'}]);
});

test('players opting out of remember do not get linked to other clubs even in this tab', () => {
  const host = device();
  const first = inClub(host, 1), second = inClub(host, 2);
  first.save('0501234567');
  second.setRemember(false);
  second.save('0501234567');
  assert.deepEqual(first.otherClubs(), []);
  assert.deepEqual(second.otherClubs(), []);
  // A stale persisted key must not override opting out.
  host.localStorage.setItem('ym_player_phone:club:2','0501234567');
  assert.deepEqual(first.otherClubs(), []);
  assert.deepEqual(second.otherClubs(), []);
});

test('returning players retain their existing phone without enabling booking access', () => {
  const host = device();
  host.localStorage.setItem('ym_player_phone', '050-1234567');
  const { player, member } = LeagueRemember(host);
  assert.equal(player.isRemembered(), true);
  assert.equal(player.read(), '050-1234567');
  assert.equal(member.read(), '');
  member.save('0529876543');
  assert.equal(nextVisit(host).member.read(), '0529876543');
  player.forget();
  assert.equal(nextVisit(host).player.read(), '');
  assert.equal(nextVisit(host).member.read(), '0529876543');
});

for (const role of ['player', 'member']) {
  test(role + ' opt-out removes prior device identity and stays off after closing the tab', () => {
    const host = device();
    const identity = LeagueRemember(host)[role];
    identity.save('0501234567');
    identity.setRemember(false);
    identity.save('0507654321');
    assert.equal(LeagueRemember(host)[role].read(), '0507654321');
    assert.equal(host.localStorage.getItem('ym_' + role + '_phone'), null);
    assert.equal(nextVisit(host)[role].read(), '');
    assert.equal(nextVisit(host)[role].isRemembered(), false);
    identity.forget();
    assert.equal(LeagueRemember(host)[role].read(), '');
    identity.setRemember(true);
    identity.save('0501234567');
    assert.equal(nextVisit(host)[role].read(), '0501234567');
    assert.equal(host.sessionStorage.getItem('ym_' + role + '_phone'), null);
  });
}

test('sign out removes both copies even when they came from different visits', () => {
  const host = device();
  host.localStorage.setItem('ym_member_phone', '0501234567');
  host.sessionStorage.setItem('ym_member_phone', '0529876543');
  LeagueRemember(host).member.forget();
  assert.equal(host.localStorage.getItem('ym_member_phone'), null);
  assert.equal(host.sessionStorage.getItem('ym_member_phone'), null);
});

test('the SDK can refresh a tab-only admin session without persisting it', () => {
  const host = device();
  const key = 'sb-demo-auth-token';
  host.localStorage.setItem(key, 'prior SDK session');
  const { admin } = LeagueRemember(host);
  assert.equal(admin.getItem(key), 'prior SDK session');
  admin.setRemember(false);
  admin.setItem(key, 'SDK session');
  const afterReload = LeagueRemember(host).admin;
  assert.equal(afterReload.getItem(key), 'SDK session');
  afterReload.setItem(key, 'refreshed SDK session');
  assert.equal(host.localStorage.getItem(key), null);
  assert.equal(nextVisit(host).admin.getItem(key), null);
  assert.equal(afterReload.getItem(key), 'refreshed SDK session');
  afterReload.removeItem(key);
  assert.equal(host.sessionStorage.getItem(key), null);
  afterReload.setRemember(true);
  afterReload.setItem(key, 'persistent SDK session');
  assert.equal(nextVisit(host).admin.getItem(key), 'persistent SDK session');
  afterReload.forget();
  assert.equal(nextVisit(host).admin.getItem(key), null);
});

test('refused browser storage keeps only in-memory state without breaking sign-in', () => {
  const host = {
    get localStorage() { throw new Error('denied'); },
    get sessionStorage() { throw new Error('denied'); }
  };
  const { member, admin } = LeagueRemember(host);
  assert.deepEqual(LeagueRemember(host).player.otherClubs(), []);
  member.setRemember(false);
  member.save('0529876543');
  admin.setItem('sdk-key', 'sdk session');
  assert.equal(member.read(), '0529876543');
  assert.equal(admin.getItem('sdk-key'), 'sdk session');
  assert.equal(LeagueRemember(host).member.read(), '');
  member.forget();
  admin.forget();
  assert.equal(member.read(), '');
  assert.equal(admin.getItem('sdk-key'), null);
});

test('a full local store falls back to tab storage, never the reverse', () => {
  const host = device();
  host.localStorage.setItem = () => { throw new Error('quota'); };
  LeagueRemember(host).member.save('0529876543');
  assert.equal(LeagueRemember(host).member.read(), '0529876543');
  assert.equal(nextVisit(host).member.read(), '');
  const other = device();
  other.sessionStorage.setItem = () => { throw new Error('quota'); };
  const { player } = LeagueRemember(other);
  player.setRemember(false);
  player.save('0501234567');
  assert.equal(player.read(), '0501234567');
  assert.equal(other.localStorage.getItem('ym_player_phone'), null);
});

test('the app never caches arbitrary member or player data as a phone', () => {
  const host = device();
  const { member } = LeagueRemember(host);
  member.save({ full_name: 'Name', phone: '0529876543', password: 'never-store' });
  assert.equal(member.read(), '');
  host.localStorage.setItem('ym_member_phone', 'corrupt');
  assert.equal(LeagueRemember(host).member.read(), '');
});

test('legacy player credentials are removed without losing remembered phone or admin session',()=>{
 const host=device();
 host.localStorage.setItem('ym_player_phone','0501234567');
 for (const storage of [host.localStorage,host.sessionStorage])storage.setItem('ym_player_device','old-token');
 host.localStorage.setItem('admin-session','preserve');
 const {player}=LeagueRemember(host);
 assert.equal(player.read(),'0501234567');
 assert.equal(host.localStorage.getItem('ym_player_device'),null);
 assert.equal(host.sessionStorage.getItem('ym_player_device'),null);
 assert.equal(host.localStorage.getItem('admin-session'),'preserve');
});
