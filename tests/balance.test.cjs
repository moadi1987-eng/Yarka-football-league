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

test('ratings round to two decimal places only when displayed', () => {
  const { formatRating } = require(script);
  assert.equal(formatRating(12.5 / 3), '4.17');
  assert.equal(formatRating('4.335'), '4.34');
  assert.equal(formatRating(3.5), '3.50');
});

test('a saved lineup preview reuses membership, labels and openers, with current stats and no draw', () => {
  const api = require(script);
  for (const count of [3,4]) {
    const active = roster(count * 6 - 2).map((p,i) => ({
      ...p, age:i % 3 ? 22+i : null, rating:i % 4 + 1, ratings_count:i%5 ? 1 : 0
    }));
    const saved = structuredClone(browser(11).split(active, count)).map((t,i)=>({
      name:'Team '+i, ...(t.opens_match ? {opens_match:true} : {}),
      players:t.players.map(p=>({id:p.id,name:'Saved '+p.name,age:85,r:4.99,phone:'private'}))
    }));
    const snapshot = structuredClone(saved);
    const view = api.previewLineup(saved, active, count);
    const members = teams => Array.from(teams,t=>Array.from(t.players,p=>p.id).sort());
    assert.deepEqual(members(view),members(saved));
    assert.deepEqual(view.map(t=>!!t.opens_match),saved.map(t=>!!t.opens_match));
    assert.deepEqual(api.teamStats(view,active,true),api.teamStats(saved,active));
    assert.doesNotMatch(JSON.stringify(view),/private|4\.99/);
    assert.ok(view.every(t=>t.players.every(p=>p.name.startsWith('Saved '))));
    assert.deepEqual(saved,snapshot);
    assert.deepEqual(api.previewLineup(saved,active.slice(1),count),[]);
    assert.deepEqual(api.previewLineup(saved,active,count===3 ? 4 : 3),[]);
    saved[0].players[0] = saved[1].players[0];
    assert.deepEqual(api.previewLineup(saved,active,count),[]);
  }
});

test('teammate options cannot worsen the ordinary draw or change player scores, bench or opening pair', () => {
  for (const count of [3,4]) {
    const capacity = count * 6;
    for (const total of [count, 13, capacity-2, capacity, capacity+4]) {
      for (let seed=1;seed<=8;seed++) {
        const list = roster(total).map((p,i)=>Object.freeze({...p,
          age:(i+seed)%7===0?null:18+(i*13+seed)%29,
          rating:2+((i*17+seed)%29)/10, ratings_count:i%4===0?0:3
        }));
        const expected=structuredClone(browser(seed).split(list,count));
        const api=browser(seed);
        const options=structuredClone(api.drawOptions(list,count));
        assert.deepEqual(options[0],expected);
        assert.ok(options.length>=1 && options.length<=64);
        const baseline=api.teamStats(expected,list,true);
        const members=teams=>teams.flatMap(t=>t.players).sort((a,b)=>a.id.localeCompare(b.id));
        for (const teams of options) {
          const stats=api.teamStats(teams,list,true);
          assert.ok(stats.over35Gap<=1);
          for(const key of ['ratingGap','ageGap']) if(baseline[key]!=null) {
            assert.ok(stats[key]!=null && stats[key]<=baseline[key]+1e-9);
          }
          assert.ok(range(teams.map(t=>t.players.length))<=1);
          assert.deepEqual(teams.map(t=>!!t.opens_match),expected.map(t=>!!t.opens_match));
          assert.deepEqual(members(teams),members(expected));
        }
      }
    }
    const equivalent=browser(4).drawOptions(roster(capacity).map(p=>({...p,age:30})),count);
    assert.ok(equivalent.length>1);
    assert.ok(equivalent.every(groups=>groups.every(team=>team.avg===3 && team.avgAge===30)));
  }
});

