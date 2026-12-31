// The administrator endpoint returns only approved players and the peers they rated.
(function () {
  'use strict';
  const byName = new Intl.Collator('he', { numeric: true, sensitivity: 'base' });
  const givenLabels = ['הכול', 'דירגו את כולם', 'דירגו חלק', 'טרם דירגו'];
  const receivedLabels = ['הכול', 'קיבלו מכולם', 'קיבלו מחלקם', 'טרם קיבלו'];

  function directory(rows) {
    const players = new Map(rows.map(({ id, full_name }) =>
      [id, { id, name: full_name, given: new Set(), received: new Set() }]));
    for (const { id, rated_ids } of rows) {
      for (const other of rated_ids || []) {
        if (id === other || !players.has(other)) continue;
        players.get(id).given.add(other);
        players.get(other).received.add(id);
      }
    }
    return Array.from(players.values()).sort((a, b) => byName.compare(a.name, b.name));
  }

  function PlayerRow({ player, players, mode, open, onToggle }) {
    const h = window.React.createElement;
    const detailsId = window.React.useId();
    const others = players.length - 1;
    const done = player[mode];
    const count = done.size;
    const left = others - count;
    const given = mode === 'given';
    const status = !left ? 'הושלם' : given
      ? (left === 1 ? 'נותר 1' : 'נותרו ' + left)
      : (left === 1 ? 'חסר 1' : 'חסרים ' + left);

    function peers(already, title) {
      const list = players.filter(p => p.id !== player.id && done.has(p.id) === already);
      return h('section', null,
        h('h4', null, title + ' (' + list.length + ')'),
        list.length ? h('ul', null, list.map(p => h('li', { key: p.id }, h('bdi', null, p.name, window.LeagueCaptain?.player(p.id)))))
          : h('p', null, already ? 'אין עדיין דירוגים' : 'אין דירוגים חסרים'));
    }

    return h('li', { className: 'yfpr-player', 'data-progress': !left ? 'complete' : count ? 'partial' : 'none' },
      h('button', { type: 'button', className: 'yfpr-player-toggle', onClick: onToggle,
        'aria-expanded': open, 'aria-controls': open ? detailsId : undefined,
        'aria-label': player.name + (given ? ' · דירג ' : ' · קיבל דירוג מ־') + count + ' מתוך ' + others + ' · ' + status },
        h('bdi', null, player.name, window.LeagueCaptain?.player(player.id)),
        h('span', { className: 'yfpr-fraction', dir: 'ltr' }, count + '/' + others),
        h('span', { className: 'yfpr-bar' }, h('span', { style: { width: (100 * count / others) + '%' } })),
        h('span', { className: 'yfpr-left' }, status),
        h('span', { className: 'yfpr-arrow', 'aria-hidden': true })),
      open && h('div', { className: 'yfpr-details', id: detailsId },
        peers(false, given ? 'טרם דירג' : 'טרם דירגו אותו'),
        peers(true, given ? 'כבר דירג' : 'כבר דירגו אותו')));
  }

  window.LeagueRatingProgress = function LeagueRatingProgress({ db }) {
    const { createElement: h, useState, useRef, useEffect, useId } = window.React;
    const useViewState = window.LeagueResume?.useState ?? ((key, initial) => useState(initial));
    const headingId = useId();
    const refresh = useRef(null);
    const [players, setPlayers] = useState(null);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    // Restore only navigation. Player names and relationships always come from a fresh manager request.
    const [savedMode, setMode] = useViewState('progress.mode', 'given');
    const [savedFilter, setFilter] = useViewState('progress.filter', 0);
    const [expanded, setExpanded] = useViewState('progress.expanded', null);
    const mode = savedMode === 'received' ? 'received' : 'given';
    const filter = Number.isInteger(savedFilter) && savedFilter >= 0 && savedFilter < givenLabels.length ? savedFilter : 0;
    const [query, setQuery] = useState('');

    useEffect(() => {
      let active = true, pending = false;
      async function load() {
        if (!active || pending) return;
        pending = true;
        setLoading(true);
        try {
          const { data, error } = await db.rpc('admin_rating_progress');
          if (!active) return;
          if (error || !Array.isArray(data)) throw new Error('Progress unavailable');
          setPlayers(directory(data));
          setFailed(false);
        } catch {
          if (active) {
            setPlayers(null);
            setFailed(true);
          }
        } finally {
          pending = false;
          if (active) setLoading(false);
        }
      }
      function check() {
        if (!document.hidden) load();
      }
      refresh.current = load;
      setPlayers(null);
      setFailed(false);
      load();
      const timer = setInterval(check, 45000);
      window.addEventListener('focus', check);
      document.addEventListener('visibilitychange', check);
      return () => {
        active = false;
        clearInterval(timer);
        window.removeEventListener('focus', check);
        document.removeEventListener('visibilitychange', check);
      };
    }, [db]);

    const header = h('div', { className: 'yfpr-head' },
      h('h2', { id: headingId }, 'מעקב דירוגים'),
      h('button', { type: 'button', className: 'yfpr-refresh', disabled: loading, onClick: () => refresh.current() },
        h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none', stroke: 'currentColor',
          strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M20 4v6h-6M20 10a8.25 8.25 0 1 0-.75 6' })),
        'רענון'));
    function panel(content) {
      return h('section', { className: 'yfpr-panel', dir: 'rtl', 'aria-labelledby': headingId }, header, content);
    }
    if (failed) return panel(h('p', { role: 'alert', className: 'yfpr-message' },
      'לא הצלחנו לטעון את ההתקדמות. אפשר לנסות שוב בלחיצה על רענון.'));
    if (!players) return panel(h('p', { role: 'status', className: 'yfpr-message' }, 'טוען נתוני דירוגים…'));
    if (players.length < 2) return panel(h('p', { className: 'yfpr-message' }, players.length
      ? 'כדי לעקוב אחרי הדירוגים נדרשים לפחות שני שחקנים מאושרים.'
      : 'אין שחקנים מאושרים להצגה.'));

    const given = mode === 'given';
    const labels = given ? givenLabels : receivedLabels;
    const counts = [players.length, 0, 0, 0];
    const search = query.trim().toLocaleLowerCase();
    const shown = players.filter(player => {
      const count = player[mode].size;
      const status = count === players.length - 1 ? 1 : count ? 2 : 3;
      counts[status]++;
      return (!filter || filter === status) && player.name.toLocaleLowerCase().includes(search);
    });
    // Prioritize those with the most left to do. Equal counts retain the name order.
    shown.sort((a, b) => a[mode].size - b[mode].size);

    function direction(value, label) {
      return h('button', { type: 'button', 'aria-pressed': value === mode, onClick: () => {
        if (mode !== value) {
          setMode(value);
          setFilter(0);
        }
      } }, label);
    }

    return panel(h(window.React.Fragment, null,
      h('div', { role: 'group', 'aria-label': 'כיוון הדירוג', className: 'yfpr-switch' },
        direction('given', 'דירוגים שנתנו'), direction('received', 'דירוגים שקיבלו')),
      h('p', { className: 'yfpr-caption' },
        given ? 'כמה שחקנים אחרים כל אחד דירג?' : 'כמה שחקנים אחרים דירגו כל אחד?',
        ' דירוגי מנהלים אינם נספרים.'),
      h('div', { role: 'group', 'aria-label': 'סינון לפי התקדמות', className: 'yfpr-filters' },
        labels.map((label, i) => h('button', { key: i, type: 'button', 'aria-pressed': filter === i,
          onClick: () => setFilter(i) }, h('b', null, counts[i]), h('span', null, label)))),
      h('div', { className: 'yfpr-search' },
        h('input', { type: 'search', 'aria-label': 'חיפוש לפי שם שחקן', placeholder: 'חיפוש לפי שם שחקן',
          value: query, onChange: e => setQuery(e.target.value) }),
        h('span', { role: 'status' }, shown.length + ' מתוך ' + players.length)),
      shown.length
        ? h('ul', { className: 'yfpr-list' }, shown.map(player =>
          h(PlayerRow, { key: player.id, player, players, mode, open: expanded === player.id,
            onToggle: () => setExpanded(expanded === player.id ? null : player.id) })))
        : h('p', { className: 'yfpr-message' }, 'לא נמצאו שחקנים מתאימים. נסו שם אחר או סינון אחר.')));
  };
})();
