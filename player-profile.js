// The parent owns authentication and RPCs. Only a manager's view consumes received ratings.
(function () {
  'use strict';
  const { createElement: h, useId, useRef, useState } = window.React;
  const feet = { right: 'ימין', left: 'שמאל', both: 'שתיהן' };
  const roles = { all: 'כל העמדות', goalkeeper: 'שוער', defender: 'מגן', midfielder: 'קשר', forward: 'חלוץ' };
  const states = { present: 'הגיע', absent: 'לא הגיע', cancelled: 'ביטל הרשמה', declined: 'סימן שלא יגיע' };
  const joined = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem' });
  const matchDate = new Intl.DateTimeFormat('he-IL', {
    timeZone: 'Asia/Jerusalem', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'
  });
  const paths = {
    back: 'M4 12h16m-7-7 7 7-7 7',
    open: 'm15 6-6 6 6 6',
    edit: 'm15 5 4 4M4 20l4-1 13-13-4-4L4 15Z',
    camera: 'M3 7h4l2-3h6l2 3h4v13H3ZM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
    calendar: 'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4M8 15h3',
    message: 'M4 17a9 9 0 1 1 3 3l-5 1ZM8 8q1 6 8 8l1-2-3-1-1 1m-5-6 2-1 1 3-1 1',
    key: 'M13 15a6 6 0 1 0-4-4l-7 7v4h4v-3h3ZM15 8h.1'
  };
  const icon = name => h('svg', { viewBox: '0 0 24 24', width: 19, height: 19, fill: 'none',
    stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    h('path', { d: paths[name] }));

  function safePortrait(value) {
    return typeof value === 'string' && value.length <= 90000 && /^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(value);
  }

  function Avatar({ avatar, full_name }) {
    if (safePortrait(avatar)) return h('img', { className: 'yfp-avatar', src: avatar, alt: 'תמונת פרופיל' });
    const initials = full_name.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join('');
    return h('span', { className: 'yfp-avatar', 'aria-hidden': true }, initials);
  }

  async function portrait(file) {
    if (file.size > 16 * 1024 * 1024) throw Error('בחרו תמונה בגודל של עד 16 מ״ב');
    // Do not decode URLs, SVGs or files disguised by changing the extension or content type.
    const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const header = String.fromCharCode(...bytes);
    if (!(header.startsWith('\xff\xd8\xff') || header.startsWith('\x89PNG\r\n\x1a\n') ||
      (header.startsWith('RIFF') && header.slice(8) === 'WEBP'))) {
      throw Error('בחרו תמונה מסוג JPG, PNG או WebP');
    }
    const image = await createImageBitmap(file).catch(() => null);
    if (!image) throw Error('לא ניתן לקרוא את התמונה. נסו קובץ אחר');
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 240;
      const ctx = canvas.getContext('2d');
      const side = Math.min(image.width, image.height);
      ctx.fillStyle = '#1f2719';
      ctx.fillRect(0, 0, 240, 240);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 240, 240);
      for (const quality of [0.88, 0.74, 0.58]) {
        const jpeg = canvas.toDataURL('image/jpeg', quality);
        if (safePortrait(jpeg)) return jpeg;
      }
      throw Error('לא ניתן להקטין את התמונה. נסו קובץ אחר');
    } finally {
      image.close();
    }
  }

  const localPhone = value => (value || '').replace(/[ ()-]/g, '').replace(/^\+?972/, '0');

  function Editor({ profile, isAdmin, onSave, onClose, showToast }) {
    const initial = useRef(profile).current;
    const id = useId();
    const input = useRef(null);
    const [form, setForm] = useState(() => ({
      full_name: profile.full_name, age: profile.age ?? '', strong_foot: profile.strong_foot,
      role: profile.role || null, avatar: profile.avatar || null, ...(isAdmin ? { phone: profile.phone } : {})
    }));
    const [errors, setErrors] = useState({});
    const [processing, setProcessing] = useState(false);
    const [saving, setSaving] = useState(false);
    function field(key, value) {
      setForm(current => ({ ...current, [key]: value }));
      setErrors(current => ({ ...current, [key]: null, save: null }));
    }
    async function upload(event) {
      const file = event.target.files[0];
      event.target.value = '';
      if (!file || processing || saving) return;
      setProcessing(true);
      try {
        field('avatar', await portrait(file));
      } catch (error) {
        setErrors(current => ({ ...current, avatar: error.message }));
      } finally {
        setProcessing(false);
      }
    }
    async function submit(event) {
      event.preventDefault();
      if (processing || saving) return;
      const values = { ...form, full_name: form.full_name.trim(), age: form.age === '' ? null : Number(form.age) };
      if (isAdmin) values.phone = form.phone.trim();
      // A refresh must not make untouched fields look edited or reset the age anniversary.
      const patch = Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== (initial[key] ?? null)));
      const invalid = {};
      if (values.full_name.length < 2 || values.full_name.length > 60) invalid.full_name = 'הזינו שם מלא באורך 2–60 תווים';
      if ('age' in patch && (!Number.isInteger(values.age) || values.age < 1 || values.age > 120)) {
        invalid.age = 'הזינו גיל בשנים שלמות בין 1 ל־120';
      }
      if ('phone' in patch) {
        const digits = localPhone(values.phone);
        if (!/^\d{9,15}$/.test(digits)) invalid.phone = 'בדקו את מספר הטלפון';
        else if (digits === localPhone(initial.phone)) delete patch.phone;
        else patch.phone = digits;
      }
      setErrors(invalid);
      if (Object.keys(invalid).length) {
        document.getElementById(id + Object.keys(invalid)[0])?.focus();
        return;
      }
      if (!Object.keys(patch).length) return onClose();
      setSaving(true);
      try {
        if (await onSave(patch)) {
          onClose();
          showToast?.('הפרופיל עודכן');
        } else setErrors({ save: 'לא ניתן לשמור כרגע. נסו שוב' });
      } catch (error) {
        setErrors({ save: error.message || 'לא ניתן לשמור כרגע. נסו שוב' });
      } finally {
        setSaving(false);
      }
    }
    const error = key => errors[key] && h('p', { id: id + key + '-error', className: 'yfp-error', role: 'alert' }, errors[key]);
    const entry = (key, label, props) => h('div', null,
      h('label', { className: 'league-profile-label', htmlFor: id + key }, label),
      h('input', { id: id + key, className: 'league-profile-input', value: form[key], ...props,
        onChange: e => field(key, e.target.value), 'aria-invalid': !!errors[key],
        'aria-describedby': errors[key] ? id + key + '-error' : undefined }), error(key));
    return h('form', { className: 'league-profile yfp-editor', onSubmit: submit, noValidate: true,
      onKeyDown: e => { if (e.key === 'Escape' && !saving) onClose(); } },
      h('div', { className: 'yfp-row' }, h('h2', null, 'עריכת פרופיל'),
        h('button', { type: 'button', className: 'yfp-action', onClick: onClose, disabled: saving }, 'ביטול')),
      h('fieldset', { disabled: saving, className: 'yfp-fields' },
        h('div', { className: 'yfp-photo' }, h(Avatar, form),
          h('div', null,
            h('input', { type: 'file', ref: input, accept: 'image/jpeg,image/png,image/webp', hidden: true,
              'aria-label': 'בחירת תמונת פרופיל', onChange: upload }),
            h('button', { type: 'button', className: 'yfp-action yfp-accent', disabled: processing,
              onClick: () => input.current.click() }, icon('camera'),
            processing ? 'מעבד תמונה…' : safePortrait(form.avatar) ? 'החלפת תמונה' : 'הוספת תמונה'),
            safePortrait(form.avatar) && h('button', { type: 'button', className: 'yfp-action yfp-danger',
              disabled: processing, onClick: () => field('avatar', null) }, 'הסרת תמונה'))),
        error('avatar'),
        entry('full_name', 'שם מלא', { autoFocus: true, autoComplete: 'name', maxLength: 60, required: true }),
        isAdmin ? entry('phone', 'טלפון וואטסאפ', { type: 'tel', dir: 'ltr', required: true, autoComplete: 'off' })
          : h('p', { className: 'yfp-info' }, h('bdi', { dir: 'ltr' }, profile.phone), ' · לשינוי מספר הטלפון פנו למנהל הליגה'),
        entry('age', 'גיל', { type: 'number', inputMode: 'numeric', min: 1, max: 120, step: 1 }),
        h('fieldset', null, h('legend', { className: 'league-profile-label' }, 'רגל חזקה'),
          h('div', { className: 'league-feet' }, Object.entries(feet).map(([key, label]) =>
            h('button', { type: 'button', key, 'aria-pressed': form.strong_foot === key,
              onClick: () => field('strong_foot', key) }, label)))),
        h('div', null, h('label', { htmlFor: id + 'role', className: 'league-profile-label' }, 'עמדה מועדפת (לא חובה)'),
          h('select', { id: id + 'role', className: 'league-profile-input', value: form.role || '',
            onChange: e => field('role', e.target.value || null) },
          h('option', { value: '' }, 'ללא העדפה'),
          Object.entries(roles).map(([key, label]) => h('option', { key, value: key }, label))))),
      error('save'),
      h('button', { type: 'submit', disabled: saving || processing, className: 'league-button' },
        saving ? 'שומר…' : 'שמירת שינויים'));
  }

  function Identity({ profile, isAdmin }) {
    const { full_name, phone, age, strong_foot, role, created_at, status } = profile;
    const date = created_at && new Date(created_at);
    const item = (name, value) => h('div', null, h('dt', null, name), h('dd', null, value));
    return h('header', { className: 'yfp-card yfp-identity' },
      h('svg', { className: 'yfp-pitch', width: 230, height: 156, viewBox: '0 0 230 156', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.5, 'aria-hidden': true },
        h('path', { d: 'M4 4h222v148H4zM115 4v148M4 36h36v84H4M4 58h14v40H4M226 36h-36v84h36' }),
        h('circle', { cx: 115, cy: 78, r: 25 }), h('circle', { cx: 115, cy: 78, r: 2 })),
      h('div', { className: 'yfp-person' }, h(Avatar, profile),
        h('div', null,
          h('p', { className: 'yfp-kicker' }, isAdmin ? 'כרטיס שחקן' : 'הפרופיל שלי',
            status === 'pending' && ' · ממתין לאישור', status === 'blocked' && ' · חסום'),
          h('h2', null, h('bdi', null, full_name)),
          h('p', { className: 'yfp-contact' }, h('bdi', { dir: 'ltr' }, phone),
            date && Number.isFinite(date.getTime()) && h('span', null, 'בליגה מ־', h('bdi', { dir: 'ltr' }, joined.format(date)))))),
      h('dl', { className: 'yfp-facts' }, item('גיל', age ?? '—'), item('רגל חזקה', feet[strong_foot] || '—'),
        item('עמדה מועדפת', roles[role] || '—')));
  }

  function ManagerActions({ profile, onAccessCode }) {
    const { rating, ratings_count, phone } = profile;
    const rated = ratings_count > 0 && Number(rating) >= 1 && Number(rating) <= 5;
    const average = rated && window.LeagueBalance.formatRating(rating);
    // Never fall back to an unaddressed share sheet for a private score.
    const mobile = /^0(5\d{8})$/.exec(localPhone(phone));
    const draft = average && mobile && 'https://api.whatsapp.com/send/?phone=972' + mobile[1] +
      '&text=' + encodeURIComponent('היי! הדירוג הממוצע שלך בירכא ליג הוא ' + average + ' מתוך 5 ⭐');
    const label = 'שליחת הדירוג בוואטסאפ אישי';
    return h('section', { className: 'yfp-card yfp-manager' },
      h('div', { className: 'yfp-row' },
        h('div', null, h('h3', null, 'דירוג ממוצע'), h('p', { className: 'yfp-info' },
          rated ? ratings_count === 1 ? 'דירוג אחד' : ratings_count + ' דירוגים' : 'עדיין אין דירוגים')),
        h('strong', { className: 'yfp-average', dir: 'ltr' }, rated ? average + ' ★' : '—')),
      draft ? h('a', { className: 'yfp-action yfp-share', href: draft, target: '_blank', rel: 'noopener noreferrer' },
        icon('message'), label)
        : h('button', { type: 'button', disabled: true, className: 'yfp-action yfp-share' }, icon('message'), label),
      rated && !mobile && h('p', { className: 'yfp-error' }, 'כדי לשלוח דירוג יש לעדכן מספר נייד ישראלי תקין'),
      profile.status === 'approved' && onAccessCode && h('button', {
        type: 'button', className: 'yfp-action yfp-code', onClick: () => onAccessCode()
      }, icon('key'), 'יצירת קוד כניסה לשחקן'));
  }

  function Attendance({ history }) {
    const count = state => history.filter(game => game.state === state).length;
    const present = count('present'), absent = count('absent'), cancelled = count('cancelled');
    const marked = present + absent;
    const rate = (label, number, total) => h('div', { className: 'yfp-ratio' },
      h('div', { className: 'yfp-row' }, h('span', null, label),
        h('bdi', { dir: 'ltr' }, total ? Math.round(number / total * 100) + '%' : '—')),
      h('p', { className: 'yfp-info' }, total ? number + ' מתוך ' + total : 'אין נתונים'));
    const item = (value, label) => h('div', null, h('strong', null, value), h('span', null, label));
    return h('section', { className: 'yfp-card yfp-attendance' }, h('h3', null, 'נוכחות במשחקים'),
      h('div', { className: 'yfp-counts' }, item(present, 'הגיע'), item(absent, 'לא הגיע'), item(cancelled, 'ביטל')),
      h('div', { className: 'yfp-rates' },
        rate('נוכחות', present, marked), rate('ביטולים', cancelled, marked + cancelled)),
      h('p', { className: 'yfp-note' }, 'אחוז הנוכחות מחושב רק למשחקים שבהם סומנה נוכחות.'));
  }

  function Progress({ profile, isAdmin, onRate }) {
    const { rated_count: count, peer_count: total } = profile;
    if (!total || profile.status !== 'approved') return null;
    return h('section', { className: 'yfp-card yfp-progress' },
      h('div', null, h('h3', null, isAdmin ? 'דירוגים שנתן' : 'דירוג שחקנים'),
        h('p', { className: 'yfp-info' }, isAdmin ? 'דירג ' : 'דירגת ', count + ' מתוך ' + total + ' שחקנים'),
        h('progress', { max: total, value: count, 'aria-label': 'התקדמות בדירוג שחקנים' })),
      !isAdmin && onRate && h('button', { type: 'button', className: 'yfp-action yfp-accent', onClick: () => onRate() },
        count === total ? 'עדכון דירוגים' : 'לדירוג שחקנים', icon('open')));
  }

  function Game({ game, onGame, next }) {
    const { game_date, start_time, end_time, state, place, team, field, started } = game;
    const bench = state === 'waiting' || (state === 'registered' && place > 0);
    const unmarked = started && state === 'registered' && !bench;
    const label = bench ? 'בהמתנה' + (place ? ' · מקום ' + place : '') :
      states[state] || (started ? 'לא סומנה נוכחות' : 'בסגל');
    const time = [start_time, end_time].filter(Boolean).map(t => t.slice(0, 5)).join('–');
    return h(onGame ? 'button' : 'div', {
      ...(onGame && { type: 'button', onClick: () => onGame(game.game_id) }),
      className: next ? 'yfp-game yfp-card yfp-next' : 'yfp-game' },
      h('span', { className: 'yfp-game-body' },
        next && h('span', { className: 'yfp-kicker' }, icon('calendar'), 'המשחק הבא'),
        h('span', { className: 'yfp-time' }, h('strong', null, matchDate.format(new Date(game_date + 'T12:00:00Z'))),
          time && h('bdi', { dir: 'ltr' }, time)),
        h('span', { className: 'yfp-game-info' },
          h('span', { className: 'yfp-status', 'data-state': bench ? 'waiting' : unmarked ? 'unmarked' : state }, label),
          team && h('bdi', null, team), field && h('bdi', null, field))),
      onGame && icon('open'));
  }

  function Games({ title, games, onGame }) {
    const [expanded, setExpanded] = useState(false);
    return h('section', { className: 'yfp-card yfp-games' },
      h('h3', null, title, ' ', h('span', { className: 'yfp-info' }, '(' + games.length + ')')),
      games.length ? h('ul', null, (expanded ? games : games.slice(0, 5)).map(game =>
        h('li', { key: game.game_id }, h(Game, { game, onGame }))))
        : h('p', { className: 'yfp-info' }, 'אין עדיין משחקים קודמים'),
      games.length > 5 && h('button', { type: 'button', className: 'yfp-action yfp-more',
        'aria-expanded': expanded, onClick: () => setExpanded(!expanded) },
      expanded ? 'הצגת פחות משחקים' : 'הצגת כל המשחקים (' + games.length + ')'));
  }

  function Profile(props) {
    const { profile, isAdmin, onBack, onGame } = props;
    const [editing, setEditing] = useState(false);
    const edit = useRef(null);
    const wasEditing = useRef(false);
    window.React.useLayoutEffect(() => {
      if (!editing && wasEditing.current) edit.current?.focus();
      wasEditing.current = editing;
    }, [editing]);
    const history = profile.history || [];
    const games = history.slice().sort((a, b) => (a.game_date + a.start_time).localeCompare(b.game_date + b.start_time));
    const upcoming = games.filter(game => !game.started);
    const past = games.filter(game => game.started).reverse();
    const next = upcoming.find(game => game.state === 'registered' || game.state === 'waiting');
    const others = upcoming.filter(game => game !== next);
    return h('section', { className: 'yfp-profile', dir: 'rtl', 'aria-label': isAdmin ? 'כרטיס שחקן' : 'הפרופיל שלי' },
      editing ? h(Editor, { ...props, onClose: () => setEditing(false) }) : h(window.React.Fragment, null,
        h('div', { className: 'yfp-row yfp-toolbar' },
          h('button', { type: 'button', className: 'yfp-action', onClick: () => onBack() }, icon('back'), 'חזרה'),
          h('button', { type: 'button', ref: edit, className: 'yfp-action yfp-accent',
            onClick: () => setEditing(true) }, icon('edit'), 'עריכת פרופיל')),
        h(Identity, { profile, isAdmin }),
        isAdmin && h(ManagerActions, { profile, onAccessCode: props.onAccessCode }),
        next ? h(Game, { game: next, next: true, onGame })
          : h('p', { className: 'yfp-card yfp-empty' }, icon('calendar'), 'אין הרשמה למשחק קרוב'),
        h(Attendance, { history }),
        h(Progress, { profile, isAdmin, onRate: props.onRate }),
        others.length > 0 && h(Games, { title: next ? 'משחקים קרובים נוספים' : 'משחקים קרובים', games: others, onGame }),
        h(Games, { title: 'משחקים קודמים', games: past, onGame })));
  }

  // A different player or permission level must start with a fresh editor.
  window.LeaguePlayerProfile = props => h(Profile, { ...props, isAdmin: props.isAdmin === true,
    key: props.profile.id + ':' + (props.isAdmin === true) });
})();
