const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = path.join(__dirname, '..', 'balance.js');

function browser(seed) {
  // A repeatable draw lets us exercise rerolls without probabilistic failures.
  const math = Object.create(Math);
  math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const context = { Math: math };
  vm.runInNewContext(fs.readFileSync(script, 'utf8'), context);
  return context.LeagueBalance;
}

test('loads directly in the browser and exports the same API in Node', () => {
  assert.ok(fs.existsSync(script), 'Missing standalone balance.js');
  for (const api of [browser(7), require(script)]) {
    assert.equal(typeof api.split, 'function');
    assert.equal(typeof api.swap, 'function');
  }
});

function roster(size) {
  return Array.from({ length: size }, (_, i) => ({
    id: 'p' + i, full_name: 'Player ' + i, rating: 3, ratings_count: 1
  }));
}

function range(values) {
  return Math.max(...values) - Math.min(...values);
}

test('uses each of the first 18 signups exactly once and never edits the roster', () => {
  const { split } = require(script);
  for (const n of [0, 1, 2]) assert.deepEqual(split(roster(n)), []);
  for (let n = 3; n <= 21; n++) {
    const list = Object.freeze(roster(n).reverse().map(Object.freeze));
    const teams = split(list);
    const sizes = teams.map(t => t.players.length);
    assert.equal(teams.length, 3);
    assert.ok(range(sizes) <= 1 && Math.max(...sizes) <= 6);
    assert.deepEqual(teams.flatMap(t => t.players.map(p => p.id)).sort(),
      list.slice(0, 18).map(p => p.id).sort());
  }
});

test('uses only active ratings for missing values and preserves display fields', () => {
  const { split } = require(script);
  const list = roster(19);
  list.forEach(p => { p.ratings_count = 0; });
  Object.assign(list[0], { rating: '4.5', ratings_count: 2 });
  Object.assign(list[1], { rating: 2.5, ratings_count: 1 });
  Object.assign(list[2], { rating: null, ratings_count: 1 });
  Object.assign(list[3], { rating: 'bad', ratings_count: 1 });
  Object.assign(list[18], { rating: 1, ratings_count: 8 });
  const players = split(list).flatMap(t => t.players);
  assert.deepEqual(players.find(p => p.id === 'p0'),
    { id: 'p0', name: 'Player 0', pos: null, r: 4.5, rated: true });
  assert.equal(players.filter(p => p.rated).length, 2);
  assert.ok(players.filter(p => !p.rated).every(p => p.r === 3.5));
  const unrated = roster(13).map(p => ({ ...p, rating: null, ratings_count: 0 }));
  assert.ok(split(unrated).every(t => t.avg === 3 && t.players.every(p => !p.rated)));
});

test('the same futsal draw ignores all legacy positions including goalkeepers', () => {
  for (const n of [13, 16, 18]) {
    const list = roster(n).map((p, i) => ({ ...p, rating: 1 + i % 5 }));
    const legacy = list.map((p, i) => ({ ...p, pos: ['GK', 'DEF', 'MID', 'ATT'][i % 4] }));
    const draw = players => structuredClone(browser(123).split(players));
    assert.deepEqual(draw(legacy), draw(list));
  }
});

test('can pair two former goalkeepers when that gives every team an average of 3', () => {
  const list = roster(6).map((p, i) => ({
    ...p, pos: i < 2 ? 'GK' : 'MID', rating: [5, 1, 4, 2, 3, 3][i]
  }));
  const teams = browser(33).split(list);
  assert.ok(teams.every(t => t.avg === 3));
  const pair = teams.find(t => t.players.some(p => p.id === 'p0'));
  assert.ok(pair.players.some(p => p.id === 'p1'));
});

test('after assigning the fallback rating, rating history adds no separate weight', () => {
  const list = roster(18);
  const missing = list.map((p, i) => i < 6 ? { ...p, rating: null, ratings_count: 0 } : p);
  const draw = players => Array.from(browser(11).split(players), t => Array.from(t.players, p => p.id));
  assert.deepEqual(draw(missing), draw(list));
});

test('finds different equally balanced lineups across rerolls, beyond changing team labels', () => {
  const { split } = browser(42);
  const list = roster(18);
  const ratings = [5, 1, 5, 5, 1, 1, 4, 2, 4, 3, 3, 2, 3, 3, 3, 5, 1, 3];
  list.forEach((p, i) => { p.rating = ratings[i]; });
  const draws = new Set();
  for (let i = 0; i < 8; i++) {
    const teams = split(list);
    for (const t of teams) {
      assert.equal(t.avg, 3);
    }
    draws.add(teams.map(t => t.players.map(p => p.id).sort().join(',')).sort().join('|'));
  }
  assert.ok(draws.size > 1);
});

test('gives the smaller teams a modest skill advantage without inflating displayed ratings', () => {
  const { split } = browser(123);
  for (const [n, sizes, ratings] of [
    [13, [5, 4, 4], [3, 3.2, 3.2]],
    [16, [6, 5, 5], [3, 3.2, 3.2]],
    [17, [6, 6, 5], [3, 3, 3.2]]
  ]) {
    const list = roster(n);
    for (const p of list.slice(0, n === 17 ? 1 : 2)) p.rating = n === 13 ? 3.8 : 4;
    const teams = Array.from(split(list)).sort((a, b) => b.players.length - a.players.length);
    assert.deepEqual(teams.map(t => t.players.length), sizes);
    assert.deepEqual(teams.map(t => t.avg), ratings);
    for (const t of teams) {
      assert.equal(t.avg, t.players.reduce((sum, p) => sum + p.r, 0) / t.players.length);
    }
  }
});

test('manual swaps exchange only the selected players and recompute both averages immutably', () => {
  const { swap } = require(script);
  const teams = [
    { name: 'A', avg: 4, players: [{ id: 1, r: 5, pos: 'MID' }, { id: 2, r: 3, pos: 'ATT' }] },
    { name: 'B', avg: 2, players: [{ id: 3, r: 2, pos: 'GK' }] },
    { name: 'C', avg: 4, players: [{ id: 4, r: 4, pos: 'DEF' }] }
  ];
  const before = structuredClone(teams);
  const after = swap(teams, 1, 3);
  assert.deepEqual(teams, before);
  assert.deepEqual(after.map(t => t.name), ['A', 'B', 'C']);
  assert.deepEqual(after.map(t => t.avg), [2.5, 5, 4]);
  assert.deepEqual(after.map(t => t.players.map(p => p.id)), [[2, 3], [1], [4]]);
  for (const id of [1, 2, 99]) assert.deepEqual(swap(teams, 1, id), before);
});
