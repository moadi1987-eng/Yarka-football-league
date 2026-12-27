(function () {
  'use strict';

  const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
  const jerusalem = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jerusalem', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });

  function localParts(ms) {
    const parts = {};
    for (const { type, value } of jerusalem.formatToParts(ms)) {
      if (type !== 'literal') parts[type] = value;
    }
    return parts;
  }

  function today(ms = Date.now()) {
    const { year, month, day } = localParts(ms);
    return year + '-' + month + '-' + day;
  }

  function hm(timestamp) {
    const { hour, minute } = localParts(Date.parse(timestamp));
    return hour + ':' + minute;
  }

  // Calendar operations use date-only UTC values, never the device's local time zone.
  function add(date, days) {
    const d = new Date(date + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  const weekday = date => new Date(date + 'T00:00:00Z').getUTCDay();
  const day = date => DAYS[weekday(date)];
  const week = date => add(date, -weekday(date));

  function nextDay(name, from = today()) {
    const target = DAYS.indexOf(name);
    if (target < 0) throw new RangeError('Unknown weekday');
    return add(from, (target - weekday(from) + 7) % 7);
  }

  function offsetAt(ms) {
    const t = localParts(ms);
    return Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second) - ms;
  }

  function israelTime(date, time) {
    const wallClock = Date.parse(date + 'T' + time.slice(0, 8) + 'Z');
    // Correct for the offset at the actual instant, including a DST change between
    // the UTC guess and the local time. This uses standard time in the gap or fold.
    const guess = wallClock - offsetAt(wallClock);
    return wallClock - offsetAt(guess);
  }

  const starts = game => israelTime(game.game_date, game.start_time);
  const latestFirst = (a,b) => b.game_date.localeCompare(a.game_date) || b.start_time.localeCompare(a.start_time);

  // Match league_report_window. Compare wall times before applying the offset
  // for the finish date, which may differ from the one at kickoff.
  function ends(game) {
    const finish = game.end_time?.trim() || '24:00';
    const clock = time => time.length === 5 ? time + ':00' : time;
    const overnight = clock(finish) < clock(game.start_time);
    return israelTime(overnight ? add(game.game_date, 1) : game.game_date, finish);
  }

  const openingISO = (date, time) => new Date(israelTime(add(date, -1), time)).toISOString();
  // Only the explicit 24-player setting enables a fourth team on this date.
  const capacity = game => game.max_players === 24 ? 24 : Math.max(1,Math.min(game.max_players || 18,18));
  const teamCount = game => capacity(game) === 24 ? 4 : 3;
  const LeagueTime = { today, add, week, day, nextDay, starts, ends, latestFirst, hm, openingISO, capacity, teamCount };
  if (typeof module !== 'undefined' && module.exports) module.exports = LeagueTime;
  if (typeof window !== 'undefined') window.LeagueTime = LeagueTime;

  if (typeof window === 'undefined') return;

  window.LeagueScheduleUI = function LeagueScheduleUI({ supabase }) {
    const { createElement: h, useState, useEffect, useRef } = window.React;
    const hhmm = time => (time || '').slice(0, 5);
    const displayDay = weekday => weekday === 6 ? 'שבת' : 'יום ' + DAYS[weekday];
    const previousDay = weekday => displayDay((Number(weekday) + 6) % 7);
    const caption = text => h('p', { className: 'ys-hint' }, text);
    const alert = text => text && h('p', { role: 'alert', className: 'ys-error' }, text);

    function GameFields({ game, onSubmit, onCancel, busy }) {
      const [form, setForm] = useState(() => game ? {
        game_date: game.game_date, start_time: hhmm(game.start_time), end_time: hhmm(game.end_time),
        opening_time: game.opens_at ? hm(game.opens_at) : '12:00',
        field: game.field || '', title: game.title || ''
      } : {
        weekday: 3, start_time: '20:00', end_time: '22:00',
        opening_time: '12:00', field: '', title: ''
      });
      const [error, setError] = useState('');
      const previous = game && form.game_date ? add(form.game_date, -1) : null;
      const openingDay = game
        ? previous && displayDay(weekday(previous)) + ' · ' + previous.split('-').reverse().join('/')
        : previousDay(form.weekday);

      function bind(name) {
        return {
          name, value: form[name],
          onChange: e => {
            setForm({ ...form, [name]: e.target.value });
            setError('');
          }
        };
      }
      function input(label, name, type = 'text') {
        return h('label', null, label, h('input', {
          ...bind(name), type, dir: type === 'text' ? 'auto' : 'ltr', required: type !== 'text'
        }));
      }

      async function submit(event) {
        event.preventDefault();
        if (busy) return;
        if (game && (starts(form) <= Date.now() || (form.game_date !== game.game_date && form.game_date > add(today(),34)))) {
          setError('יש לבחור מועד עתידי בחמשת השבועות הקרובים.');
          return;
        }
        if (form.end_time <= form.start_time) {
          setError('שעת הסיום צריכה להיות אחרי שעת ההתחלה.');
          return;
        }
        setError('');
        const ok = await onSubmit({ ...form, field: form.field.trim(), title: form.title.trim() });
        if (!ok) setError('השמירה נכשלה. יש לבדוק שהמועד פנוי ולנסות שוב.');
      }

      return h('form', { onSubmit: submit, className: 'ys-form' },
        h('fieldset', { disabled: busy },
          game ? input('תאריך המשחק', 'game_date', 'date')
            : h('label', null, 'יום בשבוע', h('select', bind('weekday'),
                DAYS.map((name, i) => h('option', { key: name, value: i }, displayDay(i))))),
          h('div', { className: 'ys-pair' },
            input('שעת התחלה', 'start_time', 'time'),
            input('שעת סיום', 'end_time', 'time')),
          h('div', { className: 'ys-opening' },
            h('div', null, h('strong', null, 'פתיחת ההרשמה'),
              caption(openingDay ? 'יום קודם, ' + openingDay : 'יום לפני המשחק')),
            input('שעת פתיחה', 'opening_time', 'time')),
          input('מגרש (לא חובה)', 'field'),
          input('כותרת (לא חובה)', 'title'),
          alert(error),
          h('div', { className: 'ys-actions' },
            h('button', { type: 'submit', className: 'ys-primary' },
              busy ? 'שומר…' : game ? 'שמירת שינויים' : 'שמירת משחק קבוע'),
            h('button', { type: 'button', onClick: onCancel }, 'ביטול'))));
    }

    function SeriesCard({ series, save, busy }) {
      const original = hhmm(series.opening_time);
      const [opening, setOpening] = useState(original);
      const slot = displayDay(series.weekday);
      const range = hhmm(series.start_time) + '–' + hhmm(series.end_time);
      const details = [series.title, series.field].filter(Boolean).join(' · ');

      function toggle() {
        const explanation = series.active
          ? 'המשחקים העתידיים יוסתרו והמועדים יתפנו. ההרשמות הקיימות יישמרו.'
          : 'המשחקים יחזרו ללוח אם המועדים פנויים. משחקים שבוטלו יישארו מבוטלים.';
        const question = series.active ? 'להשהות את המשחק הקבוע' : 'להפעיל מחדש את המשחק הקבוע';
        if (!window.confirm(question + ' של ' + slot + ' בשעות ' + range + '?\n' + explanation)) return;
        save('league_series_active', { p_id: series.id, p_active: !series.active },
          series.active ? 'המשחק הקבוע הושהה' : 'המשחק הקבוע הופעל מחדש');
      }

      return h('article', { className: 'ys-card', 'aria-label': slot + ' ' + range },
        h('div', { className: 'ys-row' },
          h('h3', null, slot, ' ', h('bdi', { dir: 'ltr' }, range)),
          h('span', { className: series.active ? 'ys-active' : 'ys-paused' }, series.active ? 'פעיל' : 'מושהה')),
        details && caption(details),
        h('div', { className: 'ys-row ys-time' },
          h('label', null, 'פתיחת הרשמה · ' + previousDay(series.weekday),
            h('input', { type: 'time', dir: 'ltr', value: opening, disabled: busy,
              onChange: event => setOpening(event.target.value) })),
          h('button', {
            type: 'button', disabled: busy || !opening || opening === original, className: 'ys-save',
            onClick: () => save('league_series_opening', { p_id: series.id, p_time: opening }, 'שעת פתיחת ההרשמה עודכנה')
          }, 'שמירת שעה')),
        h('button', { type: 'button', className: 'ys-toggle', onClick: toggle, disabled: busy },
          series.active ? 'השהיה' : 'הפעלה מחדש'));
    }

    function SchedulePanel({ showToast, onChanged }) {
      const [open, setOpen] = window.LeagueResume?.useState
        ? window.LeagueResume.useState('admin.recurring', false) : useState(false);
      const [items, setItems] = useState(null);
      const [loadError, setLoadError] = useState(false);
      const [adding, setAdding] = useState(false);
      const [busy, setBusy] = useState(false);

      async function load() {
        setLoadError(false);
        try {
          const { data, error } = await supabase.from('league_series').select('*');
          if (error) throw error;
          setItems([...data].sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time)));
        } catch {
          setLoadError(true);
        }
      }

      useEffect(() => { load(); }, []);

      async function save(name, args, message) {
        if (busy) return false;
        setBusy(true);
        try {
          const { error } = await supabase.rpc(name, args);
          if (error) throw error;
        } catch (error) {
          showToast(error.message || 'לא ניתן לשמור את השינויים. נסו שוב.', 'error');
          setBusy(false);
          return false;
        }
        showToast(message);
        await load();
        try {
          await onChanged();
        } catch {
          showToast('השינוי נשמר, אך רענון הלוח נכשל.', 'error');
        }
        setBusy(false);
        return true;
      }

      async function addSeries(form) {
        const ok = await save('league_add_series', {
          p_weekday: Number(form.weekday), p_start: form.start_time, p_end: form.end_time,
          p_opening: form.opening_time, p_title: form.title, p_field: form.field
        }, 'המשחק הקבוע נוסף ללוח');
        if (ok) setAdding(false);
        return ok;
      }

      return h('section', { dir: 'rtl', className: 'ys-panel', 'aria-labelledby': 'ys-schedule-heading' },
        h('h2', { id: 'ys-schedule-heading' },
          h('button', {
            type: 'button', className: 'yfa-section-toggle',
            'aria-expanded': open, 'aria-controls': 'ys-schedule-content', onClick: () => setOpen(!open)
          }, h('span', null, 'משחקים קבועים'), h('span', { 'aria-hidden': true }, open ? '⌃' : '⌄'))),
        h('div', { id: 'ys-schedule-content', className: 'ys-content', hidden: !open },
          caption('ההרשמה נפתחת יום לפני כל משחק, לפי שעון ישראל. שינוי שעת הפתיחה חל על משחקים עתידיים שלא נקבעה להם שעה אישית.'),
          loadError ? h('div', { className: 'ys-row' },
            alert('לא ניתן לטעון את המשחקים הקבועים.'),
            h('button', { type: 'button', onClick: load }, 'ניסיון חוזר'))
            : !items ? caption('טוען משחקים…')
            : items.length === 0 ? caption('עדיין אין משחקים קבועים.')
            : h('div', { className: 'ys-list' }, items.map(series =>
                h(SeriesCard, { key: series.id + series.opening_time, series, save, busy }))),
          adding ? h('div', { className: 'ys-card' },
            h('h3', null, 'משחק שבועי חדש'),
            h(GameFields, { busy, onCancel: () => setAdding(false), onSubmit: addSeries }))
            : h('button', { type: 'button', className: 'ys-primary', onClick: () => setAdding(true), disabled: busy },
              'הוספת משחק קבוע')));
    }

    function EditGameDialog({ game, onClose, onSave }) {
      const dialog = useRef(null);
      const [busy, setBusy] = useState(false);
      useEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => element.close();
      }, []);

      async function submit({ opening_time, ...fields }) {
        setBusy(true);
        let ok = false;
        try {
          const sameTime = opening_time === (game.opens_at ? hm(game.opens_at) : '12:00');
          const opens_at = !game.opens_at && sameTime ? null : openingISO(fields.game_date, opening_time);
          ok = await onSave(game, { ...fields, opens_at });
        } catch {
          // GameFields keeps the edits and displays an inline retry message.
        }
        setBusy(false);
        if (ok) onClose();
        return ok;
      }

      return h('dialog', {
        ref: dialog, className: 'ys-dialog', dir: 'rtl', 'aria-labelledby': 'ys-dialog-title',
        onCancel: event => { event.preventDefault(); if (!busy) onClose(); }
      },
        h('h2', { id: 'ys-dialog-title' }, 'עריכת משחק בודד'),
        caption('השינוי יחול על המשחק הזה בלבד. כל השעות לפי שעון ישראל.'),
        h(GameFields, { game, busy, onSubmit: submit, onCancel: onClose }));
    }

    return { SchedulePanel, EditGameDialog };
  };
})();
