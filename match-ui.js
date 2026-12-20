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

  function ReminderControl({ db, gameId }) {
    const { createElement: h, useState, useRef, useEffect } = window.React;
    const [state, setState] = useState('checking');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const revision = useRef(0);
    const saving = useRef(false);

    async function refresh() {
      if (saving.current || document.hidden) return;
      const version = ++revision.current;
      const result = await window.LeaguePush.status(db, gameId);
      if (version === revision.current) {
        setState(result);
        setError('');
      }
    }

    useEffect(() => {
      refresh();
      window.addEventListener('focus', refresh);
      document.addEventListener('visibilitychange', refresh);
      return () => {
        revision.current++;
        window.removeEventListener('focus', refresh);
        document.removeEventListener('visibilitychange', refresh);
      };
    }, [db, gameId]);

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
      const result = await window.LeaguePush.toggleReminder(db, gameId, state);
      if (result === 'error') {
        setError(state === 'on' ? 'ביטול התזכורת נכשל. נסו שוב.' : 'שמירת התזכורת נכשלה. נסו שוב.');
      } else {
        setState(result);
      }
      saving.current = false;
      setBusy(false);
    }

    const label = { on: 'ביטול התזכורת', off: 'תזכורת לפתיחת ההרשמה', error: 'ניסיון חוזר' }[state];
    return h('div', { className: 'yfm-reminder', dir: 'rtl' },
      label && h('button', { type: 'button', onClick: toggle, disabled: busy, 'data-enabled': state === 'on' },
        h('svg', { width: 19, height: 19, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('path', { d: 'M12 2v2M10 21a2.4 2.4 0 0 0 4 0M18 10a6 6 0 0 0-12 0c0 4-1 5-3 7h18c-2-2-3-3-3-7' })),
        busy ? 'מעדכן…' : label),
      h('p', { role: error || state === 'error' ? 'alert' : 'status' }, error || hints[state]));
  }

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

