(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LeagueBalance = factory();
})(globalThis, function () {
  'use strict';

  function shuffle(items) {
    const result = items.slice();
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  const isOver35 = age => Number.isFinite(age) && age > 35;
  const over35Count = team => team.reduce((count,p) => count + Number(isOver35(p.age)),0);

  function averageAge(players) {
    const known = players.filter(p => Number.isFinite(p.age) && p.age > 0);
    return known.length ? known.reduce((sum, p) => sum + p.age, 0) / known.length : null;
  }

  // The manager pitch and both team shares use the same unrounded means.
  const average = values => values.length ? values.reduce((a,b) => a+b,0)/values.length : null;
  function teamStats(teams, roster, preview = false) {
    // Preview uses the same snapshot as the pending swaps. After publication,
    // ignore legacy per-team ratings and join against the current active roster.
    const current = new Map(roster.map(p => [p.id,p]));
    const groups = teams.map(team => team.players.map(player => {
      const p = preview ? player : current.get(player.id);
      const score = Number(preview ? p?.r : p?.rating);
      const rated = (preview ? p?.rated : p?.ratings_count > 0) && score >= 1 && score <= 5;
      const age = Number.isFinite(p?.age) && p.age > 0 ? p.age : null;
      return { score:rated ? score : null, age };
    }));
    const players = groups.flat();
    const ratings = players.map(p=>p.score).filter(Number.isFinite);
    const mean = average(ratings);
    const results = groups.map(group => ({
      ratedCount:group.filter(p => p.score !== null).length,
      rating:mean === null ? null : average(group.map(p => p.score ?? mean)),
      age:average(group.map(p => p.age).filter(Number.isFinite)),
      over35:group.filter(p=>isOver35(p.age)).length
    }));
    function gap(key) {
      const values = results.map(t => t[key]);
      return values.length && values.every(Number.isFinite) ? Math.max(...values)-Math.min(...values) : null;
    }
    return {
      results, total:players.length, ages:players.filter(p=>p.age !== null).length,
      ratings:ratings.length, ratingGap:gap('rating'), ageGap:gap('age'), over35Gap:gap('over35'), mean,
      unequal:groups.some(group=>group.length !== groups[0].length)
    };
  }

  function displayTeam(players) {
    const ordered = players.slice().sort((a, b) => b.r - a.r);
    return {
      players: ordered,
      avg: ordered.reduce((sum, p) => sum + p.r, 0) / ordered.length,
      avgAge: averageAge(ordered)
    };
  }

  // Only the two teams involved in a proposed swap can change their score.
  function improvePair(a, b, cost) {
    let olderGap = over35Count(a) - over35Count(b);
    const initial = cost(a) + cost(b);
    let best = initial;
    for (let x = 0; x < a.length; x++) {
      for (let y = 0; y < b.length; y++) {
        const first = a[x], second = b[y];
        // A cross-age swap may move the extra player from a team with one
        // more over-35 to the other team, preserving the two counts in reverse.
        const transfer = Number(isOver35(first.age)) - Number(isOver35(second.age));
        if (transfer !== 0 && transfer !== olderGap) continue;
        a[x] = second;
        b[y] = first;
        const score = cost(a) + cost(b);
        if (score < best - 1e-9) {
          best = score;
          olderGap -= 2 * transfer;
        } else {
          a[x] = first;
          b[y] = second;
        }
      }
    }
    return best < initial;
  }

  function split(players, teamCount = 3) {
    if ((teamCount !== 3 && teamCount !== 4) || players.length < teamCount) return [];
    const pool = players.slice(0, 6 * teamCount).map(p => {
      const r = Number(p.rating);
      const rated = p.ratings_count > 0 && r >= 1 && r <= 5;
      const age = Number.isFinite(p.age) && p.age > 0 ? p.age : null;
      return { id: p.id, name: p.full_name, pos: null, r, rated, age };
    });
    const rated = pool.filter(p => p.rated);
    const mean = rated.length ? rated.reduce((sum, p) => sum + p.r, 0) / rated.length : 3;
    const meanAge = averageAge(pool);
    for (const p of pool) if (!p.rated) p.r = mean;

    function cost(team) {
      let sum = 0, ageDifference = 0;
      for (const p of team) {
        sum += p.r;
        // Unknown ages contribute zero deviation from the active roster mean.
        if (p.age !== null) ageDifference += p.age - meanAge;
      }
      // Aim for ~0.18 extra stars per player on a team short one player.
      const target = mean + 0.18 * (pool.length / teamCount - team.length);
      // A five-year difference in average age carries the weight of 0.2 stars.
      return (sum / team.length - target) ** 2 + (0.04 * ageDifference / team.length) ** 2;
    }

    const candidates = [];
    const older = over35Count(pool);
    for (let draw = 0; draw < 32; draw++) {
      const teams = Array.from({ length: teamCount }, () => []);
      // Use consecutive round-robin slots for the two age groups, so both
      // total sizes and over-35 counts differ by at most one from the start.
      let nextOlder = pool.length % teamCount === 0 ? draw % teamCount : 0;
      let nextOther = nextOlder + older;
      for (const p of shuffle(pool)) {
        const slot = isOver35(p.age) ? nextOlder++ : nextOther++;
        teams[slot % teamCount].push(p);
      }
      for (let pass = 0; pass < 12; pass++) {
        let improved = false;
        for (let i = 0; i < teamCount - 1; i++) {
          for (let j = i + 1; j < teamCount; j++) {
            if (improvePair(teams[i], teams[j], cost)) improved = true;
          }
        }
        if (!improved) break;
      }
      candidates.push({ teams, score: teams.reduce((total, team) => total + cost(team), 0) });
    }

    const best = Math.min(...candidates.map(c => c.score));
    const close = candidates.filter(c => c.score <= best + 0.003);
    const teams = close[Math.floor(Math.random() * close.length)].teams.map(displayTeam);
    // Give every unordered pair the same chance. Swaps preserve team metadata.
    for (const team of shuffle(teams).slice(0, 2)) team.opens_match = true;
    return teams;
  }

  function swap(teams, firstPlayerId, secondPlayerId) {
    const first = teams.find(t => t.players.some(p => p.id === firstPlayerId));
    const second = teams.find(t => t.players.some(p => p.id === secondPlayerId));
    if (!first || !second || first === second) return teams;
    const a = first.players.find(p => p.id === firstPlayerId);
    const b = second.players.find(p => p.id === secondPlayerId);
    return teams.map(t => {
      if (t !== first && t !== second) return t;
      const players = t.players.map(p => p === a ? b : p === b ? a : p);
      return { ...t, ...displayTeam(players) };
    });
  }

  const stars = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // Player placement on a public pitch or in a shared list must not reveal rating order.
  const byName = new Intl.Collator('he', { numeric: true });
  function publicOrder(players) {
    return players.slice().sort((a,b) =>
      byName.compare(a.name || '',b.name || '') || String(a.id).localeCompare(String(b.id)));
  }
  return { split, swap, publicOrder, isOver35, teamStats, formatRating: value => stars.format(Number(value)) };
});
