// Static React client. The hub supplies the manager client and owns live subscriptions.
// This control is also available before a player identifies or registers.
window.LeagueReminder = (() => {
  const calendarTitle = 'ירכא ליג · פתיחת ההרשמה למשחק';
  const calendarTime = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const calendarText = value => value.replace(/([\\;,])/g, '\\$1').replace(/\r\n?|\n/g, '\\n');
  const revisions = new Map();

  // A schedule may move in either direction. Remember only its public opening
  // timestamp and revision, and only when this browser actually exports a file.
  function sequence(id, opening) {
    const key = 'yfl_calendar_' + id;
    let old = revisions.get(key);
    try {
      const stored = JSON.parse(localStorage.getItem(key));
      if (Number.isSafeInteger(stored?.sequence) && stored.sequence >= (old?.sequence ?? 0)) old = stored;
    } catch { /* Storage may be disabled. */ }
    const next = { opening, sequence: old ? old.sequence + Number(old.opening !== opening) : 0 };
    revisions.set(key, next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* In-memory revision only. */ }
    return next.sequence;
  }

  // RFC 5545 counts UTF-8 bytes, including the space at the start of a continuation.
  function foldCalendarLine(line) {
    const encoder = new TextEncoder();
    let result = '', bytes = 0;
    for (const char of line) {
      const size = encoder.encode(char).length;
      if (bytes + size > 75) {
        result += '\r\n ';
        bytes = 1;
      }
      result += char;
      bytes += size;
    }
    return result;
  }

  function CalendarReminder({ game, opening }) {
    const h = window.React.createElement;
    const id = encodeURIComponent(game.id);
    const direct = window.location.origin + '/?game=' + id;
    const date = day => day.split('-').reverse().join('/');
    const time = window.LeagueTime;
    const details = [
      'פתיחת ההרשמה ב־' + date(time.today(opening)) + ' בשעה ' + time.hm(game.opens_at) + ' (שעון ישראל)',
      'המשחק ב־' + date(game.game_date) + ' בשעה ' + game.start_time.slice(0, 5) + ' (שעון ישראל)',
      game.field?.trim(), 'להרשמה למשחק', direct
    ].filter(Boolean).join('\n');
    const start = calendarTime(opening), end = calendarTime(opening + 15 * 60000);
    const google = new URL('https://calendar.google.com/calendar/render');
    google.search = new URLSearchParams({ action: 'TEMPLATE', text: calendarTitle, dates: start + '/' + end,
      details, ctz: 'Asia/Jerusalem' });

    function download() {
      const lines = [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Yarka League//Registration Opening//HE',
        'CALSCALE:GREGORIAN', 'BEGIN:VEVENT', 'UID:registration-' + id + '@yarka-football-league.vercel.app',
        'SEQUENCE:' + sequence(id, opening), 'DTSTAMP:' + calendarTime(Date.now()),
        'DTSTART:' + start, 'DTEND:' + end, 'TRANSP:TRANSPARENT',
        'SUMMARY:' + calendarText(calendarTitle), 'DESCRIPTION:' + calendarText(details), 'URL:' + direct,
        'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:PT0S', 'DESCRIPTION:' + calendarText(calendarTitle),
        'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'
      ];
      const text = lines.map(foldCalendarLine).join('\r\n') + '\r\n';
      const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'yarka-league-registration-' + start.slice(0, 8) + '.ics';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }

    return h('div', { className: 'yfm-calendar', dir: 'rtl' },
      h('div', { className: 'yfm-calendar-actions' },
        h('button', { type: 'button', onClick: download },
          h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
            strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
            h('rect', { x: 3, y: 5, width: 18, height: 16, rx: 3 }),
            h('path', { d: 'M7 3v4M17 3v4M3 10h18M12 13v5M9.5 15.5h5' })),
          'הוספה ליומן בטלפון'),
        h('a', { href: google.href, target: '_blank', rel: 'noopener noreferrer' }, 'יומן Google')),
      h('p', null, 'שמרו ביומן ובחרו התראה בזמן פתיחת ההרשמה. אם מועד הפתיחה ישתנה, מחקו את התזכורת הישנה והוסיפו אותה מחדש.'));
  }

  const hints = {
    checking: 'בודק אם יש תזכורת במכשיר הזה…',
    off: 'התזכורת תישלח למכשיר הזה בלבד. ההרשמה למשחק בנפרד.',
    on: 'התזכורת פעילה במכשיר הזה. נודיע לכם כשההרשמה תיפתח.',
    denied: 'ההתראות חסומות. אפשר לאפשר אותן בהגדרות האתר בדפדפן.',
    unsupported: 'הדפדפן הזה לא תומך בתזכורות למכשיר.',
    install: 'לתזכורת באייפון או באייפד, פתחו את האתר ב־Safari ובחרו ״שיתוף״ ואז ״הוספה למסך הבית״. פתחו את האתר מהסמל החדש.',
    error: 'לא הצלחנו לבדוק אם התזכורת פעילה.'
  };

  function ReminderControl({ db, gameId, phone }) {
    const { createElement: h, useState, useRef, useEffect } = window.React;
    const [state, setState] = useState('checking');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const revision = useRef(0);
    const saving = useRef(false);

    async function refresh() {
      if (saving.current || document.hidden) return;
      const version = ++revision.current;
      const result = await (phone ? window.LeaguePush.reportStatus(db, phone) : window.LeaguePush.status(db, gameId));
      if (version === revision.current) {
        setState(result);
        setError('');
      }
    }

    useEffect(() => {
      refresh();
      window.addEventListener('focus', refresh);
      if (phone) window.addEventListener('league-report-reminder', refresh);
      document.addEventListener('visibilitychange', refresh);
      return () => {
        revision.current++;
        window.removeEventListener('focus', refresh);
        window.removeEventListener('league-report-reminder', refresh);
        document.removeEventListener('visibilitychange', refresh);
      };
    }, [db, gameId, phone]);

    async function toggle() {
      if (saving.current) return;
      if (state === 'error') {
        setState('checking');
        return refresh();
      }
      // A permission prompt can trigger focus changes before the save has finished.
      saving.current = true;
      revision.current++;
      setBusy(true);
      setError('');
      const result = await (phone ? window.LeaguePush.toggleReport(db, phone, state)
        : window.LeaguePush.toggleReminder(db, gameId, state));
      if (result === 'worker') {
        setError('רכיב ההתראות עדיין לא התעדכן. רעננו את האתר ונסו שוב.');
      } else if (result === 'error') {
        setError(state === 'on' ? 'ביטול התזכורת נכשל. נסו שוב.' : 'שמירת התזכורת נכשלה. נסו שוב.');
      } else {
        setState(result);
        if (phone) window.dispatchEvent(new Event('league-report-reminder'));
      }
      saving.current = false;
      setBusy(false);
    }

    const label = { on: phone ? 'ביטול תזכורות לדיווח' : 'ביטול התזכורת',
      off: phone ? 'תזכורת לדיווח בסיום המשחק' : 'תזכורת לפתיחת ההרשמה', error: 'ניסיון חוזר' }[state];
    const hint = phone && ({
      off: 'הפעלה אחת במכשיר הזה לכל המשחקים שלך. נזכיר לך בסיום אם יש לך נתונים שטרם דיווחת.',
      on: 'התזכורת פעילה במכשיר הזה לכל המשחקים שלך. אם כבר דיווחת, לא נשלח תזכורת.'
    })[state];
    return h('div', { className: 'yfm-reminder' + (phone ? ' yfm-report-reminder' : ''), dir: 'rtl' },
      phone && !label && h('strong',null,'תזכורת לדיווח בסיום המשחק'),
      label && h('button', { type: 'button', onClick: toggle, disabled: busy, 'data-enabled': state === 'on' },
        h('svg', { width: 19, height: 19, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('path', { d: 'M12 2v2M10 21a2.4 2.4 0 0 0 4 0M18 10a6 6 0 0 0-12 0c0 4-1 5-3 7h18c-2-2-3-3-3-7' })),
        busy ? 'מעדכן…' : label),
      h('p', { role: error || state === 'error' ? 'alert' : 'status' }, error || hint || hints[state]));
  }

  window.LeagueReportReminder = ({ db, phone }) => db && phone && window.LeaguePush?.reportStatus
    ? window.React.createElement(ReminderControl, { key: phone, db, phone }) : null;

  return function LeagueReminder({ db, game, now }) {
    const { createElement: h, useState, useEffect } = window.React;
    const [clock, setClock] = useState(Date.now);
    const opening = Date.parse(game?.opens_at);
    const eligible = game?.id && game.start_time && game.status === 'open' &&
      !game.cancelled && !game.series_paused && opening > (now ?? clock) && opening < window.LeagueTime.starts(game);
    useEffect(() => {
      if (!eligible || now != null) return;
      // Standalone cards may outlive the opening time without a parent clock.
      const tick = () => setClock(Date.now());
      const id = setTimeout(tick, Math.min(2147483647, opening - Date.now()));
      window.addEventListener('focus', tick);
      return () => { clearTimeout(id); window.removeEventListener('focus', tick); };
    }, [eligible, opening, now, clock]);
    return eligible ? h(window.React.Fragment, null,
      db && window.LeaguePush && h(ReminderControl, { key: game.id, db, gameId: game.id }),
      h(CalendarReminder, { game, opening })) : null;
  };
})();