window.LeagueMatchUI = function (helpers) {
  'use strict';
  const { formatGameDate, buildTeamsShareText, TeamsView, TEAM_STYLES } = helpers;
  const { createElement: h, useState, useRef, useEffect } = window.React;
  const time = window.LeagueTime;
  const balance = window.LeagueBalance;
  const limit = game => Math.min(18, game.max_players || 18);
  const hours = game => [game.start_time, game.end_time].filter(Boolean).map(t => t.slice(0, 5)).join('–');
  const names = players => players.map(p => p.id).sort().join(',');
  const opening = game => formatGameDate(time.today(Date.parse(game.opens_at))) + ' בשעה ' + time.hm(game.opens_at);
  const action = (label, onClick, disabled, style = '') =>
    h('button', { type: 'button', className: 'yfm-btn ' + style, onClick, disabled }, label);

  // Use the same public fields for new saves, older lineups and WhatsApp.
  function publicTeam(team, i) {
    return {
      name: team.name || TEAM_STYLES[i % TEAM_STYLES.length].name,
      avg: Math.round(team.avg * 100) / 100,
      players: (team.players || []).map(({ id, name }) => ({ id, name }))
    };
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

  function Share({ text, label, preview }) {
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
    return h('div', { className: 'yfm-share' },
      preview && h(InvitePreview, { text }),
      h('div', { className: 'yfm-row' },
        h('a', { className: 'yfm-btn yfm-whatsapp', href: 'https://api.whatsapp.com/send/?text=' + encodeURIComponent(text),
          target: '_blank', rel: 'noopener noreferrer' }, label),
        action(copied ? 'הועתק ✓' : 'העתקה', copy, false, 'yfm-small')),
      manual && h('label', { className: 'yfm-note' }, 'אפשר לסמן ולהעתיק את ההודעה מכאן',
        h('textarea', { readOnly: true, rows: 5, value: text, autoFocus: true,
          onFocus: event => event.target.select(), className: 'yfm-input' })));
  }

  function PlayerList({ players, me, waiting }) {
    return h('section', { className: 'yfm-roster' + (waiting ? ' yfm-bench' : '') },
      h('h4', null, waiting ? 'ספסל · רשימת המתנה' : 'נרשמו למשחק', ' (' + players.length + ')'),
      players.length > 0
        ? h('ol', null, players.map((p, i) =>
          h('li', { key: p.id, className: me?.id === p.id ? 'yfm-me' : '' },
            h('span', { className: 'yfm-number' }, i + 1),
            h('bdi', null, p.full_name))))
        : h('p', { className: 'yfm-note' }, 'עדיין אין נרשמים'));
  }

  function Attendance({ gameId, db, onOpenPlayer }) {
    const [open,setOpen] = window.LeagueResume ? window.LeagueResume.useState('attendance.' + gameId,false) : useState(false);
    const [rows, setRows] = useState(null);
    const [loadError, setLoadError] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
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
    }, [open, db, gameId, attempt]);

    async function mark(player, status) {
      if (player.saving || (player.bench && status === 'absent')) return;
      const update = changes => setRows(list => list.map(p => p.id === player.id ? { ...p, ...changes } : p));
      update({ saving: true, retry: undefined });
      try {
        const { data, error } = await db.rpc('admin_set_attendance', {
          p_game: gameId, p_player: player.id, p_status: status
        });
        if (error || !data?.ok) throw error;
        update({ attendance: status, saving: false });
      } catch {
        update({ saving: false, retry: status });
      }
    }

    function playerRow(p) {
      function choice(status, label) {
        const selected = p.attendance === status;
        return h('button', {
          type: 'button', className: 'yfm-btn', 'data-mark': status || 'unmarked',
          'aria-pressed': selected, disabled: p.saving,
          onClick: () => { if (!selected) mark(p, status); }
        }, selected && h('span', { 'aria-hidden': true }, '✓'), label);
      }
      return h('div', { key: p.id, className: 'yfm-checkin', role: 'group', 'aria-label': p.full_name },
        h('div', { className: 'yfm-checkin-name' },
          onOpenPlayer
            ? h('button', { type: 'button', onClick: () => onOpenPlayer(p.id) }, h('bdi', null, p.full_name))
            : h('bdi', null, p.full_name),
          p.saving && h('span', { role: 'status', className: 'yfm-note' }, 'שומר…')),
        h('div', { className: 'yfm-marks' },
          choice('present', 'הגיע'), !p.bench && choice('absent', 'לא הגיע'), choice(null, 'ללא סימון')),
        p.retry !== undefined && h('div', { role: 'alert', className: 'yfm-attendance-error' },
          'הסימון לא נשמר.', action('ניסיון חוזר', () => mark(p, p.retry), false, 'yfm-small')));
    }

    function content() {
      if (loadError) return h('div', { role: 'alert', className: 'yfm-attendance-error' },
        'טעינת הנוכחות נכשלה.', action('ניסיון חוזר', () => setAttempt(n => n + 1), false, 'yfm-small'));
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
        h('p', { className: 'yfm-note' }, 'כל סימון נשמר מיד.'),
        roster.map(playerRow),
        bench.length > 0 && h('div', { className: 'yfm-attendance-bench' },
          h('h4', null, 'רשימת המתנה'),
          h('p', { className: 'yfm-note' }, 'סמנו רק את מי שהגיע מרשימת ההמתנה.'),
          bench.map(playerRow)));
    }

    return h('section', { className: 'yfm-attendance' },
      h('button', { type: 'button', className: 'yfm-btn yfm-attendance-toggle',
        'aria-expanded': open, disabled: rows?.some(p => p.saving),
        onClick: () => { setRows(null); setLoadError(false); setOpen(!open); } },
        h('svg', { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('rect', { x: 8, y: 2, width: 8, height: 5, rx: 2 }),
          h('path', { d: 'M8 4H5a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1h-3M8 14l3 3 5-6' })),
        'סימון נוכחות'),
      open && h('div', { className: 'yfm-attendance-body' }, content()));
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

  function AdminPanel({ game, roster, waitlist, freePlayers = [], busy, started, locked, scheduled, declinedCount,
    onSplit, onClearTeams, onSchedule, onToggleStatus, onEdit, onDelete, onAdminAdd, onAdminRemove }) {
    const [addId, setAddId] = useState('');
    const [removeId, setRemoveId] = useState('');
    const all = [...roster, ...waitlist];
    const toRemove = all.find(p => String(p.id) === removeId);
    const toAdd = freePlayers.find(p => String(p.id) === addId);
    const open = game.status === 'open';
    const poll = invitation(game, scheduled, roster.length >= limit(game));

    function playerPicker(players, value, setValue, selected, label, button, callback) {
      return players.length > 0 && h('div', { className: 'yfm-row' },
        h('select', { value: selected ? value : '', className: 'yfm-input', 'aria-label': label,
          disabled: busy, onChange: e => setValue(e.target.value) },
          h('option', { value: '' }, label),
          players.map(p => h('option', { key: p.id, value: p.id }, p.full_name))),
        action(button, () => { callback(selected); setValue(''); }, busy || !selected, 'yfm-small'));
    }

    const panel = window.LeagueResume?.useDetails('admin.game.' + game.id);
    return h('details', { className: 'yfm-admin', ...panel },
      h('summary', null, 'ניהול המשחק'),
      h('div', { className: 'yfm-admin-content' },
        !started && open && h(Share, { key: poll, label: 'שלח סקר בוואטסאפ', text: poll, preview: true }),
        declinedCount != null && h('p', { className: 'yfm-note' }, 'סימנו שלא מגיעים · ' + declinedCount),
        locked
          ? action('בטל חלוקה והסר נעילה', () => onClearTeams(game), busy)
          : action('חלוקה ל־3 קבוצות', () => onSplit(game), busy || roster.length < 3, 'yfm-primary'),
        !locked && roster.length < 3 && h('p', { className: 'yfm-note' }, 'אפשר לחלק לקבוצות החל מ־3 שחקנים.'),
        !started && h('div', { className: 'yfm-row' },
          action(open ? 'סגור רישום' : 'פתח רישום', () => onToggleStatus(game), busy),
          onEdit && action('עריכת מועד המשחק', () => onEdit(game), busy)),
        !started && onSchedule && h(RegistrationTime, {
          key: game.game_date + game.opens_at, game, onSchedule, busy
        }),
        playerPicker(freePlayers, addId, setAddId, toAdd, 'בחירת שחקן להוספה', 'הוסף',
          p => onAdminAdd(game, p.id)),
        playerPicker(all, removeId, setRemoveId, toRemove, 'בחירת שחקן להסרה', 'הסר',
          p => onAdminRemove(game, p)),
        !started && action(game.series_id ? 'ביטול המשחק בתאריך זה' : 'ביטול המשחק',
          () => onDelete(game), busy, 'yfm-danger')));
  }

  function GameCard(props) {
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
    const joined = !!place || roster.some(p => p.id === me?.id);
    const teams = Array.isArray(game.teams) && game.teams.length ? game.teams.map(publicTeam) : null;
    const stale = teams && names(teams.flatMap(team => team.players || [])) !== names(roster);
    const teamText = teams && !stale && (buildTeamsShareText({ ...game, teams }, teams) +
      (waitlist.length ? '\n\n*ספסל · רשימת המתנה*\n' + waitlist.map((p, i) => (i + 1) + '. ' + p.full_name).join('\n') : ''));
    const status = started ? (isPast ? 'המשחק הסתיים' : 'המשחק התחיל')
      : game.status !== 'open' ? 'הרישום סגור'
      : scheduled ? 'ההרשמה תיפתח ב' + opening(game)
      : full ? 'הסגל מלא · ההרשמה להמתנה פתוחה' : 'ההרשמה פתוחה';

    return h('article', { className: 'yfm-card' + (joined ? ' yfm-joined' : ''), dir: 'rtl',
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
      h('div', { role: 'status', className: 'yfm-status' + (open ? ' yfm-open' : '') }, status),
      !isAdmin && !started && scheduled &&
        h(window.LeagueReminder, { db: props.reminderDb, game, now }),
      isAdmin && props.attendanceDb && (kickoffReached
        ? h(Attendance, { key: game.id + ':' + names(roster) + ':' + names(waitlist),
          gameId: game.id, db: props.attendanceDb, onOpenPlayer: props.onOpenPlayer })
        : h('p', { className: 'yfm-note' }, 'אפשר לסמן נוכחות מתחילת המשחק.')),
      joined
        ? h('div', { className: 'yfm-answer' },
          h('strong', null, place ? 'מקום ' + place + ' ברשימת ההמתנה' : '✓ נרשמת למשחק'),
          open && action(place ? 'ביטול המתנה' : 'ביטול הגעה', () => onLeave(game), busy, 'yfm-small'))
        : open && h('div', { className: 'yfm-row yfm-rsvp' },
          action(full ? 'הצטרף לרשימת ההמתנה' : 'אני מגיע', () => onJoin(game), busy, 'yfm-primary'),
          action(meDeclined ? '✓ לא מגיע' : 'לא מגיע', () => onDecline(game), busy || meDeclined, meDeclined ? 'yfm-declined' : '')),
      !joined && !open && meDeclined && h('p', { className: 'yfm-note' }, 'סימנת שלא תגיע'),
      joined && !place && onRate && h('button', { type: 'button', className: 'yfm-rate', onClick: () => onRate() },
        '★ דירוג שחקנים'),
      h(PlayerList, { players: roster, me }),
      waitlist.length > 0 && h(PlayerList, { players: waitlist, me, waiting: true }),
      teams && (stale
        ? h('p', { className: 'yfm-warning' }, 'רשימת השחקנים השתנתה. הקבוצות יופיעו לאחר חלוקה מחדש.')
        : h('section', { className: 'yfm-published' },
          h('h4', null, 'הקבוצות למשחק'),
          h(TeamsView, { teams, showRatings: false }),
          h(Share, { key: teamText, text: teamText, label: 'שתף קבוצות בוואטסאפ' }))),
      isAdmin && h(AdminPanel, { ...props, roster, waitlist, started, locked: !!teams, scheduled }));
  }

  function TeamSplitDialog({ game, roster, onClose, onSave }) {
    const active = roster.slice(0, limit(game));
    const version = JSON.stringify([game.id, active.map(p => [p.id, p.full_name, p.rating, p.ratings_count, p.age])]);
    const createPreview = () => ({ version, teams: balance.split(active) });
    const [preview, setPreview] = useState(createPreview);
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
    const locked = Array.isArray(game.teams) && game.teams.length > 0;
    const stale = preview.version !== version;
    const disabled = locked || saving || stale || teams.length !== 3;
    const averages = teams.map(t => t.avg);
    const gap = Math.max(...averages) - Math.min(...averages);
    const unrated = teams.flatMap(t => t.players).filter(p => !p.rated).length;

    function select(player, team) {
      if (!selected || selected.team === team) {
        setSelected(selected?.player.id === player.id ? null : { player, team });
      } else {
        setPreview({ version, teams: balance.swap(teams, selected.player.id, player.id) });
        setSelected(null);
      }
    }

    function shuffle() {
      setSelected(null);
      setError(false);
      setPreview(createPreview());
    }

    async function save() {
      if (disabled) return;
      setSaving(true);
      setError(false);
      try {
        const ok = await onSave(game, teams.map(publicTeam));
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
          h('h3', { id: 'yfm-split-title', className: 'font-display' }, 'חלוקה ל־3 קבוצות'),
          h('p', { className: 'yfm-note' }, formatGameDate(game.game_date), ' · ', active.length, ' שחקנים')),
        h('button', { className: 'yfm-close', type: 'button', 'aria-label': 'סגירה', onClick: onClose, disabled: saving }, '×')),
      h('div', { className: 'yfm-preview' },
        h('p', { role: 'status', className: 'yfm-help' },
          selected ? 'בחרו שחקן מקבוצה אחרת להחלפה עם ' + selected.player.name : 'להחלפה ידנית בחרו שני שחקנים מקבוצות שונות.'),
        h('div', { className: 'yfm-teams' }, teams.map((t, i) =>
          h('section', { className: 'yfm-team', key: i, role: 'group', 'aria-label': TEAM_STYLES[i].name },
            h('h4', null, TEAM_STYLES[i].name, ' (' + t.players.length + ')',
              h('span', { className: 'yfm-averages' },
                h('span', null, 'דירוג ממוצע ', h('bdi', { dir: 'ltr' }, balance.formatRating(t.avg) + ' ★')),
                h('span', null, 'גיל ממוצע ', h('bdi', { dir: 'ltr' }, Number.isFinite(t.avgAge) ? t.avgAge.toFixed(1) : '—')))),
            t.players.map(p => h('button', {
              type: 'button', key: p.id, className: 'yfm-player', disabled,
              onClick: () => select(p, i), 'aria-pressed': p.id === selected?.player.id
            },
            h('bdi', null, p.name),
            h('span', { className: p.rated ? 'yfm-rating' : 'yfm-note', dir: 'ltr' }, balance.formatRating(p.r) + (p.rated ? '' : '*'))))))),
        teams.length > 0 && h('p', { className: 'yfm-note' }, 'הפרש בין ממוצעי הקבוצות · ' + balance.formatRating(gap) + ' ★'),
        unrated > 0 && h('p', { className: 'yfm-note' }, '* לשחקנים ללא דירוג ניתן ממוצע המדורגים, או 3 אם אין דירוגים.')),
      h('footer', null,
        (locked || stale || active.length < 3 || error) && h('p', { role: 'alert', className: 'yfm-warning' },
          locked ? 'הקבוצות כבר פורסמו. יש לבטל את החלוקה לפני פרסום חוזר.'
            : active.length < 3 ? 'צריך לפחות שלושה שחקנים.'
            : stale ? 'הרשמה או פרטי שחקנים השתנו. ערבבו מחדש לפני השמירה.'
            : 'לא הצלחנו לשמור את החלוקה. נסו שוב.'),
        h('div', { className: 'yfm-row' },
          action('ערבב מחדש', shuffle, locked || saving || active.length < 3),
          action(saving ? 'שומר…' : 'שמור ונעל קבוצות', save, disabled, 'yfm-primary'))));
  }

  return { GameCard, TeamSplitDialog, invitation, Share };
};