test('every opening pair is possible and a player swap leaves the selected teams intact', () => {
  const { split, swap } = browser(831);
  const opening = teams => Array.from(teams, (team, i) => team.opens_match === true ? i : null)
    .filter(i => i !== null);
  for (const count of [3, 4]) {
    const pairs = new Set();
    for (let n = 0; n < 100; n++) {
      const teams = split(roster(2 * count + 1), count);
      const pair = opening(teams);
      assert.equal(pair.length, 2);
      pairs.add(pair.join(','));
      const other = teams.find(t => !t.opens_match);
      const moved = swap(teams, teams[pair[0]].players[0].id, other.players[0].id);
      assert.deepEqual(opening(moved), pair);
    }
    assert.equal(pairs.size, count * (count - 1) / 2);
  }
});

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
    { id: 'p0', name: 'Player 0', pos: null, r: 4.5, rated: true, age: null });
  assert.equal(players.filter(p => p.rated).length, 2);
  assert.ok(players.filter(p => !p.rated).every(p => p.r === 3.5));
  const unrated = roster(13).map(p => ({ ...p, rating: null, ratings_count: 0 }));
  assert.ok(split(unrated).every(t => t.avg === 3 && t.players.every(p => !p.rated)));
});

test('the same futsal draw ignores legacy positions and preferred feet', () => {
  for (const n of [13, 16, 18]) {
    const list = roster(n).map((p, i) => ({ ...p, rating: 1 + i % 5, age: 18 + i }));
    const legacy = list.map((p, i) => ({
      ...p, pos: ['GK', 'DEF', 'MID', 'ATT'][i % 4], strong_foot: i % 2 ? 'left' : 'right'
    }));
    const draw = players => structuredClone(browser(123).split(players));
    assert.deepEqual(draw(legacy), draw(list));
  }
});

test('balances ages and ratings together without preferring older or younger players', () => {
  const list = roster(18).map((p, i) => ({
    ...p, age: i < 9 ? 18 : 48, rating: [1, 3, 5][i % 3]
  }));
  const draw = players => Array.from(browser(77).split(players));
  const teams = draw(list);
  assert.deepEqual(teams.map(t => t.avgAge), [33, 33, 33]);
  assert.deepEqual(teams.map(t => t.avg), [3, 3, 3]);
  for (const t of teams) {
    assert.equal(t.players.filter(p => p.age === 18).length, 3);
    assert.equal(t.players.filter(p => p.age === 48).length, 3);
  }
  const ids = groups => groups.map(t => Array.from(t.players, p => p.id));
  assert.deepEqual(ids(draw(list.map(p => ({ ...p, age: 66 - p.age })))), ids(teams));
});

test('retains skill balance within the same age band when equal ages would force a full star between teams', () => {
  const list = roster(6).map((p, i) => ({
    ...p, age: [36, 36, 56, 56, 46, 46][i], rating: [1, 5, 2, 4, 3, 3][i]
  }));
  assert.ok(browser(18).split(list).every(t => t.avg === 3));
});

