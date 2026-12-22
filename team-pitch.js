// One view for saved teams and the interactive manager draw.
// Published lineups contain only IDs and names. Never derive manager data from a public card.
(() => {
  'use strict';
  const h = window.React.createElement;
  const teamLetters = ['א׳', 'ב׳', 'ג׳', 'ד׳'];
  const teamNames = teamLetters.map(letter=>'קבוצה '+letter);
  const average = values => values.length ? values.reduce((a,b) => a+b,0)/values.length : null;
  const display = (value, digits) => Number.isFinite(value) ? value.toFixed(digits) : '—';
  const ltr = text => h('bdi', { dir:'ltr' }, text);

  function Shirt() {
    return h('svg', { className:'yfpitch-shirt', viewBox:'0 0 40 38', 'aria-hidden':true, focusable:false },
      h('path', { d:'M14 3q6 5 12 0l8 3 5 9-7 4-1-3v19H9V16l-1 3-7-4 5-9z',
        fill:'currentColor', stroke:'#081c16', strokeWidth:1.2, strokeLinejoin:'round' }),
      h('path', { d:'M14 3q1 6 6 7 5-1 6-7m-18 14-6-3m30 3 6-3', fill:'none', stroke:'#0c211f', strokeWidth:1.7 }),
      h('path', { d:'M10 13v21h5zm20 0v21h-5zM15 4q5 3 10 0-5 8-10 0', fill:'#0c211f', opacity:0.28 }),
      h('path', { d:'M16 23h8M16 27h8M6 7l7-3m14 0 7 3', stroke:'#fff', strokeWidth:1.5, opacity:0.55 }),
      h('path', { d:'M23 13h4v3l-2 1.5-2-1.5z', fill:'#0d261f', opacity:0.8 }));
  }

  function Lines() {
    return h('div', { className:'yfpitch-markings', 'aria-hidden':true },
      h('svg', { viewBox:'0 0 100 100', preserveAspectRatio:'none', focusable:false },
        h('g', null,
          h('path', { d:'M0 50h100 M22 0Q22 14 42 14h16Q78 14 78 0 M22 100Q22 86 42 86h16Q78 86 78 100 M40 0v-2h20v2 M40 100v2h20v-2 M0 4q5 0 5-4 M95 0q0 4 5 4 M0 96q5 0 5 4 M95 100q0-4 5-4',
            vectorEffect:'non-scaling-stroke', fill:'none', stroke:'currentColor', strokeWidth:1.25 }),
          h('path', { d:'M50 9v.1M50 91v.1M50 50v.1', stroke:'currentColor', strokeWidth:3.4,
            vectorEffect:'non-scaling-stroke', strokeLinecap:'round' }))));
  }

  function managerStats(teams, roster, preview) {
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
      rating:mean === null ? null : average(group.map(p => p.score ?? mean)),
      age:average(group.map(p => p.age).filter(Number.isFinite)),
      over35:group.filter(p=>window.LeagueBalance.isOver35(p.age)).length
    }));
    function gap(key) {
      const values = results.map(t => t[key]);
      return values.every(Number.isFinite) ? Math.max(...values)-Math.min(...values) : null;
    }
    return {
      results, total:players.length, ages:players.filter(p=>p.age !== null).length,
      ratings:ratings.length, ratingGap:gap('rating'), ageGap:gap('age'), over35Gap:gap('over35'), mean,
      unequal:groups.some(group=>group.length !== groups[0].length)
    };
  }

  function Balance({ stats }) {
    const { ages, ratings, total, mean, ratingGap, ageGap, over35Gap, unequal } = stats;
    // Interpret the displayed spreads only. This never changes the draw.
    const stars = Number(ratingGap?.toFixed(2)), years = Number(ageGap?.toFixed(1));
    const level = over35Gap > 1 ? 'פער של ' + over35Gap + ' שחקנים מעל גיל 35'
      : ratings < total || ages < total || !Number.isFinite(stars) || !Number.isFinite(years)
      ? 'נתונים חלקיים'
      : stars <= .2 && years <= 5 ? 'איזון גבוה'
      : stars <= .4 && years <= 10 ? 'איזון בינוני' : 'פערים גדולים';
    return h('section', { className:'yfpitch-balance', 'aria-label':'איזון הקבוצות' },
      h('div', { className:'yfpitch-head' },
        h('strong', null, 'איזון הקבוצות'),
        h('span', { className:'yfpitch-lock' },
          h('svg', { width:14, height:14, viewBox:'0 0 20 20', 'aria-hidden':true,
            fill:'none', stroke:'currentColor', strokeWidth:1.7 },
            h('rect', { x:3,y:8,width:14,height:10,rx:2 }),
            h('path', { d:'M6 8V6a4 4 0 0 1 8 0v2 M10 12v2' })), 'למנהל בלבד')),
      h('div', { className:'yfpitch-stats', 'aria-live':'polite', 'aria-atomic':true },
        h('span', null, 'פער בדירוג הממוצע ', h('strong', null, ltr(display(ratingGap,2) + (ratingGap !== null ? ' ★' : '')))),
        h('span', null, 'פער בגיל הממוצע ', h('strong', null, ltr(display(ageGap,1)), ageGap !== null && ' שנים'))),
      ages > 0 && h('div', { className:'yfpitch-over35', 'aria-live':'polite', 'aria-atomic':true },
        'מעל גיל 35',
        stats.results.map(({over35},i)=>h('span', { key:i },
          h('bdi', null, h('span', null, 'קבוצה '), teamLetters[i]), h('strong', null, over35)))),
      h('details', { className:'yfpitch-level' },
        h('summary', null, h('strong', { className:over35Gap > 1 ? 'yfpitch-warning' : undefined }, level),
          over35Gap > 1 ? ' · הסבר' : ' · איך נקבעת רמת האיזון?'),
        h('p', null, 'בחלוקה אוטומטית מפזרים את השחקנים מעל גיל 35 כך שההפרש בין הקבוצות יהיה לכל היותר שחקן אחד.'),
        h('p', null, 'משווים את הממוצע הגבוה לנמוך בכל מדד. פער של עד 0.20 כוכבים ועד 5 שנים נחשב לאיזון גבוה. עד 0.40 כוכבים ועד 10 שנים נחשב לאיזון בינוני. מעבר לכך הפערים גדולים. אם חסרים נתונים, מוצגים רק המדדים הזמינים.')),
      unequal && h('p', null, 'כשחסר שחקן, החלוקה מכוונת לדירוג מעט גבוה יותר בקבוצה הקטנה.'),
      ratings < total && h('p', null, ratings
        ? 'לשחקנים ללא דירוג חושב ממוצע המדורגים במשחק (' + display(mean,2) + ').'
        : 'עדיין אין דירוגים להשוואה. בחלוקה כל השחקנים קיבלו 3 כוכבים.'),
      ages < total && h('p', null, ages ? 'נתוני הגיל מבוססים על ' + ages + ' מתוך ' + total + ' שחקנים.'
        : 'אין נתוני גיל להשוואה.'));
  }

  function Team({ team, index, stats, onSelect, selectedId, disabled }) {
    const title = team.name || teamNames[index];
    // Positions on the illustration are alphabetical, independent of strength and role.
    const players = window.LeagueBalance.publicOrder(team.players);
    return h('section', { className:'yfpitch-team', role:'group', 'aria-label':title },
      h('h4', null, h('span', { className:'yfpitch-head' },
        h('span', { className:'yfpitch-title' }, h(Shirt), title),
        h('span', { className:'yfpitch-count' }, players.length === 1 ? 'שחקן אחד' : players.length + ' שחקנים')),
      stats && h('span', { className:'yfpitch-stats' },
        h('span', null, 'דירוג ממוצע ', h('strong', null, ltr(display(stats.rating,2) + (stats.rating !== null ? ' ★' : '')))),
        h('span', null, 'גיל ממוצע ', h('strong', null, ltr(display(stats.age,1)))))),
      h('div', { className:'yfpitch-field', 'data-size':players.length },
        h(Lines),
        players.map(player => h(onSelect ? 'button' : 'div', {
          key:player.id, className:'yfpitch-player',
          ...(onSelect && { type:'button', disabled, 'aria-pressed':selectedId === player.id, onClick:()=>onSelect(player,index) })
        }, h(Shirt), h('bdi', { className:'yfpitch-name' }, player.name),
        onSelect && h('bdi', { dir:'ltr',className:'yfpitch-score' }, display(player.r,2) + (player.rated ? ' ★' : ' *'))))));
  }

  window.LeagueTeamPitch = function LeagueTeamPitch({ teams, roster = [], isAdmin, selectedId, onSelect, disabled }) {
    const preview = isAdmin === true && typeof onSelect === 'function';
    const stats = isAdmin === true && managerStats(teams,roster,preview);
    return h('div', { className:'yfpitch', dir:'rtl', 'data-teams':teams.length },
      stats && h(Balance, { stats }),
      h('div', { className:'yfpitch-grid' }, teams.map((team,index) => h(Team, {
        key:index, team, index, stats:stats?.results?.[index],
        onSelect:preview ? onSelect : null, selectedId, disabled
      }))));
  };
})();