// Use the same width per player as the home roster, without limiting the queue.
window.LeagueBenchMeter = function LeagueBenchMeter({ count, capacity }) {
  const h = window.React.createElement;
  const slots = capacity * Math.max(1, Math.ceil(count / capacity));
  return h('div', { className:'yfl-bench' },
    h('div', { className:'yfl-bench-label' },
      h('svg', { width:19, height:19, viewBox:'0 0 24 24', 'aria-hidden':true, fill:'none',
        stroke:'currentColor', strokeWidth:1.8, strokeLinecap:'round', strokeLinejoin:'round' },
        h('path', { d:'M3 5h18v5H3zM6 10v4m12-4v4M2 14h20v3H2zM5 17v3m14-3v3' })),
      h('strong', null, 'ספסל מחליפים'),
      h('span', { 'aria-live':'polite', 'aria-atomic':true }, count + ' בהמתנה')),
    h('div', { className:'yfl-bench-track', 'aria-hidden':true,
      style:{ gridTemplateColumns:'repeat('+capacity+', minmax(0, 1fr))' } },
      Array.from({length:slots},(_,i)=>h('span',{key:i,className:i<count?'yfl-bench-filled':''}))));
};

window.LeagueMatchUI = function (helpers) {
  'use strict';
  const { formatGameDate, buildTeamsShareText, TeamsView, TEAM_STYLES } = helpers;
  const { createElement: h, useState, useRef, useEffect } = window.React;
  const time = window.LeagueTime;
  const balance = window.LeagueBalance;
  const limit = time.capacity;
  const hours = game => [game.start_time, game.end_time].filter(Boolean).map(t => t.slice(0, 5)).join('–');
  const names = players => players.map(p => p.id).sort().join(',');
  // Swaps leave the roster unchanged. Only persisted team membership matters,
  // not a draft, a new object from a refetch, or the order within each side.
  const lineupVersion = game => JSON.stringify([game.id,limit(game),
    Array.isArray(game.teams) ? game.teams.map(t=>names(t.players || [])) : null]);
  const opening = game => formatGameDate(time.today(Date.parse(game.opens_at))) + ' בשעה ' + time.hm(game.opens_at);
  const action = (label, onClick, disabled, style = '') =>
    h('button', { type: 'button', className: 'yfm-btn ' + style, onClick, disabled }, label);

  // Use the same public fields for new saves, older lineups and WhatsApp.
  function publicTeam(team, i) {
    return {
      name: team.name || TEAM_STYLES[i % TEAM_STYLES.length].name,
      ...(team.opens_match === true ? { opens_match: true } : {}),
      players: (balance.publicOrder?.(team.players || []) || team.players || []).map(({ id, name }) => ({ id, name }))
    };
  }

  // The preview and the published lineup both carry the original draw.
  // Older matches without a saved pair must never get a new one on refresh.
  function openingPair(teams) {
    if (![3, 4].includes(teams.length)) return null;
    const indices = teams.flatMap((team, i) => team.opens_match === true ? [i] : []);
    return indices.length === 2 ? indices : null;
  }

  function OpeningMatch({ teams }) {
    const pair = openingPair(teams);
    if (!pair) return null;
    const side = i => h('strong', { 'data-team': i + 1 }, h('bdi', null, teams[i].name));
    return h('div', { className: 'yfm-opener' },
      h('span', null, '⚽ משחק הפתיחה'),
      h('div', null, side(pair[0]), h('span', null, 'מול'), side(pair[1])));
  }

  function lineupMessage(game, teams, waitlist, averages = null, draft = false, ratingGap = null) {
    const bench = waitlist.length ? '\n\n*ספסל · רשימת המתנה*\n' +
      waitlist.map((p, i) => (i + 1) + '. ' + p.full_name).join('\n') : '';
    return (draft ? '*טיוטה לחלוקה – ההרכב עשוי להשתנות*\n\n' : '') +
      buildTeamsShareText({ ...game, teams }, teams, averages, ratingGap, openingPair(teams)) + bench;
  }

  // Export aggregate labels only. The gap itself could reveal a withheld average.
  function sharedRatings(stats) {
    const scores = stats.results.map(t => t.ratedCount >= 2 ? t.rating.toFixed(2) : null);
    return {
      scores,
      labels:scores.map((score,i) => score ?? (stats.results[i].ratedCount ? 'אין מספיק דירוגים' : 'טרם דורג')),
      ratingGap:scores.every(score => score !== null) && Number.isFinite(stats.ratingGap)
        ? stats.ratingGap.toFixed(2) : null
    };
  }

  // A captain mark belongs to the current club. Only the public band color
  // crosses the share boundary, never the player ID or the lookup itself.
  function lineupPoster(game, teams, waitlist, stats, ratings, draft, captainRole) {
    if (teams.length !== time.teamCount(game) || !teams.every(t => t.players?.length)) return null;
    const shareAges = stats.ages === stats.total && teams.every(t => t.players.length >= 2);
    function kit({id,name}) {
      const role = captainRole?.(id);
      if (role === 'owner') return { name, band:'gold' };
      if (role === 'manager') return { name, band:'white' };
      return { name };
    }
    return {
      draft, date:game.game_date, dateLabel:formatGameDate(game.game_date), time:hours(game),
      field:game.field || '', bench:waitlist.map(p=>p.full_name),
      openingPair:openingPair(teams),
      teams:teams.map((t,i) => ({
        name:t.name, rating:ratings.scores[i], players:t.players.map(kit)
      })),
      ratingGap:ratings.ratingGap,
      ageGap:shareAges && Number.isFinite(stats.ageGap) ? stats.ageGap.toFixed(1) : null
    };
  }

  function ManagerTeamShare({ game, teams, waitlist, stats, draft = false }) {
    const captainRole = window.LeagueCaptain?.useRoleLookup?.();
    const ratings = sharedRatings(stats);
    const averages = ratings.scores.some(Boolean) && ratings.labels;
    const poster = window.LeagueLineupShare && lineupPoster(game, teams, waitlist, stats, ratings, draft, captainRole);
    const note = averages
      ? 'בשיתוף יוצג דירוג משוקלל כמו במסך האיזון, כולל המשקל הכפול לדירוג שלך ובונוס על דיווחים מאושרים. הציונים האישיים נשארים פרטיים.'
      : 'ממוצע יוצג כשיהיו בקבוצה לפחות שני שחקנים מדורגים.';
    return h('div', { className:'yfm-team-share' },
      h('p', { className:'yfm-note' }, note),
      averages && h('div', { className:'yfm-shared-scores', 'aria-live':'polite' },
        teams.map((team,i) => h('div', { key:i },
          h('span', null, team.name), h('strong', null, h('bdi', null, averages[i]))))),
      poster && h(window.LeagueLineupShare, { poster }),
      (draft || averages) && h('div', { className:'yfm-row' },
        draft && h(WhatsAppLink, { label:'שתף טיוטה בוואטסאפ',
          text:lineupMessage(game, teams, waitlist, null, true) }),
        averages && h(WhatsAppLink, {
          label:draft ? 'שתף טיוטה עם ממוצעים בוואטסאפ' : 'שתף קבוצות עם ממוצעים בוואטסאפ',
          text:lineupMessage(game, teams, waitlist, averages, draft, ratings.ratingGap) })));
  }

  function kickoff(start, end) {
    if (!start) return '';
    const [hour, minute] = start.split(':').map(Number);
    // Unicode has clock faces for each hour and half-hour, starting from one.
    const face = minute === 0 || minute === 30
      ? String.fromCodePoint((minute === 30 ? 0x1f55c : 0x1f550) + (hour + 11) % 12)
      : '⏱️';
    // Separate numbers with Hebrew words so chat clients keep the start and end in order.
    return face + ' ' + (end ? 'מ־' + start.slice(0, 5) + ' עד ' + end.slice(0, 5) : 'בשעה ' + start.slice(0, 5));
  }

  function invitation(game, scheduled, full) {
    const field = (game.field || '').trim();
    const title = (game.title || '').replace(/[\r\n*]+/g, ' ').trim() || 'קטרגל בירכא';
    const venue = field && '🏟️ ' + (/^(ה?מגרש)(\s|$)/.test(field) ? field : 'מגרש ' + field);
    const details = ['📅 *' + formatGameDate(game.game_date) + '*',
      kickoff(game.start_time, game.end_time), venue].filter(Boolean).join('\n');
    const status = scheduled ? '⏰ *פתיחת ההרשמה*\n' + opening(game)
      : full ? '⏳ *הסגל מלא, אפשר להצטרף לרשימת ההמתנה*' : '✅ *ההרשמה פתוחה עכשיו!*';
    const places = full ? 'אם יתפנה מקום, הבא בתור ייכנס למשחק.'
      : limit(game) + ' הראשונים משחקים, השאר ברשימת ההמתנה.';
    return [
      '⚽ *' + title + '* 🔥\nירכא ליג · מי עולה איתנו למגרש?',
      details,
      status + '\n' + places,
      '👇 *סמנו אם אתם מגיעים*\n' + window.location.origin + '/?game=' + encodeURIComponent(game.id) + '&invite=1'
    ].join('\n\n');
  }

  function InvitePreview({ text }) {
    const splitAt = text.lastIndexOf('\n');
    const message = text.slice(0, splitAt), url = text.slice(splitAt + 1);
    return h('details', { className: 'yfm-invite' },
      h('summary', null, 'תצוגה מקדימה של ההזמנה'),
      h('img', { src: '/futsal-share.jpg', width: 1200, height: 630, loading: 'lazy', alt: 'כדור קטרגל על המגרש המואר' }),
      h('div', { className: 'yfm-invite-body', dir: 'rtl' },
        message.split(/(\*[^*\n]+\*)/).map((part, i) => i % 2 ? h('strong', { key: i }, part.slice(1, -1)) : part),
        '\n', h('bdi', { dir: 'ltr' }, url)));
  }

  function WhatsAppLink({ text, label }) {
    return h('a', { className:'yfm-btn yfm-whatsapp', 'aria-label':label,
      href:'https://api.whatsapp.com/send/?text=' + encodeURIComponent(text),
      target:'_blank', rel:'noopener noreferrer' },
      h('svg', { width:18, height:18, viewBox:'0 0 24 24', 'aria-hidden':true, stroke:'currentColor',
        strokeWidth:1.7, strokeLinecap:'round', strokeLinejoin:'round', fill:'none' },
        h('path', { d:'M3 21l1.3-4.1A9.6 9.6 0 1 1 8 20.1L3 21Z' }),
        h('path', { d:'M8.2 6.9c-.7.4-1.4 1.4-1.1 2.7.8 3.1 4.3 6.6 7.4 7.3 1.2.2 2.3-.3 2.7-1.2l.4-1.2-3.4-1.7-1 1.3a9.3 9.3 0 0 1-3.3-3.3l1.2-1.1L9.4 6.5Z' })),
      label);
  }

  function Share({ text, label, preview, copyOnly }) {
    const [copied, setCopied] = useState(false);
    const [manual, setManual] = useState(false);
    useEffect(() => {
      if (!copied) return;
      const handle = setTimeout(() => setCopied(false), 2500);
      return () => clearTimeout(handle);
    }, [copied]);
    async function copy() {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
      } catch {
        setManual(true);
      }
    }
    return h('div', { className: 'yfm-share' + (copyOnly && preview ? ' yfm-invite-tools' : '') },
      preview && h(InvitePreview, { text }),
      h('div', { className: 'yfm-row' },
        !copyOnly && h(WhatsAppLink, { text, label }),
        action(copied ? 'הועתק ✓' : copyOnly && !preview ? 'העתקת הקבוצות' : 'העתקה', copy, false, 'yfm-small')),
      manual && h('label', { className: 'yfm-note' }, 'אפשר לסמן ולהעתיק את ההודעה מכאן',
        h('textarea', { readOnly: true, rows: 5, value: text, autoFocus: true,
          onFocus: event => event.target.select(), className: 'yfm-input' })));
  }

  function playerName(player) {
    return h('bdi', null, player.full_name, window.LeagueCaptain?.player?.(player.id));
  }

  function PlayerList({ players, me, waiting }) {
    return h('section', { className: 'yfm-roster' + (waiting ? ' yfm-bench' : '') },
      h('h4', null, waiting ? 'ספסל · רשימת המתנה' : 'נרשמו למשחק', ' (' + players.length + ')'),
      players.length > 0
        ? h('ol', null, players.map((p, i) =>
          h('li', { key: p.id, className: me?.id === p.id ? 'yfm-me' : '' },
            h('span', { className: 'yfm-number' }, i + 1),
            playerName(p))))
        : h('p', { className: 'yfm-note' }, 'עדיין אין נרשמים'));
  }

  // A player's league-wide progress doesn't reset when a new match opens.
  function ManagerRoster({ roster, waitlist, ratingProgress, onProgress, onOpenPlayer, game }) {
    const [filter, setFilter] = window.LeagueResume
      ? window.LeagueResume.useState('roster.' + game.id, 'all') : useState('all');
    const progress = window.React.useMemo(() => {
      if (!Array.isArray(ratingProgress)) return null;
      const ids = new Set(ratingProgress.map(p => p.id));
      const result = new Map();
      for (const { id, rated_ids } of ratingProgress) {
        const given = new Set((rated_ids || []).filter(other => id !== other && ids.has(other)));
        const left = ids.size - 1 - given.size;
        result.set(id, { left, label: !left ? 'הושלם' : !given.size ? 'טרם דירג' :
          left === 1 ? 'נותר 1' : 'נותרו ' + left });
      }
      return result;
    }, [ratingProgress]);
    const participants = [...roster, ...waitlist];
    const completeData = progress && participants.every(p => progress.has(p.id));
    const missing = completeData ? participants.filter(p => progress.get(p.id).left > 0).length : null;
    const shown = filter === 'missing' && missing === null ? 'all' : filter;

    function counter(id, value, label) {
      return h('button', { type: 'button', className: 'yfm-counter', 'aria-pressed': shown === id,
        onClick: () => setFilter(shown === id ? 'all' : id), disabled: value === null },
        h('b', { dir: 'ltr', className: 'font-num' }, value ?? '—'), h('span', null, label));
    }
    function group(players, bench) {
      if (shown === (bench ? 'roster' : 'bench')) return null;
      const rows = players.map((player, index) => ({ player, index, status: progress?.get(player.id) }))
        .filter(({status}) => shown !== 'missing' || status?.left);
      if (shown === 'missing' && !rows.length) return null;
      return h('section', { className: 'yfm-participants' + (bench ? ' yfm-reserves' : '') },
        h('h4', null, bench ? 'ספסל · לפי סדר ההמתנה' : 'נרשמו למשחק'),
        !rows.length ? h('p', { className: 'yfm-note' }, bench ? 'אין ממתינים' : 'עדיין אין נרשמים') :
          h('ol', null, rows.map(({ player, index, status }) =>
            h('li', { key: player.id, value: index + 1 },
              h('span', { className: 'yfm-number', 'aria-hidden': true }, index + 1),
              onOpenPlayer
                ? h('button', { type:'button', onClick: () => onOpenPlayer(player.id) }, playerName(player))
                : playerName(player),
              status && h('span', { className: 'yfm-vote-state', 'data-complete': !status.left }, status.label)))));
    }
    return h('section', { className: 'yfm-overview', 'aria-label': 'נרשמים ודירוגי הליגה' },
      h('div', { className:'yfm-counters', role: 'group', 'aria-label': 'סינון נרשמים' },
        counter('roster', roster.length, 'בסגל'),
        counter('bench', waitlist.length, 'על הספסל'),
        counter('missing', missing, 'טרם השלימו דירוג')),
      h('div', { className:'yfm-progress-head' },
        h('p', { className: 'yfm-note' }, ratingProgress === false ? 'טעינת הדירוגים נכשלה' :
          !progress ? 'טוען נתוני דירוג…' : !completeData ? 'נתוני הדירוג חלקיים' : 'דירוג שחקני הליגה'),
        onProgress && h('button', { type: 'button', onClick: onProgress }, 'מעקב מלא ←')),
      shown === 'missing' && missing === 0 && h('p', { className: 'yfm-note' },
        participants.length ? 'כל הנרשמים השלימו את הדירוג' : 'עדיין אין נרשמים'),
      group(roster, false), (waitlist.length > 0 || shown === 'bench') && group(waitlist, true));
  }

  function Attendance({ gameId, db, onOpenPlayer, focused, onRecorded, remoteRows, refresh }) {
    const [markingAll, setMarkingAll] = useState(false);
    const [bulkError, setBulkError] = useState('');
    const writingAll = useRef(false);
    const [open,setOpen] = window.LeagueResume ? window.LeagueResume.useState('attendance.' + gameId,false) : useState(false);
    const [rows, setRows] = useState(null);
    const [loadError, setLoadError] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
      if (focused) {
        setLoadError(remoteRows===false);
        if (Array.isArray(remoteRows)) setRows(current=>{
          const pending=new Map((current||[]).filter(row=>row.saving || row.retry!==undefined).map(row=>[row.id,row]));
          return remoteRows.map(row=>pending.get(row.id)||row);
        });
        return;
      }
      if (!open) return;
      let current = true;
      async function load() {
        setLoadError(false);
        try {
          const { data, error } = await db.rpc('admin_game_attendance', { p_game: gameId });
          if (error || !Array.isArray(data)) throw error;
          if (current) setRows(data);
        } catch {
          if (current) setLoadError(true);
        }
      }
      load();
      return () => { current = false; };
    }, [open, focused, db, gameId, attempt, remoteRows]);

    async function markAll() {
      if (writingAll.current || !rows || rows.some(p=>p.saving || p.retry!==undefined)) return;
      const expected=rows.filter(p=>!p.bench && !p.attendance).map(p=>p.id);
      if (!expected.length) return;
      writingAll.current=true;
      setMarkingAll(true);
      setBulkError('');
      try {
        const {data,error}=await db.rpc('admin_mark_roster_present',{p_game:gameId,p_expected:expected});
        if (error || data?.marked!==expected.length) throw error;
        setRows(current=>current.map(p=>expected.includes(p.id) && !p.attendance && !p.bench
          ? {...p,attendance:'present',retry:undefined} : p));
        onRecorded?.();
      } catch (e) {
        setBulkError(e?.code==='40001' ? 'הרשימה השתנתה. בדקו את הסימונים ונסו שוב.'
          : 'לא ניתן לוודא שהנוכחות נשמרה. בדקו את הרשימה המעודכנת.');
        if (focused) refresh?.(); else setAttempt(n=>n+1);
      } finally {
        writingAll.current=false;
        setMarkingAll(false);
      }
    }

    async function mark(player, status) {
      if (writingAll.current || player.saving || (player.bench && status === 'absent')) return;
      setBulkError('');
      const update = changes => setRows(list => list.map(p => p.id === player.id ? { ...p, ...changes } : p));
      update({ saving: true, retry: undefined });
      try {
        const { data, error } = await db.rpc('admin_set_attendance', {
          p_game: gameId, p_player: player.id, p_status: status
        });
        if (error || !data?.ok) throw error;
        update({ attendance: status, saving: false });
        onRecorded?.();
      } catch {
        update({ saving: false, retry: status });
      }
    }

    function playerRow(p) {
      function choice(status, label) {
        const selected = p.attendance === status;
        return h('button', {
          type: 'button', className: 'yfm-btn', 'data-mark': status || 'unmarked',
          'aria-pressed': selected, disabled: markingAll || p.saving,
          onClick: () => { if (!selected) mark(p, status); }
        }, selected && h('span', { 'aria-hidden': true }, '✓'), label);
      }
      return h('div', { key: p.id, className: 'yfm-checkin', role: 'group', 'aria-label': p.full_name },
        h('div', { className: 'yfm-checkin-name' },
          onOpenPlayer
            ? h('button', { type: 'button', onClick: () => onOpenPlayer(p.id) }, playerName(p))
            : playerName(p),
          p.saving && h('span', { role: 'status', className: 'yfm-note' }, 'שומר…')),
        h('div', { className: 'yfm-marks' },
          choice('present', 'הגיע'), !p.bench && choice('absent', 'לא הגיע'), choice(null, 'ללא סימון')),
        p.retry !== undefined && h('div', { role: 'alert', className: 'yfm-attendance-error' },
          'הסימון לא נשמר.', action('ניסיון חוזר', () => mark(p, p.retry), false, 'yfm-small')));
    }

    function content() {
      if (loadError) return h('div', { role: 'alert', className: 'yfm-attendance-error' },
        'טעינת הנוכחות נכשלה.', action('ניסיון חוזר', focused ? refresh : () => setAttempt(n => n + 1), false, 'yfm-small'));
      if (!rows) return h('p', { role: 'status', className: 'yfm-note' }, 'טוען נוכחות…');
      if (!rows.length) return h('p', { className: 'yfm-note' }, 'אין נרשמים למשחק הזה.');
      const roster = rows.filter(p => !p.bench);
      const bench = rows.filter(p => p.bench);
      const marked = roster.filter(p => p.attendance).length;
      const arrived = rows.filter(p => p.attendance === 'present').length;
      return h('div', null,
        h('div', { className: 'yfm-attendance-count', role: 'status' },
          h('span', null, 'סומנו ' + marked + ' מתוך ' + roster.length + ' בסגל'),
          h('strong', null, 'הגיעו ' + arrived)),
        marked<roster.length && h('div',{className:'yfm-bulk'},
          action(markingAll?'שומר נוכחות…':'סמן שכולם הגיעו',markAll,
            markingAll || rows.some(p=>p.saving || p.retry!==undefined),'yfm-primary'),
          rows.some(p=>p.retry!==undefined) && h('p',{className:'yfm-note'},'לפני הסימון הקבוצתי יש להשלים את הסימון שלא נשמר.'),
          h('p',{className:'yfm-note'},'יסומנו רק שחקני הסגל שטרם סומנו ('+(roster.length-marked)+'). הספסל והסימונים הקיימים יישארו ללא שינוי.')),
        bulkError && h('p',{role:'alert',className:'yfm-attendance-error'},bulkError),
        h('p', { className: 'yfm-note' }, 'שמירת דיווח מסמנת ״הגיע״ אוטומטית. אפשר לדווח מהפתיחה ועד 24 שעות מסיום המשחק. סימון ״לא הגיע״ חוסם דיווח.'),
        roster.map(playerRow),
        bench.length > 0 && h('div', { className: 'yfm-attendance-bench' },
          h('h4', null, 'רשימת המתנה'),
          h('p', { className: 'yfm-note' }, 'סמנו רק את מי שהגיע מרשימת ההמתנה.'),
          bench.map(playerRow)));
    }

    return h('section', { className: 'yfm-attendance' },
      !focused && h('button', { type: 'button', className: 'yfm-btn yfm-attendance-toggle',
        'aria-expanded': open, disabled: markingAll || rows?.some(p => p.saving),
        onClick: () => { setRows(null); setLoadError(false); setOpen(!open); } },
        h('svg', { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('rect', { x: 8, y: 2, width: 8, height: 5, rx: 2 }),
          h('path', { d: 'M8 4H5a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1h-3M8 14l3 3 5-6' })),
        'סימון נוכחות'),
      (open || focused) && h('div', { className: 'yfm-attendance-body' }, content()));
  }

  function RegistrationTime({ game, onSchedule, busy }) {
    const [hour, setHour] = useState(() => game.opens_at ? time.hm(game.opens_at) : '12:00');
    const scheduled = hour ? time.openingISO(game.game_date, hour) : null;
    return h('div', { className: 'yfm-timing' },
      h('label', null, 'פתיחת הרשמה · ' + formatGameDate(time.add(game.game_date, -1)) + ' (שעון ישראל)',
        h('input', { className: 'yfm-input', type: 'time', dir: 'ltr', value: hour,
          onChange: e => setHour(e.target.value), disabled: busy })),
      h('div', { className: 'yfm-row' },
        action('שמור שעת פתיחה', () => onSchedule(game, { opens_at: scheduled }),
          busy || !scheduled || Date.parse(scheduled) === Date.parse(game.opens_at)),
        game.opens_at && action('הסר תזמון', () => onSchedule(game, { opens_at: null }), busy, 'yfm-small')),
      h('p', { className: 'yfm-note' }, game.status !== 'open'
        ? 'הרישום סגור ידנית. יש לפתוח אותו כדי שהתזמון ייכנס לתוקף.'
        : game.opens_at ? 'מועד הפתיחה שנשמר הוא ' + opening(game) : 'אין מגבלת פתיחה. ההרשמה פתוחה כעת.'));
  }

  // Fetch older draws only while the manager has this game's history open.
  function LineupVersions({ db, game, onSplit, busy }) {
    const [versions,setVersions]=useState(null);
    const [attempt,setAttempt]=useState(0);
    useEffect(()=>{
      let active=true;
      async function load(){
        try {
          const {data,error}=await db.rpc('admin_lineup_versions',{p_game:game.id});
          if (error || !Array.isArray(data)) throw error;
          if (active) setVersions(data);
        } catch {
          if (active) setVersions(false);
        }
      }
      load();
      return ()=>{active=false;};
    },[db,game.id,attempt]);
    if (versions===false) return action('טעינת הגרסאות נכשלה · נסו שוב',()=>{
      setVersions(null);
      setAttempt(n=>n+1);
    },busy);
    if (!versions?.length) return h('p',{className:'yfm-note',role:'status'},
      versions?'אין חלוקות קודמות להצגה.':'טוען גרסאות…');
    return h('div',{className:'yfm-versions'},
      h('p',{className:'yfm-note'},'נשמרות עד 10 גרסאות למשחק. רק אישור השחזור ישנה את החלוקה שפורסמה.'),
      versions.map(({version_id,head_id,saved_at,teams,can_restore})=>{
        const pair=openingPair(teams);
        const date=saved_at && time.today(Date.parse(saved_at)).split('-').reverse().join('/');
        return h('section',{className:'yfm-version',key:version_id,'data-version':version_id},
          h('div',null,h('strong',null,'גרסה ',version_id),
            date && h('time',{dateTime:saved_at,dir:'ltr'},date,' · ',time.hm(saved_at))),
          h('p',{className:'yfm-note'},teams.length,' קבוצות',
            pair && ' · בפתיחה '+pair.map(i=>teams[i].name).join(' מול ')),
          can_restore
            ? action('תצוגה לפני שחזור',()=>onSplit(game,'restore',{version_id,head_id,teams}),busy,'yfm-restore')
            : h(window.React.Fragment,null,
              h('p',{className:'yfm-warning'},'הסגל או מספר הקבוצות השתנו. הגרסה זמינה לצפייה בלבד.'),
              h('details',null,h('summary',null,'הצגת ההרכב השמור'),
                teams.map((side,i)=>h('p',{key:i},h('strong',null,side.name),' · ',
                  side.players.map(p=>p.name).join(' · '))))));
      }));
  }

  // Only an expanded manager panel reads the private backup. Remount when the
  // published teams or the active roster change, so a late response cannot replace it.
  function RestoreLineup({ db, game, onSplit, busy }) {
    const [history, setHistory] = useState(null);
    const [expanded,setExpanded] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
      let active = true;
      async function load() {
        try {
          const { data, error } = await db.rpc('admin_previous_lineup', { p_game:game.id });
          if (error) throw error;
          if (active) setHistory(data);
        } catch {
          if (active) setHistory({ failed:true });
        }
      }
      load();
      return () => { active = false; };
    }, [db, game.id, attempt]);
    const latest = history?.failed ? action('בדיקת השחזור נכשלה · נסו שוב', () => {
      setHistory(null);
      setAttempt(n => n + 1);
    }, busy)
      : !history?.teams?.length ? null
      : !history.can_restore ? h('p', { className:'yfm-note' },
          'החלוקה האחרונה שמורה, אך הסגל או מספר הקבוצות השתנו. אפשר לשחזר רק כשהם תואמים.')
      : action('שחזור החלוקה האחרונה', () => onSplit(game, 'restore', history.teams), busy, 'yfm-restore');
    if (!game.teams?.length && !latest) return null;
    return h(window.React.Fragment,null,latest,
      h('details',{className:'yfm-history',onToggle:e=>setExpanded(e.currentTarget.open)},
        h('summary',null,'היסטוריית חלוקות'),
        expanded && h(LineupVersions,{db,game,onSplit,busy})));
  }

  function AdminPanel({ game, roster, waitlist, freePlayers = [], busy, started, locked, scheduled, declinedCount,
    teamText, suppressPoll, onTeamCount, isPast, pane,
    lineupDb, onSplit, onClearTeams, onSchedule, onToggleStatus, onEdit, onDelete, onAdminAdd, onAdminRemove }) {
    const [addId, setAddId] = useState('');
    const [removeId, setRemoveId] = useState('');
    const all = [...roster, ...waitlist];
    const toRemove = all.find(p => String(p.id) === removeId);
    const toAdd = freePlayers.find(p => String(p.id) === addId);
    const open = game.status === 'open';
    const count = time.teamCount(game);
    const poll = !suppressPoll && !started && open && invitation(game, scheduled, roster.length >= limit(game));

    function playerPicker(players, value, setValue, selected, label, button, callback) {
      return players.length > 0 && h('div', { className: 'yfm-row' },
        h('select', { value: selected ? value : '', className: 'yfm-input', 'aria-label': label,
          disabled: busy, onChange: e => setValue(e.target.value) },
          h('option', { value: '' }, label),
          players.map(p => h('option', { key: p.id, value: p.id }, p.full_name))),
        action(button, () => { callback(selected); setValue(''); }, busy || !selected, 'yfm-small'));
    }

    const [expanded, setExpanded] = window.LeagueResume
      ? window.LeagueResume.useState('admin.game.' + game.id, false) : useState(false);
    const controls = window.React.useId();
    const signup = !pane || pane === 'signup';
    const lineup = !pane || pane === 'lineup';
    const people = !pane || pane === 'roster';
    if (pane && !signup && !lineup && !people) return null;
    // Keep the toolbar pinned within this article, independently of the long editing panel.
    return h(window.React.Fragment, null,
      !pane && h('div', { className:'yfm-toolbar yfm-admin' },
        h('details', { className:'yfm-admin', open: expanded, onToggle:e=>setExpanded(e.currentTarget.open) },
          h('summary', { 'aria-controls':controls, onClick: event => {
            // User-initiated openings of the pinned bar should reveal the panel.
            // Automatic restores keep the saved scroll position.
            const article = event.currentTarget.closest('article');
            if (!expanded && article.getBoundingClientRect().top < 0) article.scrollIntoView({ block:'start' });
          } }, 'ניהול המשחק')),
        (teamText || poll) && h(WhatsAppLink, { text:teamText || poll,
          label:teamText ? 'שתף קבוצות בוואטסאפ' : 'שלח סקר בוואטסאפ' })),
      h('div', { id:controls, className: 'yfm-admin-content', hidden:!pane && !expanded },
        signup && poll && h(Share, { key:poll, label:'שלח סקר בוואטסאפ', text:poll, preview:true, copyOnly:!pane && !teamText }),
        signup && declinedCount != null && h('p', { className: 'yfm-note' }, 'סימנו שלא מגיעים · ' + declinedCount),
        pane && signup && started && h('p', { className:'yfm-note' }, 'ההרשמה הסתיימה עם תחילת המשחק.'),
        lineup && !isPast && onTeamCount && h('label', { className:'yfm-team-count' },
          h('input',{type:'checkbox', checked:count===4, disabled:busy||locked,
            'aria-label':'חלוקה ל־4 קבוצות', onChange:e=>onTeamCount(game,e.target.checked?4:3)}),
          h('span',null,h('strong',null,'קבוצה רביעית'),
            h('small',null,locked?'כדי לשנות את מספר הקבוצות יש לבטל את החלוקה.':
              count+' קבוצות · עד '+limit(game)+' שחקנים במשחק הזה'))),
        teamText && (lineup && !started || people && toAdd) && h('p', { className:'yfm-note' },
          roster.length < limit(game)
            ? 'שחקן נוסף ישובץ אוטומטית לקבוצה עם הכי מעט שחקנים. שאר השיבוצים יישמרו.'
            : 'הסגל מלא. שחקן נוסף ייכנס לספסל והחלוקה תישמר.'),
        lineup && locked && teamText && onSplit && action('עריכת חלוקה', () => onSplit(game, 'edit'), busy, 'yfm-primary'),
        lineup && (expanded || pane) && lineupDb && h(RestoreLineup, {
          key:JSON.stringify([game.id, count, names(roster), game.teams]), db:lineupDb, game, onSplit, busy
        }),
        lineup && (locked
          ? action('בטל חלוקה והסר נעילה', () => onClearTeams(game), busy, 'yfm-danger')
          : action('חלוקה ל־'+count+' קבוצות', () => onSplit(game), busy || roster.length < count, 'yfm-primary')),
        lineup && !locked && roster.length < count && h('p', { className: 'yfm-note' }, 'אפשר לחלק לקבוצות החל מ־'+count+' שחקנים.'),
        signup && !started && h('div', { className: 'yfm-row' },
          action(open ? 'סגור רישום' : 'פתח רישום', () => onToggleStatus(game), busy),
          onEdit && action(window.LeagueClub?.current().owner===false?'עריכת פרטי המשחק':'עריכת מועד המשחק', () => onEdit(game), busy)),
        signup && !started && onSchedule && h(RegistrationTime, {
          key: game.game_date + game.opens_at, game, onSchedule, busy
        }),
        people && playerPicker(freePlayers, addId, setAddId, toAdd, 'בחירת שחקן להוספה', 'הוסף',
          p => onAdminAdd(game, p.id)),
        people && playerPicker(all, removeId, setRemoveId, toRemove, 'בחירת שחקן להסרה', 'הסר',
          p => onAdminRemove(game, p)),
        signup && !started && onDelete && action(game.series_id ? 'ביטול המשחק בתאריך זה' : 'ביטול המשחק',
          () => onDelete(game), busy, 'yfm-danger')));
  }

  // Keep the list chronological, independently of which game needs attention.
  function ManagedGamePicker({ db, onChoose, onAllGames, revision, now }) {
    const [items,setItems] = useState(null);
    const [selection,setSelection] = window.LeagueResume.useState('admin.fixture',null);
    const [expanded,setExpanded] = useState(false);
    const [attempt,setAttempt] = useState(0);
    const trigger = useRef(null);
    const list = useRef(null);
    useEffect(() => {
      let current = true;
      async function load() {
        try {
          const {data,error} = await db.from('games')
            .select('id,game_date,start_time,end_time,field,title,cancelled,series_paused')
            .gte('game_date', time.add(time.today(),-30))
            .order('game_date',{ascending:false}).order('start_time',{ascending:false});
          if (error || !Array.isArray(data)) throw error;
          const available = data.filter(g => !g.cancelled && !g.series_paused)
            .sort(time.latestFirst)
            .map(g=>({...g,start:time.starts(g),end:time.ends(g)}));
          if (current) setItems(available);
        } catch { if(current)setItems(false); }
      }
      setExpanded(false);
      setItems(null);
      load();
      return () => { current=false; };
    }, [db,attempt,revision]);
    useEffect(()=>{
      if (!expanded || !list.current) return;
      const row=list.current.querySelector('[aria-pressed=true]');
      if (row && row.offsetTop+row.offsetHeight>list.current.clientHeight)
        list.current.scrollTop=row.offsetTop-(list.current.clientHeight-row.offsetHeight)/2;
      const field=list.current.closest('.yfm-picker');
      const dismiss=e=>{if(!field.contains(e.target))setExpanded(false);};
      document.addEventListener('click',dismiss);
      document.addEventListener('focusin',dismiss);
      return ()=>{
        document.removeEventListener('click',dismiss);
        document.removeEventListener('focusin',dismiss);
      };
    },[expanded]);
    const games=items || [];
    const selected=games.find(g=>g.id===selection)
      || games.find(g=>g.start<=now && now<g.end)
      || games.find(g=>g.end<=now && now<g.end+86400000)
      || games.filter(g=>g.start>now).pop() || games[0];
    const close=()=>{setExpanded(false);trigger.current?.focus({preventScroll:true});};
    const row=(g,current=false)=>{
      const done=now>=g.end, live=!done && now>=g.start;
      const state=done?'✓ הסתיים':live?'מתנהל עכשיו':'עתידי';
      return h('button',{type:'button',key:current?'current':g.id,
        className:'yfm-fixture'+(current?' yfm-picker-current':'')+(done?' yfm-finished':live?' yfm-live':''),
        ...(current ? {ref:trigger,'aria-expanded':expanded,'aria-controls':expanded?'yfm-dates':undefined,
          'aria-label':['בחירת משחק',formatGameDate(g.game_date),hours(g),g.field,g.title,state].filter(Boolean).join(' · '),
          onClick:()=>setExpanded(!expanded)}
        : {'data-fixture':g.id,'aria-pressed':g.id===selected.id,onClick:()=>{setSelection(g.id);close();}})},
        h('span',null,h('strong',null,formatGameDate(g.game_date)),' ',h('bdi',{dir:'ltr'},hours(g)),
          h('small',null,[g.field,g.title].filter(Boolean).join(' · '))),
        h('span',{className:'yfm-fixture-state'},state),
        current && h('span',{'aria-hidden':true},expanded?'⌃':'⌄'));
    };
    return h('section',{className:'yfm-picker','aria-label':'ניהול לפי משחק'},
      items===null ? h('p',{role:'status'},'טוען משחקים…')
      : items===false ? action('טעינת המשחקים נכשלה · ניסיון חוזר',()=>setAttempt(n=>n+1),false)
      : !selected ? h('p',null,'אין משחקים לבחירה')
      : h(window.React.Fragment,null,
        h('div',{className:'yfm-picker-field',
          onKeyDown:e=>{if(expanded && e.key==='Escape'){e.preventDefault();close();}}},
          h('span',null,'בחירת משחק'),row(selected,true),
          expanded && h('div',{id:'yfm-dates',ref:list,className:'yfm-picker-options',role:'group',
            'aria-label':'משחקים לפי תאריך, מהחדש לישן'},games.map(g=>row(g)))),
        action('ניהול משחק',()=>onChoose(selected.id),false,'yfm-manage-link')),
      onAllGames && h('button',{type:'button',className:'yfm-all-games',onClick:onAllGames},'כל המשחקים והוספת משחק ←'));
  }

  function RegistrationProgress({game,now}) {
    const kickoff=time.starts(game);
    const opens=Date.parse(game.opens_at);
    const closed=game.status!=='open' || now>=kickoff;
    const percent=closed ? 100 : !Number.isFinite(opens) || kickoff<=opens ? null
      : Math.max(0, Math.min(99,Math.floor(100*(now-opens)/(kickoff-opens))));
    if (percent===null) return h('p',{className:'yfm-note'},'אין שעת פתיחה מתוזמנת');
    return h('div',{className:'yfm-metric'},
      h('span',null,closed?'ההרשמה הסתיימה':'זמן ההרשמה שחלף'),
      h('b',{dir:'ltr'},percent+'%'),
      h('progress',{value:percent,max:100,'aria-label':'התקדמות ההרשמה'}));
  }

  function MatchManager(props) {
    const {game,roster,waitlist,now,alertKind,attendanceDb:db}=props;
    const started=now>=time.starts(game);
    const [pane,setPane]=window.LeagueResume.useState('manage-pane.'+game.id, props.initialPane || (
      props.promotionAlert || ['signup','bench_signup','withdrawal','bench_withdrawal'].includes(alertKind) ? 'roster'
      : started ? 'attendance' : game.teams?.length && !alertKind ? 'lineup' : 'signup'));
    const [check,setCheck]=useState(null);
    const [attempt,setAttempt]=useState(0);
    const [reviews,setReviews]=useState(null);
    const [revision,setRevision]=useState(0);
    const [board,setBoard]=useState(false);
    const published=lineupVersion(game);
    const key=JSON.stringify([game.id,started,names(roster),names(waitlist)]);
    const state=check?.key===key ? check.rows : null;
    const refresh=()=>setAttempt(v=>v+1);
    useEffect(()=>{
      let live=true, seq=0;
      async function load(){
        if(document.hidden)return;
        const request=++seq;
        let timer;
        try{
          const {data,error}=await Promise.race([
            db.rpc(started?'admin_game_attendance':'admin_game_promotions',{p_game:game.id}),
            new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error()),12000);})
          ]);
          if(error||!Array.isArray(data))throw error;
          if(live && request===seq)setCheck({key,rows:data});
        }catch{
          if(live && request===seq)setCheck({key,rows:false});
        }finally{clearTimeout(timer);}
      }
      load();
      const interval=setInterval(load,30000);
      document.addEventListener('visibilitychange',load);
      window.addEventListener('online',load);
      window.addEventListener('focus',load);
      return ()=>{live=false;clearInterval(interval);document.removeEventListener('visibilitychange',load);
        window.removeEventListener('online',load);window.removeEventListener('focus',load);};
    },[key,game.id,db,started,attempt]);
    const known=Array.isArray(state);
    const marks=new Map((state||[]).map(r=>[started?r.id:r.player_id,r]));
    const missing=roster.filter(p=>started ? !marks.get(p.id)?.attendance : marks.get(p.id)?.confirmed===false);
    const total=roster.length;
    const done=total-missing.length;
    const percent=total ? Math.round(100*done/total) : 0;
    const destination=started?'attendance':'roster';
    const sections=[['signup','הרשמה'],['roster','סגל'],['lineup','קבוצות'],['attendance','נוכחות'],['reports','דיווחים']];
    const active=sections.some(([id])=>id===pane) ? pane : 'signup';
    const dashboard=h(window.React.Fragment,null,
      window.LeagueGameProgress && h(window.LeagueGameProgress,{gameId:game.id,db,revision:revision+':'+published,reviews,game,onPane:setPane}),
      h('div',{className:'yfm-metrics'},
        h(RegistrationProgress,{game,now}),
        state===false ? action('בדיקת האישורים נכשלה · ניסיון חוזר',refresh,false,'yfm-small')
          : h('div',{className:'yfm-metric'},
            h('span',null,started?'נוכחות שסומנה בסגל':'אישורי הגעה בסגל'),
            h('b',{dir:'ltr'},known && total ? percent+'%' : '—'),
            h('progress',{value:known?percent:0,max:100,'aria-label':started?'נוכחות שסומנה':'אישורי הגעה'}))),
      known && total>0 && h('div',{className:'yfm-check-summary'},
        h('span',null,started ? 'סומנו ' : 'אישרו ',done,' מתוך ',total),
        started && h('span',null,'הגיעו כולל מחליפים · ',state.filter(p=>p.attendance==='present').length)),
      known && !started && total>0 && h('p',{className:'yfm-note'},'הרשמה ישירה מאשרת הגעה. מי שעלה מהספסל מאשר שוב.'),
      known && !!missing.length && h('button',{type:'button',className:'yfm-missing',onClick:()=>setPane(destination)},
        h('strong',null,started?'טרם סומנה נוכחות':'טרם אישרו הגעה',' · ',missing.length),
        h('span',null,missing.map(p=>p.full_name).join(' · '))),
      started && reviews && h('button',{type:'button',className:'yfm-report-count',onClick:()=>setPane('reports')},
        'דיווחו ',reviews.reported,' מתוך ',reviews.present,' · ממתינים לאישור ',reviews.pending,
        reviews.unassigned>0?' · ללא קבוצה '+reviews.unassigned:''),
      h('nav',{className:'yfm-panes','aria-label':'פעולות במשחק'},
        sections.map(([id,label])=>h('button',{type:'button',key:id,'aria-pressed':id===active,onClick:()=>setPane(id)},label))));
    return h('div',{className:'yfm-focus'},
      h(GameCard,{...props,pane:active,dashboard,onRecorded:()=>{refresh();setRevision(n=>n+1);},
        attendanceRows:started ? state : null,refresh}),
      !started && active==='reports' && h('p',{className:'league-offer'},'דיווחי השחקנים ייפתחו בשריקת הפתיחה.'),
      started && h('div',{hidden:active!=='reports'},h(window.LeagueMatchReviews,{
        key:game.id+':'+revision,gameId:game.id,db,lineupVersion:published,onApprove:props.onApprove,onPlayer:props.onOpenPlayer,
        showToast:props.showToast,openByDefault:true,onSummary:setReviews
      }),window.LeagueRoundBoard && h('details',{className:'yrb-optional',onToggle:e=>setBoard(e.currentTarget.open)},
        h('summary',null,'תיעוד משחקונים ידני (רשות)'),
        h('p',{className:'yfm-note'},'הבדיקה האוטומטית פועלת לפי דיווחי השחקנים. אפשר לדלג על הלוח הזה.'),
        board && active==='reports' && h(window.LeagueRoundBoard,{game,db,now,
          onChanged:()=>{setRevision(n=>n+1);props.onApprove?.();}}))));
  }

  function GameCard(props) {
    const {pane}=props;
    const { game, me, isAdmin, isPast, busy, meDeclined, now = Date.now(), onJoin, onLeave, onDecline, onRate } = props;
    const capacity = limit(game);
    const roster = props.roster.slice(0, capacity);
    const waitlist = props.roster.slice(capacity).concat(props.waitlist || []);
    const kickoffReached = now >= time.starts(game);
    const started = isPast || kickoffReached;
    const scheduled = game.opens_at && now < Date.parse(game.opens_at);
    const open = !started && game.status === 'open' && !scheduled;
    const full = roster.length === capacity;
    const place = waitlist.findIndex(p => p.id === me?.id) + 1;
    const joined = !isAdmin && (!!place || roster.some(p => p.id === me?.id));
    const teams = Array.isArray(game.teams) && game.teams.length ? game.teams.map(publicTeam) : null;
    const stale = teams && names(teams.flatMap(team => team.players || [])) !== names(roster);
    // The two reads can straddle a signup. Recheck once per mismatch, and
    // show the player's assignment only when both records agree.
    useEffect(() => {
      if (stale) props.onRefreshGame?.();
    }, [game.id, stale]);
    const myTeam = joined && !place && !stale && teams?.find(t => t.players.some(p => p.id === me.id));
    const teamText = teams && !stale && lineupMessage(game, teams, waitlist);
    const stats = isAdmin && teams && !stale && balance.teamStats(teams, roster);
    const status = started ? (isPast ? 'המשחק הסתיים' : 'המשחק התחיל')
      : game.status !== 'open' ? 'הרישום סגור'
      : scheduled ? 'ההרשמה תיפתח ב' + opening(game)
      : full ? 'הסגל מלא · ההרשמה להמתנה פתוחה' : 'ההרשמה פתוחה';

    const answer = joined && h('div', { className: 'yfm-answer' },
      h('strong', null, place ? 'מקום ' + place + ' ברשימת ההמתנה' : '✓ נרשמת למשחק',
        myTeam && h('bdi', null, ' · ' + myTeam.name)),
      open && action(place ? 'ביטול המתנה' : 'ביטול הגעה', () => onLeave(game), busy, 'yfm-small'));
    return h('article', { className: 'yfm-card' + (joined ? ' yfm-joined' : '') + (isAdmin && isPast ? ' yfm-finished' : ''), dir: 'rtl',
      id: 'game-' + game.id, 'data-game-id': game.id, 'aria-labelledby': 'yfm-date-' + game.id },
      h('header', { className: 'yfm-header' },
        h('div', null,
          h('h3', { id: 'yfm-date-' + game.id, className: 'font-display' }, formatGameDate(game.game_date)),
          h('p', { className: 'yfm-hours' }, h('bdi', { dir: 'ltr' }, hours(game)), ' ', h('span', null, 'שעון ישראל')),
          (game.field || game.title) && h('p', { className: 'yfm-place' }, [game.field, game.title].filter(Boolean).join(' · '))),
        h('div', { className: 'yfm-count' },
          h('bdi', { dir: 'ltr', className: 'font-num' }, roster.length + '/' + capacity),
          h('span', null, 'שחקנים'))),
      h('div', { className: 'yfm-meter', 'aria-hidden': true },
        h('span', { style: { width: (100 * roster.length / capacity) + '%' } })),
      h(window.LeagueBenchMeter, { count:waitlist.length, capacity }),
      h('div', { role: 'status', className: 'yfm-status' + (open ? ' yfm-open' : '') }, status),
      isAdmin && props.onManage && action('ניהול משחק', () => props.onManage(game.id), busy, 'yfm-manage-link'),
      isAdmin && props.dashboard,
      !isAdmin && !started && scheduled &&
        h(window.LeagueReminder, { db: props.reminderDb, game, now }),
      isAdmin && h(AdminPanel, { ...props, roster, waitlist, started, locked:!!teams, scheduled, teamText }),
      isAdmin && (!pane || pane==='roster') && props.attendanceDb && window.LeagueBenchManager && !isPast &&
        (roster.length > 0 || props.promotionAlert) && h(window.LeagueBenchManager, {
          game, db:props.attendanceDb, roster, started, fromAlert:props.promotionAlert
        }),
      isAdmin && props.promotionAlert && isPast && h('p',{className:'yfm-note'},'המשחק הסתיים. אין צורך באישור הגעה.'),
      isAdmin && (!pane || pane==='attendance') && props.attendanceDb && (kickoffReached
        ? h(Attendance, { key: game.id + ':' + names(roster) + ':' + names(waitlist),
          gameId: game.id, db: props.attendanceDb, onOpenPlayer: props.onOpenPlayer,
          focused:!!pane, onRecorded:props.onRecorded, remoteRows:props.attendanceRows, refresh:props.refresh })
        : h('p', { className: 'yfm-note' }, 'אפשר לסמן נוכחות מתחילת המשחק.')),
      joined
        ? !isPast && props.reminderDb && props.playerPhone && window.LeagueBenchPlayer
          ? h(window.LeagueBenchPlayer, { key:game.id+':'+me.id, game, db:props.reminderDb,
              phone:props.playerPhone, place, started, onRefresh:props.onPromotionAnswer }, answer)
          : answer
        : !isAdmin && open && h('div', { className: 'yfm-row yfm-rsvp' },
          action(full ? 'הצטרף לרשימת ההמתנה' : 'אני מגיע', () => onJoin(game), busy, 'yfm-primary'),
          action(meDeclined ? '✓ לא מגיע' : 'לא מגיע', () => onDecline(game), busy || meDeclined, meDeclined ? 'yfm-declined' : '')),
      joined && !isPast && props.playerPhone && props.reminderDb &&
        h(window.LeagueReportReminder, { db:props.reminderDb, phone:props.playerPhone }),
      !isAdmin && !joined && !open && meDeclined && h('p', { className: 'yfm-note' }, 'סימנת שלא תגיע'),
      joined && !place && onRate && h('button', { type: 'button', className: 'yfm-rate', onClick: () => onRate() },
        '★ דירוג שחקנים'),
      (!pane || pane==='lineup') && teams && (stale
        ? h('div', { className: 'yfm-warning' }, 'הסגל והחלוקה עדיין לא תואמים. ',
            props.onRefreshGame && action('רענון הסגל והחלוקה', () => props.onRefreshGame(), busy, 'yfm-small'))
        : h('section', { className: 'yfm-published' },
          h('h4', null, 'הקבוצות למשחק'),
          h(OpeningMatch, { teams }),
          stats && h(ManagerTeamShare, { game, teams, waitlist, stats }),
          window.LeagueTeamPitch
            ? h(window.LeagueTeamPitch, { teams, teamStats:stats, isAdmin:!!isAdmin })
            : h(TeamsView, { teams, showRatings: false }),
          h(Share, { key: teamText, text: teamText, label: 'שתף קבוצות בוואטסאפ', copyOnly:isAdmin && !pane }))),
      isAdmin ? (!pane || pane==='roster') && h(ManagerRoster, { game, roster, waitlist, ratingProgress:props.ratingProgress,
        onProgress:props.onProgress, onOpenPlayer:props.onOpenPlayer }) :
        h(window.React.Fragment, null, h(PlayerList, { players: roster, me }),
          waitlist.length > 0 && h(PlayerList, { players: waitlist, me, waiting: true })));
  }

  function TeamSplitDialog({ game, roster, waitlist = [], preferenceDb, mode = 'draw', expected = null,
    previous = null, onClose, onSave }) {
    const active = roster.slice(0, limit(game));
    const count = time.teamCount(game);
    const editing = mode === 'edit';
    const restoring = mode === 'restore';
    const saved = editing || restoring;
    const version = JSON.stringify([game.id,count, active.map(p => [p.id, p.full_name, p.rating, p.ratings_count, p.age])]);
    const createPreview = () => {
      if (saved) return { version, teams:balance.previewLineup(restoring ? previous?.teams ?? previous : expected, active, count) };
      const choices = balance.drawOptions(active, count, !!preferenceDb);
      return { version, teams: choices[0] || [], choices: choices.length > 1 ? choices : null };
    };
    const [preview, setPreview] = useState(createPreview);
    const [undo, setUndo] = useState([]);
    const [selected, setSelected] = useState(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(false);
    const ref = useRef(null);
    useEffect(() => {
      const dialog = ref.current;
      dialog.showModal();
      return () => dialog.close();
    }, []);

    const { teams } = preview;
    const publicTeams = teams.map(publicTeam);
    const stats = balance.teamStats(teams, active, true);
    const locked = !saved && Array.isArray(game.teams) && game.teams.length > 0;
    const stale = preview.version !== version || (saved && (teams.length !== count ||
      JSON.stringify(game.teams ?? null) !== JSON.stringify(expected)));
    const changed = editing && teams.some((team, i) => names(team.players) !== names(expected[i].players));
    const checking = !!preview.choices && !locked && !stale;
    const disabled = locked || saving || checking || stale || teams.length !== count;
    const cannotSave = disabled || (editing && !changed);
    const unrated = stats.total - stats.ratings;

    // Do not expose a shareable preview until the tiebreaker settles. An
    // interrupted lookup must never overwrite a swap or a more recent draw.
    useEffect(() => {
      if (!checking) return;
      let active = true;
      const finish = index => {
        if (!active) return;
        active = false;
        clearTimeout(timer);
        const chosen = Number.isInteger(index) && preview.choices[index];
        setPreview(current => current !== preview ? current : {
          version:preview.version, teams:chosen || preview.teams, fallback:!chosen
        });
      };
      const timer = setTimeout(() => finish(null), 4000);
      const p_lineups = preview.choices.map(groups => groups.map(team => team.players.map(p => p.id)));
      Promise.resolve().then(() => preferenceDb.rpc('admin_select_balanced_lineup', {
        p_game:game.id, p_lineups
      })).then(({ data, error }) => finish(error ? null : data)).catch(() => finish(null));
      return () => { active = false; clearTimeout(timer); };
    }, [checking, preview, preferenceDb, game.id]);

    function select(player, team) {
      if (disabled || restoring) return;
      if (!selected || selected.team === team) {
        setSelected(selected?.player.id === player.id ? null : { player, team });
      } else {
        if (editing) setUndo(history => [...history, teams]);
        setPreview({ version, teams: balance.swap(teams, selected.player.id, player.id) });
        setError(false);
        setSelected(null);
      }
    }

    function undoSwap() {
      if (!undo.length || disabled) return;
      setPreview({ version, teams:undo[undo.length - 1] });
      setUndo(history => history.slice(0, -1));
      setSelected(null);
      setError(false);
    }

    function shuffle() {
      setSelected(null);
      setError(false);
      setPreview(createPreview());
    }

    async function save() {
      if (cannotSave) return;
      setSaving(true);
      setError(false);
      try {
        const ok = await onSave(game, publicTeams);
        if (!ok) setError(true);
      } catch {
        setError(true);
      } finally {
        setSaving(false);
      }
    }

    return h('dialog', { ref, className: 'yfm-dialog', dir: 'rtl', 'aria-labelledby': 'yfm-split-title',
      onCancel: e => { e.preventDefault(); if (!saving) onClose(); } },
      h('header', { className: 'yfm-header' },
        h('div', null,
          h('h3', { id: 'yfm-split-title', className: 'font-display' },
            editing ? 'עריכת חלוקה' : restoring && previous?.version_id ? 'שחזור גרסה '+previous.version_id
              : restoring ? 'שחזור החלוקה האחרונה' : 'חלוקה ל־'+count+' קבוצות'),
          h('p', { className: 'yfm-note' }, formatGameDate(game.game_date), ' · ', active.length, ' שחקנים')),
        h('button', { className: 'yfm-close', type: 'button', 'aria-label': 'סגירה', onClick: onClose, disabled: saving }, '×')),
      h('div', { className: 'yfm-preview' },
        checking && h('p', { role:'status', className:'yfm-note' }, 'בוחרים בין חלוקות מאוזנות…'),
        preview.fallback && h('p', { role:'status', className:'yfm-note' }, 'בדיקת ההעדפות לא הייתה זמינה. החלוקה חושבה לפי כללי האיזון הרגילים.'),
        !locked && !stale && !checking && h(OpeningMatch, { teams:publicTeams }),
        !saved && !disabled && h(ManagerTeamShare, { game, teams:publicTeams, stats, draft:true,
          waitlist:roster.slice(active.length).concat(waitlist) }),
        saved && !stale && h('p', { className:'yfm-draft-note' }, editing
          ? 'החלוקה שפורסמה תישאר באתר עד לשמירת השינויים.'
          : expected ? 'באישור השחזור החלוקה הזו תחליף את החלוקה הנוכחית. החלוקה הנוכחית תישמר לשחזור.'
          : 'באישור השחזור החלוקה הזו תפורסם שוב. סדר ההרשמה והספסל יישמרו.'),
        !stale && Date.now()>=time.starts(game) && h('p',{className:'yfm-draft-note'},
          'השמירה תעדכן את הקבוצות בדיווחים ותשמור על שיוכים ידניים. דיווחים מאושרים של שחקנים שיעברו קבוצה ימתינו לאישור מחדש.'),
        !restoring && !checking && !stale && h('p', { role: 'status', className: 'yfm-help' },
          selected ? 'בחרו שחקן מקבוצה אחרת להחלפה עם ' + selected.player.name : 'להחלפה ידנית בחרו שני שחקנים מקבוצות שונות.'),
        checking || (saved && stale) ? null : window.LeagueTeamPitch ? h(window.LeagueTeamPitch, { teams, teamStats:stats, isAdmin:true,
          selectedId:selected?.player.id, onSelect:restoring ? null : select, disabled }) :
        h('div', { className: 'yfm-teams' }, teams.map((t, i) =>
          h('section', { className: 'yfm-team', key: i, role: 'group', 'aria-label': TEAM_STYLES[i].name },
            h('h4', null, TEAM_STYLES[i].name, ' (' + t.players.length + ')',
              h('span', { className: 'yfm-averages' },
                h('span', null, 'דירוג ממוצע ', h('bdi', { dir: 'ltr' }, stats.results[i].rating?.toFixed(2) ?? '—'), ' ★'),
                h('span', null, 'גיל ממוצע ', h('bdi', { dir: 'ltr' }, Number.isFinite(t.avgAge) ? t.avgAge.toFixed(1) : '—')))),
            t.players.map(p => h('button', {
              type: 'button', key: p.id, className: 'yfm-player', disabled:disabled || restoring,
              onClick: () => select(p, i), 'aria-pressed': p.id === selected?.player.id
            },
            h('bdi', null, p.name, window.LeagueCaptain?.player?.(p.id)),
            h('span', { className: p.rated ? 'yfm-rating' : 'yfm-note', dir: 'ltr' }, balance.formatRating(p.r) + (p.rated ? '' : '*'))))))),
        !window.LeagueTeamPitch && stats.ratingGap !== null && h('p', { className: 'yfm-note' }, 'הפרש בין ממוצעי הקבוצות · ' + stats.ratingGap.toFixed(2) + ' ★'),
        !window.LeagueTeamPitch && unrated > 0 && h('p', { className: 'yfm-note' }, '* לשחקנים ללא דירוג ניתן ממוצע המדורגים, או 3 אם אין דירוגים.')),
      h('footer', null,
        (locked || stale || active.length < count || error) && h('p', { role: 'alert', className: 'yfm-warning' },
          locked ? 'הקבוצות כבר פורסמו. אפשר לפתוח את החלוקה לעריכה דרך ניהול המשחק.'
            : saved && stale ? 'החלוקה או פרטי הסגל השתנו. סגרו את החלון ופתחו אותו שוב.'
            : active.length < count ? 'צריך לפחות '+count+' שחקנים.'
            : stale ? 'הרשמה או פרטי שחקנים השתנו. ערבבו מחדש לפני השמירה.'
            : saved ? 'לא ניתן לאמת את השמירה. רעננו את המשחק ובדקו את החלוקה לפני ניסיון נוסף.'
            : 'לא הצלחנו לשמור את החלוקה. נסו שוב.'),
        h('div', { className: 'yfm-row' },
          editing ? action('ביטול החלפה', undoSwap, disabled || !undo.length)
            : restoring ? action('חזרה', onClose, saving)
            : action('ערבב מחדש', shuffle, locked || saving || checking || active.length < count),
          action(saving ? 'שומר…' : editing ? 'שמירת השינויים' : restoring ? 'אישור השחזור' : 'שמור ונעל קבוצות',
            save, cannotSave, 'yfm-primary'))));
  }

  return { GameCard, ManagedGamePicker, MatchManager, TeamSplitDialog, invitation, Share, lineupVersion };
};