test('unknown ages count neutrally in the draw but never become displayed ages', () => {
  const list = roster(18).map((p, i) => ({
    ...p, age: [20, 40, 30][i % 3], rating: 1 + i % 5
  }));
  const missing = list.map(p => p.age === 30 ? { ...p, age: null } : p);
  const draw = players => Array.from(browser(831).split(players), t => Array.from(t.players, p => p.id));
  assert.deepEqual(draw(missing), draw(list));

  const sparse = roster(19);
  Object.assign(sparse[0], { age: 27, phone: 'private', birth_date: 'private' });
  sparse[1].age = NaN;
  sparse[2].age = 0;
  sparse[3].age = Infinity;
  sparse[18].age = 81;
  const teams = require(script).split(sparse);
  assert.equal(teams.filter(t => t.avgAge === null).length, 2);
  const known = teams.find(t => t.avgAge !== null);
  assert.equal(known.avgAge, 27);
  assert.deepEqual(known.players.find(p => p.id === 'p0'),
    { id: 'p0', name: 'Player 0', pos: null, r: 3, rated: true, age: 27 });
  assert.ok(teams.flatMap(t => t.players).filter(p => p.id !== 'p0').every(p => p.age === null));
  assert.ok(require(script).split(roster(13)).every(t => t.avgAge === null));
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
    { name: 'A', avg: 4, avgAge: 21, players: [{ id: 1, r: 5, age: null }, { id: 2, r: 3, age: 21 }] },
    { name: 'B', avg: 2, avgAge: 38, players: [{ id: 3, r: 2, age: 38 }] },
    { name: 'C', avg: 4, avgAge: 42, players: [{ id: 4, r: 4, age: 42 }] }
  ];
  const before = structuredClone(teams);
  const after = swap(teams, 1, 3);
  assert.deepEqual(teams, before);
  assert.deepEqual(after.map(t => t.name), ['A', 'B', 'C']);
  assert.deepEqual(after.map(t => t.avg), [2.5, 5, 4]);
  assert.deepEqual(after.map(t => t.avgAge), [29.5, null, 42]);
  assert.deepEqual(after.map(t => t.players.map(p => p.id)), [[2, 3], [1], [4]]);
  for (const id of [1, 2, 99]) assert.deepEqual(swap(teams, 1, id), before);
});

test('public team order is independent of skill and never mutates the manager preview',()=>{
 const {publicOrder}=require('../balance.js');
 const players=[{id:'c',name:'יוסף',r:5},{id:'b',name:'אמיר',r:4},{id:'a',name:'אמיר',r:2}];
 assert.deepEqual(publicOrder(players).map(p=>p.id),['a','b','c']);
 assert.deepEqual(publicOrder([...players].reverse()).map(p=>p.id),['a','b','c']);
 assert.deepEqual(players.map(p=>p.id),['c','b','a']);
});

test('only known ages strictly above 35 count',()=>{
  const {isOver35}=require(script);
  for(const value of [null,undefined,NaN,Infinity,0,34,35]) assert.equal(isOver35(value),false);
  assert.equal(isOver35(36),true);
});

function over35Counts(teams) {
  return Array.from(teams, team => team.players.filter(p => p.age > 35).length).sort((a,b)=>b-a);
}

test('five over 35 split 2/2/1 on every reroll while maintaining skill and age balance', () => {
  const ages = [36, 39, 42, 45, 48, 35, 35, 35, 34, 33, 32, 31, 30, 28, 27, 25, 23, 22, 72, 67];
  const list = roster(ages.length).map((p,i)=>({...p,age:ages[i],rating:2.5+(i%6)*0.5}));
  const {split} = browser(95);
  for (let i=0; i<12; i++) {
    const teams = Array.from(split(list));
    assert.deepEqual(over35Counts(teams),[2,2,1]);
    assert.deepEqual(teams.map(t=>t.players.length),[6,6,6]);
    assert.ok(range(teams.map(t=>t.avg))<=0.2);
    assert.ok(range(teams.map(t=>t.avgAge))<=1.5);
    assert.ok(teams.every(t=>t.players.every(p=>p.age<=48)));
  }
});

test('the over-35 limit holds for all roster sizes, even when age and skill are correlated', () => {
  const {split} = require(script);
  for (let size=3; size<=18; size++) {
    for (let older=0; older<=size; older++) {
      const list = roster(size).map((p,i)=>({...p,
        age:i<older ? 36+i : [35,19,null][i%3], rating:i<older?5:1}));
      const teams = split(list);
      const counts = over35Counts(teams);
      assert.equal(counts.reduce((a,b)=>a+b,0),older);
      assert.ok(range(counts)<=1,JSON.stringify({size,older,counts}));
      assert.ok(range(teams.map(t=>t.players.length))<=1);
      assert.deepEqual(teams.flatMap(t=>t.players.map(p=>p.id)).sort(),list.map(p=>p.id).sort());
    }
  }
});

test('over-35 distribution wins when identical mean ratings would group two older players together', () => {
  const list = roster(6).map((p,i)=>({...p,age:[20,20,40,40,30,30][i],rating:[1,5,2,4,3,3][i]}));
  const teams = Array.from(browser(18).split(list));
  assert.deepEqual(over35Counts(teams),[1,1,0]);
  assert.deepEqual(teams.map(t=>t.avg).sort(),[2.5,3,3.5]);
});

test('four teams use up to 24 active players while default draws still stop at 18', () => {
  const { split } = require(script);
  const list = Object.freeze(roster(26).map((p, i) => Object.freeze({
    ...p, age: i < 5 ? 38 : 25, rating: i >= 24 ? 5 : 3, ratings_count: i === 23 ? 0 : 1
  })));
  assert.deepEqual(structuredClone(browser(42).split(list)), structuredClone(browser(42).split(list, 3)));
  assert.equal(split(list).flatMap(t => t.players).length, 18);
  for (let n = 0; n < 4; n++) assert.deepEqual(split(list.slice(0, n), 4), []);
  for (const size of [18, 20, 22, 24, 26]) {
    const teams = split(list.slice(0, size), 4);
    const count = Math.min(size, 24);
    assert.deepEqual(teams.map(t => t.players.length),
      [0, 1, 2, 3].map(i => Math.ceil((count - i) / 4)));
    assert.deepEqual(over35Counts(teams), [2, 1, 1, 1]);
    assert.deepEqual(teams.flatMap(t => t.players.map(p => p.id)).sort(), list.slice(0, count).map(p => p.id).sort());
    assert.ok(teams.every(t => t.avg === 3), 'reserve ratings must not affect the fallback');
  }
});

test('every four-team draw keeps both team sizes and over-35 counts within one', () => {
  const { split } = require(script);
  for (let size = 4; size <= 24; size++) {
    for (let older = 0; older <= size; older++) {
      const list = roster(size).map((p, i) => ({
        ...p, age: i < older ? 36 + i : [35, 19, null][i % 3], rating: i < older ? 5 : 1
      }));
      const teams = split(list, 4);
      const counts = over35Counts(teams);
      assert.equal(teams.length, 4);
      assert.equal(counts.reduce((a, b) => a + b, 0), older);
      assert.ok(range(counts) <= 1, JSON.stringify({ size, older, counts }));
      assert.ok(range(teams.map(t => t.players.length)) <= 1);
    }
  }
});

test('four-team rerolls balance both skill and age and retain the fourth team on a manual swap', () => {
  const { split, swap } = browser(241);
  const list = roster(24).map((p, i) => ({
    ...p, age: i < 12 ? 20 : 40, rating: [1, 3, 5][i % 3]
  }));
  const draws = new Set();
  for (let i = 0; i < 8; i++) {
    const teams = structuredClone(split(list, 4));
    assert.deepEqual(teams.map(t => [t.avg, t.avgAge]), Array(4).fill([3, 30]));
    draws.add(teams.map(t => t.players.map(p => p.id).sort().join(',')).sort().join('|'));
  }
  assert.ok(draws.size > 1);
  const names = ['קבוצה א׳', 'קבוצה ב׳', 'קבוצה ג׳', 'קבוצה ד׳'];
  const teams = structuredClone(split(list, 4)).map((t, i) => ({ ...t, name: names[i] }));
  const first = teams[0].players[0], fourth = teams[3].players.at(-1);
  const swapped = swap(teams, first.id, fourth.id);
  assert.deepEqual(swapped.map(t => t.name), names);
  assert.equal(swapped[1], teams[1]);
  assert.equal(swapped[2], teams[2]);
  assert.ok(swapped[3].players.includes(first) && swapped[0].players.includes(fourth));
  for (const t of [swapped[0], swapped[3]]) {
    assert.equal(t.avg, t.players.reduce((sum, p) => sum + p.r, 0) / 6);
    assert.equal(t.avgAge, t.players.reduce((sum, p) => sum + p.age, 0) / 6);
  }
});
