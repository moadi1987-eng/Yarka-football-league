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
    teammates: 'M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M8.5 3a4 4 0 1 0 0 8 4 4 0 1 0 0-8M16 3.5a4 4 0 0 1 0 7M18 14a5 5 0 0 1 4 5v2',
    camera: 'M3 7h4l2-3h6l2 3h4v13H3ZM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
    calendar: 'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4M8 15h3',
    message: 'M4 17a9 9 0 1 1 3 3l-5 1ZM8 8q1 6 8 8l1-2-3-1-1 1m-5-6 2-1 1 3-1 1',
    goals: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 8l4 3-1.5 4.5h-5L8 11zM12 8V4l3-1M8 11 4 9 2 12m7.5 3.5-2.5 3 .5 2m7-5.5 2.5 3-.5 2M16 11l4-2 2 3',
    assists: 'M8 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM11 17h2a4 4 0 0 0 4-4V4m-5 5 5-5 5 5',
    saves: 'M6 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v6-4a1.5 1.5 0 0 1 3 0v7l2-2a1.5 1.5 0 0 1 2 2l-6 7H8l-2-5z',
    wins: 'M6 3h12v5a6 6 0 0 1-12 0zM6 5H2q0 7 5 7m11-7h4q0 7-5 7m-5 2v6m-4 1h8'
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
          h('h2', null, h('bdi', null, full_name), window.LeagueCaptain?.player(profile.id)),
          h('p', { className: 'yfp-contact' }, h('bdi', { dir: 'ltr' }, phone),
            date && Number.isFinite(date.getTime()) && h('span', null, 'בליגה מ־', h('bdi', { dir: 'ltr' }, joined.format(date)))))),
      h('dl', { className: 'yfp-facts' }, item('גיל', age ?? '—'), item('רגל חזקה', feet[strong_foot] || '—'),
        item('עמדה מועדפת', roles[role] || '—')));
  }

  function Teammates({ onPreferences, onPreferenceMatch }) {
    const id = useId();
    const [open, setOpen] = useState(false);
    const [data, setData] = useState(null);
    const [selected, setSelected] = useState([]);
    const [search, setSearch] = useState('');
    const [match, setMatch] = useState(null);
    const matchRequest = useRef(0);
    const [status, setStatus] = useState('');
    const [error, setError] = useState('');
    const pending = useRef(false);
    const busy = status === 'loading' || status === 'saving';
    const changed = data && (selected.length !== data.selected.length ||
      selected.some(key => !data.selected.includes(key)));

    // Switching lists changes what is visible, never the pending selection.
    async function showList(forMatch, refresh = false) {
      const seq = ++matchRequest.current;
      if (!refresh) setSearch('');
      if (!forMatch) { setMatch(null); return; }
      setMatch({ loading: true });
      try {
        const game = await onPreferenceMatch();
        if (seq !== matchRequest.current) return;
        setMatch({ game });
        // A new player may have been approved while the picker was open.
        if (game) setData(current => {
          if (!current) return current;
          const known = new Set(current.choices.map(p => p.id));
          const added = game.players.filter(p => !known.has(p.id)).map(({ id, full_name }) => ({ id, full_name }));
          return added.length ? { ...current, choices: current.choices.concat(added) } : current;
        });
      } catch (err) {
        if (seq !== matchRequest.current) return;
        if (err?.code === '42501') {
          setData(null);
          setMatch(null);
          setError('יש להיכנס שוב לפרופיל עם מספר הטלפון הרשום.');
        } else setMatch({ failed: true });
      }
    }

    async function request(save) {
      if (pending.current || (save && !changed)) return;
      pending.current = true;
      setStatus(save ? 'saving' : 'loading');
      setError('');
      try {
        const result = save ? await onPreferences(selected, data.selected) : await onPreferences();
        setData(result);
        setSelected(result.selected);
        setSearch('');
        setStatus(save ? 'saved' : '');
        if (match && save) showList(true, true);
      } catch (err) {
        setStatus('');
        if (['40001', '22023', '42501'].includes(err?.code)) {
          setData(null);
          showList(false);
        }
        setError(err?.code === '40001' ? 'הבחירה השתנתה בינתיים. טענו את הרשימה העדכנית לפני עריכה נוספת.'
          : err?.code === '22023' ? 'רשימת השחקנים השתנתה. טענו אותה ובחרו שוב.'
          : err?.code === '42501' ? 'יש להיכנס שוב לפרופיל עם מספר הטלפון הרשום.'
          : save ? 'לא התקבל אישור לשמירה. נסו שוב.' : 'טעינת השחקנים נכשלה.');
      } finally {
        pending.current = false;
      }
    }
    function toggle() {
      if (pending.current) return;
      setOpen(!open);
      if (!open) request(false);
      else {
        showList(false);
        setData(null);
        setSelected([]);
        setError('');
        setStatus('');
      }
    }
    function change(keys) {
      if (keys.length > 3 || pending.current) return;
      setSelected(keys);
      setStatus('');
      setError('');
    }
    const term = search.trim().toLowerCase();
    const game = match?.game;
    const source = match ? game?.players : data?.choices;
    const choices = source?.filter(p => p.full_name.toLowerCase().includes(term));
    return h('section', { className: 'yfp-card yfp-teammates' },
      h('h3', null, h('button', { type: 'button', className: 'yfp-row', onClick: toggle,
        'aria-expanded': open, 'aria-controls': id, disabled: busy },
        h('span', null, icon('teammates'), 'שחקנים מועדפים'),
        h('span', { className: 'yfp-action yfp-accent' }, open ? (changed ? 'ביטול' : 'סגירה') : 'בחירה'))),
      h('p', { className: 'yfp-info' }, 'עם מי תרצה לשחק באותה קבוצה? אפשר לבחור עד שלושה שחקנים.'),
      h('div', { id, hidden: !open },
        h('p', { className: 'yfp-note' }, 'ההעדפות נשקלות רק בין חלוקות מאוזנות באותה מידה. הן לא משפיעות על הדירוג ולא מבטיחות שיבוץ יחד.'),
        status === 'loading' && h('p', { role: 'status' }, 'טוען שחקנים…'),
        error && h('p', { className: 'yfp-error', role: 'alert' }, error),
        error && !data && h('button', { type: 'button', className: 'yfp-action yfp-accent',
          onClick: () => request(false) }, 'טעינה מחדש'),
        data && (data.choices.length === 0 ? h('p', { className: 'yfp-info' }, 'אין כרגע שחקנים נוספים לבחירה.')
          : h('fieldset', { disabled: busy, className: 'yfp-picks' },
            onPreferenceMatch && h('div', { className: 'yfp-pick-scope', role: 'group', 'aria-label': 'רשימת שחקנים' },
              h('button', { type: 'button', className: 'yfp-action', 'aria-pressed': !match,
                onClick: () => match && showList(false) }, 'כל שחקני הליגה'),
              h('button', { type: 'button', className: 'yfp-action', 'aria-pressed': !!match,
                onClick: () => !match && showList(true) }, 'נרשמו למשחק הקרוב')),
            match && h('div', { className: 'yfp-pick-match', 'aria-live': 'polite' },
              match.loading ? h('span', null, 'טוען את רשימת הנרשמים…')
                : match.failed ? h('span', { role: 'alert' }, 'טעינת הנרשמים נכשלה.')
                : !game ? h('span', null, 'אין כרגע משחק קרוב בלוח.')
                : h('div', null, h('span', null, game.registered ? 'המשחק הקרוב שלך' : 'המשחק הקרוב בליגה · טרם נרשמת'),
                  h('b', null, matchDate.format(new Date(game.game_date + 'T12:00:00Z')), ' · ',
                    h('bdi', { dir: 'ltr' }, game.start_time.slice(0,5)))),
              !match.loading && h('button', { type: 'button', className: 'yfp-action',
                onClick: () => showList(true, true) }, match.failed ? 'נסו שוב' : 'רענון')),
            h('div', { className: 'yfp-row' },
              h('strong', { 'aria-live': 'polite' }, 'נבחרו ', selected.length, ' מתוך 3'),
              h('button', { type: 'button', className: 'yfp-action', disabled: selected.length === 0,
                onClick: () => change([]) }, 'ניקוי הבחירה')),
            selected.length > 0 && h('div', { className: 'yfp-picked' }, data.choices.filter(p => selected.includes(p.id)).map(p =>
              h('button', { type: 'button', key: p.id, className: 'yfp-action yfp-accent',
                'aria-label': 'הסרת ' + p.full_name, onClick: () => change(selected.filter(key => key !== p.id)) },
                h('bdi', null, p.full_name, window.LeagueCaptain?.player(p.id)), '×'))),
            !!source?.length && h('input', { type: 'search', value: search, className: 'league-profile-input', autoComplete: 'off',
              'aria-label': 'חיפוש שחקן לפי שם', placeholder: 'חיפוש שחקן לפי שם', onChange: e => setSearch(e.target.value) }),
            choices && h('div', { className: 'yfp-pick-list' }, choices.length ? choices.map(p => {
              const picked = selected.includes(p.id);
              return h('button', { key: p.id, type: 'button', className: 'yfp-action', 'aria-pressed': picked,
                disabled: !picked && selected.length >= 3,
                onClick: () => change(picked ? selected.filter(key => key !== p.id) : [...selected, p.id]) },
                h('bdi', null, p.full_name, window.LeagueCaptain?.player(p.id)), match && p.bench && h('small', null, 'בספסל'),
                h('span', { 'aria-hidden': true }, picked ? '✓' : '+'));
            }) : h('p', { className: 'yfp-info' }, source.length ? 'לא נמצאו שחקנים בשם הזה.'
              : game?.registered ? 'עדיין לא נרשמו שחקנים נוספים למשחק.' : 'עדיין לא נרשמו שחקנים למשחק.')),
            h('button', { type: 'button', className: 'yfp-action yfp-pick-save', disabled: !changed,
              onClick: () => request(true) }, status === 'saving' ? 'שומר…' : 'שמירת העדפות'),
            status === 'saved' && h('p', { role: 'status' }, 'ההעדפות נשמרו')))));
  }

  function ManagerRating({ profile }) {
    const { rating, ratings_count, phone } = profile;
    const rated = ratings_count > 0 && Number(rating) >= 1 && Number(rating) <= 5;
    const average = rated && window.LeagueBalance.formatRating(rating);
    // Never fall back to an unaddressed share sheet for a private score.
    const mobile = /^0(5\d{8})$/.exec(localPhone(phone));
    const draft = average && mobile && 'https://api.whatsapp.com/send/?phone=972' + mobile[1] +
      '&text=' + encodeURIComponent('היי! הדירוג המשוקלל שלך בירכא ליג הוא ' + average + ' מתוך 5 ⭐');
    const label = 'שליחת הדירוג בוואטסאפ אישי';
    return h('section', { className: 'yfp-card yfp-manager' },
      h('div', { className: 'yfp-row' },
        h('div', null, h('h3', null, 'דירוג משוקלל'), h('p', { className: 'yfp-info' },
          rated ? ratings_count === 1 ? 'דירוג אחד' : ratings_count + ' דירוגים' : 'עדיין אין דירוגים')),
        h('strong', { className: 'yfp-average', dir: 'ltr' }, rated ? average + ' ★' : '—')),
      draft ? h('a', { className: 'yfp-action yfp-share', href: draft, target: '_blank', rel: 'noopener noreferrer' },
        icon('message'), label)
        : h('button', { type: 'button', disabled: true, className: 'yfp-action yfp-share' }, icon('message'), label),
      rated && !mobile && h('p', { className: 'yfp-error' }, 'כדי לשלוח דירוג יש לעדכן מספר נייד ישראלי תקין'));
  }

  // The profile RPC supplies one outcome per game. Rejoining clears a withdrawal.
  // Waiting-list exits and unmarked games must not become no-shows.
  function reliabilityOutcome(game) {
    if (!game.started || game.cancelled || game.series_paused) return false;
    if (game.state !== 'present' && (game.place > 0 || !['absent','cancelled'].includes(game.state))) return false;
    const server = Date.parse(game.report_server_now);
    const end = window.LeagueTime?.ends?.(game) ?? Date.parse(game.report_closes_at) - 86400000;
    return (Number.isFinite(server) ? server : Date.now()) >= end;
  }

  function Attendance({ history, isAdmin, onGame }) {
    const outcomes = isAdmin ? history.filter(reliabilityOutcome) : history;
    const count = state => outcomes.filter(game => game.state === state).length;
    const present = count('present'), absent = count('absent'), cancelled = count('cancelled');
    const marked = present + absent;
    const item = (value, label) => h('div', null, h('strong', null, value), h('span', null, label));
    if (isAdmin) {
      const incidents = outcomes.filter(game => game.state !== 'present');
      return h('section', { className: 'yfp-card yfp-attendance yfp-reliability', 'aria-label': 'מדד אמינות' },
        h('div', { className: 'yfp-row' },
          h('div', null, h('h3', null, 'מדד אמינות'), h('p', { className: 'yfp-info' }, 'למנהל בלבד')),
          h('strong', { className: 'yfp-reliability-score', dir:'ltr' },
            marked ? Math.round(present / marked * 100) + '%' : '—')),
        h('p', { className: 'yfp-note' }, marked
          ? 'הגיע ל־' + present + ' מתוך ' + marked + ' משחקים שהסתיימו וסומנה בהם נוכחות.'
          : 'אין עדיין משחקים שהסתיימו וסומנה בהם נוכחות.'),
        h('div', { className: 'yfp-counts' },
          item(present,'הגיע'), item(absent,'לא הגיע'), item(cancelled,'ביטולים והסרות מהסגל')),
        h('p', { className: 'yfp-note' }, 'ביטולים והסרות נספרים בנפרד. המתנה על הספסל אינה נספרת. המדד אינו משפיע על הדירוג או על החלוקה.'),
        incidents.length > 0 && h('details', { className: 'yfp-bonus' },
          h('summary', null, 'פירוט היעדרויות וביטולים (' + incidents.length + ')'),
          cancelled > 0 && h('p', { className: 'yfp-info' },
            'ביטול או הסרה מהסגל ב־', cancelled, ' מתוך ', marked + cancelled, ' משחקים עם תוצאה ידועה (',
            h('bdi', { dir:'ltr' }, Math.round(cancelled / (marked + cancelled) * 100) + '%'), ').'),
          h('ul', null, incidents.map(game => h('li', { key:game.game_id }, h(Game, { game, onGame, isAdmin }))))));
    }
    const rate = (label, number, total) => h('div', { className: 'yfp-ratio' },
      h('div', { className: 'yfp-row' }, h('span', null, label),
        h('bdi', { dir: 'ltr' }, total ? Math.round(number / total * 100) + '%' : '—')),
      h('p', { className: 'yfp-info' }, total ? number + ' מתוך ' + total : 'אין נתונים'));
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

  const metrics = [
    ['goals', 'שערים', 'שער'], ['assists', 'בישולים', 'בישול'],
    ['saves', 'הצלות', 'הצלה'], ['wins', 'ניצחונות', 'ניצחון']
  ];

  function Metrics({ stats, totals }) {
    return h('dl', { className: 'yfp-metrics' }, metrics.map(([key, label]) =>
      h('div', { key }, h('dt', null, totals && icon(key), label),
        h('dd', null, stats?.[key] ?? '—'))));
  }

  const reportTime = new Intl.DateTimeFormat('he-IL', {
    timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });

  // One clock per profile. Follow the server's time even on a phone set to
  // the wrong date, and wake at the next boundary instead of polling each row.
  function useReportWindows(games, isAdmin) {
    const snapshot = games.find(game => game.report_server_now)?.report_server_now;
    const offset = window.React.useMemo(() => Date.parse(snapshot) - Date.now() || 0, [snapshot]);
    const [tick, setTick] = useState(0);
    const now = Date.now() + offset;
    let next = Infinity;
    const windows = new Map();
    for (const game of games) {
      const present = game.state === 'present';
      const participant = game.state === 'registered' || game.state === 'waiting';
      if (!present && (isAdmin || !participant || !game.can_report)) continue;
      const opens = Date.parse(game.report_opens_at), closes = Date.parse(game.report_closes_at);
      if (isAdmin) {
        windows.set(game, { editable: true });
      } else if (Number.isFinite(opens) && Number.isFinite(closes)) {
        if (now < opens) {
          windows.set(game, { label: 'הדיווח ייפתח ב־', at: game.report_opens_at });
          next = Math.min(next, opens);
        } else if (now < closes && game.can_report === true) {
          windows.set(game, { editable: true, label: 'אפשר לדווח ולערוך עד ', at: game.report_closes_at });
          next = Math.min(next, closes);
        } else if (now >= closes) {
          windows.set(game, { label: 'הדיווח נסגר ב־', at: game.report_closes_at });
        } else if (present) {
          windows.set(game, { editable: false });
        }
      } else if (game.can_report === true) {
        windows.set(game, { editable: true });
      }
    }
    window.React.useEffect(() => {
      if (!Number.isFinite(next)) return;
      const refresh = () => setTick(value => value + 1);
      const timer = setTimeout(refresh, Math.min(2147483647, Math.max(0, next - Date.now() - offset)));
      document.addEventListener('visibilitychange', refresh);
      return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', refresh); };
    }, [next, offset, tick]);
    return windows;
  }

  // An approved team result belongs to everyone present. Personal stats
  // still come only from an approved report, never from a pending draft.
  function creditedStats({ state, report, team_wins }) {
    if (state !== 'present') return null;
    const personal = report?.approved ? report : null;
    return team_wins != null ? { ...personal, wins: team_wins } : personal;
  }

  function Totals({ games, isAdmin, historyId, windows }) {
    const credits = games.map(creditedStats).filter(Boolean);
    const personalCount = credits.filter(stats => stats.approved).length;
    const stats = {};
    for (const match of credits) {
      for (const [key] of metrics) {
        if (match[key] != null) stats[key] = (stats[key] ?? 0) + match[key];
      }
    }
    return h('section', { className: 'yfp-card yfp-totals' },
      h('div', { className: 'yfp-row' },
        h('div', null, h('h3', null, 'נתוני משחק מצטברים'),
          h('p', { className: 'yfp-info' }, credits.length
            ? 'משחקים בסיכום · ' + credits.length + ' | דיווחים אישיים שאושרו · ' + personalCount
            : 'אין עדיין נתונים מאושרים')),
        games.some(game => windows.get(game)?.editable) && h('button', { type: 'button', className: 'yfp-action yfp-accent',
          onClick: () => document.getElementById(historyId)?.focus() },
        isAdmin ? 'לדיווחים' : 'לדיווח', icon('open'))),
      h(Metrics, { stats, totals: true }),
      !isAdmin && h('p', { className: 'yfp-note' },
        'אפשר לדווח משריקת הפתיחה ועד 24 שעות מסיום המשחק, לפי שעון ישראל. נתונים אישיים ייכללו בסיכום ובדירוג אחרי אישור המנהל.'),
      h('details', { className: 'yfp-bonus' },
        h('summary', null, 'תוספת לדירוג · עד 0.10 כוכב'),
        h('p', { className: 'yfp-info' }, 'לכל מי שהגיע ושויך לקבוצה נספרים אותם ניצחונות, גם בלי דיווח אישי. משתמשים במספר הנמוך ביותר מבין הדיווחים המאושרים בקבוצה, אלא אם המנהל אישר לוח תוצאות מלא.'),
        h('p', { className: 'yfp-info' }, 'שחקן שכבר קיבל דירוג זכאי לתוספת. כל שער או בישול שווים 0.02, כל הצלה 0.005 וכל ניצחון 0.01.'),
        h('p', { className: 'yfp-info' }, 'בכל משחק התוספת מוגבלת ל־0.10. לדירוג המשוקלל מצטרף ממוצע התוספות מהמשחקים שבסיכום, עד לציון 5. טבלת הדירוגים לקבוצה כוללת רק את ציוני השחקנים.')));
  }

  function ReportForm({ game, onSaveReport, isAdmin, close }) {
    // Keep the revision that was opened even if a background refresh replaces the profile.
    const initial = useRef(game).current;
    const stale = initial.report?.revision !== game.report?.revision || initial.team_no !== game.team_no;
    const id = useId();
    const heading = useRef(null);
    window.React.useLayoutEffect(() => {
      // Move focus into the new controls without summoning a phone keyboard.
      heading.current?.focus({ preventScroll: true });
      heading.current?.closest('form')?.scrollIntoView({ block: 'nearest' });
    }, []);
    const [values, setValues] = useState(() => Object.fromEntries(metrics.map(([key]) =>
      [key, String(initial.report?.[key] ?? (key === 'wins' ? '' : 0))])));
    const unchanged = initial.report && (isAdmin ? initial.report.approved : game.state === 'present') &&
      metrics.every(([key]) => values[key] === String(initial.report[key]));
    const [error, setError] = useState(null);
    const [saving, setSaving] = useState(false);
    function change(key, value) {
      setValues(current => ({ ...current, [key]: value }));
      setError(null);
    }
    async function submit(event) {
      event.preventDefault();
      if (saving || stale || unchanged) return;
      const invalid = metrics.find(([key]) => !/^\d{1,2}$/.test(values[key]));
      if (invalid) {
        setError({ key: invalid[0], message: 'הזינו מספר שלם בין 0 ל־99 בשדה ' + invalid[1] });
        document.getElementById(id + invalid[0])?.focus();
        return;
      }
      setSaving(true);
      setError(null);
      try {
        const stats = Object.fromEntries(metrics.map(([key]) => [key, Number(values[key])]));
        if (await onSaveReport(initial, stats)) close();
        else setError({ message: 'שמירת הדיווח נכשלה. נסו שוב.' });
      } catch (err) {
        setError({ message: err.message || 'שמירת הדיווח נכשלה. נסו שוב.' });
      } finally {
        setSaving(false);
      }
    }
    const alert = !saving && stale ? 'הדיווח עודכן בינתיים. סגרו את הטופס ופתחו אותו שוב.' : error?.message;
    return h('form', { className: 'yfp-report-form', onSubmit: submit, noValidate: true,
      'aria-label': 'נתוני המשחק', onKeyDown: e => { if (e.key === 'Escape' && !saving) close(); } },
      h('fieldset', { disabled: saving || stale },
        h('legend', { ref: heading, tabIndex: -1 }, 'נתוני המשחק'),
        metrics.map(([key, label, unit]) => {
          const value = Number(values[key]);
          const invalid = error?.key === key;
          const step = by => h('button', { type: 'button', className: 'yfp-action',
            'aria-label': (by < 0 ? 'הפחתת ' : 'הוספת ') + unit,
            disabled: !Number.isInteger(value) || value + by < 0 || value + by > 99,
            onClick: () => change(key, String(value + by)) }, by < 0 ? '−' : '+');
          return h('div', { className: 'yfp-counter', key },
            h('label', { htmlFor: id + key }, icon(key), label),
            h('div', { className: 'yfp-stepper', dir: 'ltr' },
              step(-1),
              h('input', { id: id + key, inputMode: 'numeric', autoComplete: 'off', required: true,
                placeholder: key === 'wins' ? '—' : undefined,
                value: values[key], onFocus: e => e.target.select(), onChange: e => change(key, e.target.value),
                'aria-invalid': invalid, 'aria-describedby': invalid ? id + 'error' : undefined }),
              step(1)));
        })),
      h('p', { className: 'yfp-info' }, 'דווחו על מספר הניצחונות של הקבוצה כולה, כולל ניצחונות בפנדלים. אם לא ניצחה, הזינו 0. בעיטות הכרעה אינן נספרות כשערים, בישולים או הצלות.'),
      h('p', { className: 'yfp-info' }, isAdmin ? 'השמירה מאשרת את נתוני המשחק.'
        : 'הנתונים ייכללו בסיכום אחרי אישור המנהל. כל עריכה דורשת אישור מחדש.'),
      alert && h('p', { id: id + 'error', className: 'yfp-error', role: 'alert' }, alert),
      h('div', { className: 'yfp-row' },
        h('button', { type: 'submit', disabled: saving || stale || unchanged, className: 'yfp-action yfp-report-save' },
          saving ? 'שומר…' : isAdmin ? 'אישור הדיווח' : 'שמירת דיווח'),
        h('button', { type: 'button', onClick: close, disabled: saving, className: 'yfp-action' }, 'ביטול')));
  }

  function GameReport({ game, isAdmin, onSaveReport, access, requested }) {
    const [open, setOpen] = useState(!!requested && !isAdmin && !game.report && !!access.editable);
    const trigger = useRef(null);
    const focus = useRef(false);
    window.React.useLayoutEffect(() => {
      if (!open && focus.current) trigger.current?.focus();
      focus.current = false;
    }, [open]);
    const { report } = game;
    const review = isAdmin && report && !report.approved;
    const needsTeam = isAdmin && game.team_no === null;
    const credited = creditedStats(game);
    const stats = credited ? { ...report, wins: credited.wins } : report;
    return h('div', { className: 'yfp-report' },
      access.at && h('p', { className: 'yfp-report-time', role: 'status', 'data-open': !!access.editable },
        access.label, h('time', { dateTime: access.at, dir: 'ltr' }, reportTime.format(new Date(access.at)))),
      !isAdmin && access.editable && game.state !== 'present' && h('p', { className: 'yfp-info yfp-report-checkin' },
        'דווחו רק אם שיחקתם. שמירת הדיווח תסמן נוכחות אוטומטית.'),
      needsTeam && h('p', { className: 'yfp-info' }, 'לפני האישור יש לבחור קבוצה במסך ״דיווחי משחק לאישור״.'),
      open && access.editable && !needsTeam ? h(ReportForm, { game, isAdmin, onSaveReport, close: () => { focus.current = true; setOpen(false); } })
        : h(window.React.Fragment, null,
          stats && h(Metrics, { stats }),
          !report?.approved && credited && h('p', { className: 'yfp-info' },
            'ניצחונות הקבוצה נספרו אוטומטית גם בלי דיווח אישי מאושר.'),
          report && stats.wins !== report.wins && h('p', { className: 'yfp-info' },
            'מספר הניצחונות בדיווח המקורי הוא ', report.wins, '. לקבוצה נספרו ', stats.wins, ' לפי הנתונים שאושרו.'),
          h('div', { className: 'yfp-row' },
            report && h('span', { className: 'yfp-status', 'data-state': report.approved ? 'present' : 'waiting' },
              report.approved ? 'דיווח מאושר' : 'ממתין לאישור'),
            onSaveReport && access.editable && !needsTeam && h('button', { ref: trigger, type: 'button', className: 'yfp-action yfp-accent yfp-report-edit',
              onClick: () => setOpen(true) }, icon('edit'),
              review ? 'בדיקת דיווח' : report ? 'עריכת דיווח' : 'דיווח נתוני משחק'))));
  }

  function Game({ game, onGame, next, isAdmin }) {
    const { game_date, start_time, end_time, state, place, team, field, started } = game;
    const bench = state === 'waiting' || (state === 'registered' && place > 0);
    const unmarked = started && state === 'registered' && !bench;
    const label = isAdmin && state === 'cancelled' ? (place > 0 ? 'יציאה מההמתנה' : 'ביטול או הסרה מהסגל') :
      bench ? 'בהמתנה' + (place ? ' · מקום ' + place : '') :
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

  function Games({ title, games, onGame, isAdmin, onSaveReport, historyId, windows, activeReports, reportGame }) {
    const [expanded,setExpanded] = window.LeagueResume ? window.LeagueResume.useState('profile.'+title,false) : useState(false);
    return h('section', { className: 'yfp-card yfp-games' + (activeReports ? ' yfp-open-reports' : '') },
      h('h3', historyId ? { id: historyId, tabIndex: -1 } : null, title, ' ', h('span', { className: 'yfp-info' }, '(' + games.length + ')')),
      games.length ? h('ul', null, (expanded ? games : games.slice(0, 5)).map(game =>
        h('li', { key: game.game_id }, h(Game, { game, onGame, isAdmin }),
          windows?.has(game) && h(GameReport, { game, isAdmin, onSaveReport, access: windows.get(game),
            requested: activeReports && game.game_id===reportGame }))))
        : h('p', { className: 'yfp-info' }, 'אין עדיין משחקים קודמים'),
      games.length > 5 && h('button', { type: 'button', className: 'yfp-action yfp-more',
        'aria-expanded': expanded, onClick: () => setExpanded(!expanded) },
      expanded ? 'הצגת פחות משחקים' : 'הצגת כל המשחקים (' + games.length + ')'));
  }

  function Profile(props) {
    const { profile, isAdmin, onBack, onGame, onSaveReport } = props;
    const historyId = useId();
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
    const windows = useReportWindows(past, isAdmin);
    const open = !isAdmin && onSaveReport ? past.filter(game => windows.get(game)?.editable) : [];
    const requested = !isAdmin && props.reportGame && open.find(game => game.game_id===props.reportGame);
    if (requested) open.unshift(...open.splice(open.indexOf(requested),1));
    const archive = open.length ? past.filter(game => !windows.get(game)?.editable) : past;
    const next = upcoming.find(game => game.state === 'registered' || game.state === 'waiting');
    const others = upcoming.filter(game => game !== next);
    return h('section', { className: 'yfp-profile', dir: 'rtl', 'aria-label': isAdmin ? 'כרטיס שחקן' : 'הפרופיל שלי' },
      editing ? h(Editor, { ...props, onClose: () => setEditing(false) }) : h(window.React.Fragment, null,
        h('div', { className: 'yfp-row yfp-toolbar' },
          h('button', { type: 'button', className: 'yfp-action', onClick: () => onBack() }, icon('back'), 'חזרה'),
          h('button', { type: 'button', ref: edit, className: 'yfp-action yfp-accent',
            onClick: () => setEditing(true) }, icon('edit'), 'עריכת פרופיל')),
        h(Identity, { profile, isAdmin }),
        isAdmin && window.LeagueCaptain && h(window.LeagueCaptain.OwnerControl,{profile}),
        !isAdmin && props.reportGame && !requested && h('p',{className:'yfp-info',role:'status'},
          'המשחק מהתזכורת אינו פתוח לדיווח בפרופיל הזה. בדקו את מועד הסיום ואת השחקן שבחרתם.'),
        requested?.report && h('p',{className:'yfp-info',role:'status'},'הדיווח למשחק הזה כבר התקבל.'),
        open.length > 0 && h(Games, { title: 'פתוח לדיווח', activeReports: true, games: open,
          onGame, isAdmin, onSaveReport, historyId, windows, reportGame:props.reportGame }),
        !isAdmin && profile.status==='approved' && props.reportReminder,
        !isAdmin && profile.status === 'approved' && props.onPreferences && h(Teammates, {
          onPreferences: props.onPreferences, onPreferenceMatch: props.onPreferenceMatch }),
        isAdmin && h(ManagerRating, { profile }),
        next ? h(Game, { game: next, next: true, onGame })
          : h('p', { className: 'yfp-card yfp-empty' }, icon('calendar'), 'אין הרשמה למשחק קרוב'),
        (onSaveReport || windows.size > 0) && h(Totals, { games: past, isAdmin, historyId, windows }),
        h(Attendance, { history: isAdmin ? past : history, isAdmin, onGame }),
        h(Progress, { profile, isAdmin, onRate: props.onRate }),
        others.length > 0 && h(Games, { title: next ? 'משחקים קרובים נוספים' : 'משחקים קרובים', games: others, onGame, isAdmin }),
        h(Games, { title: 'משחקים קודמים', games: archive, onGame, isAdmin, onSaveReport,
          historyId: open.length ? undefined : historyId, windows })));
  }

  // A different player or permission level must start with a fresh editor.
  window.LeaguePlayerProfile = props => h(Profile, { ...props, isAdmin: props.isAdmin === true,
    key: props.profile.id + ':' + (props.isAdmin === true) });
})();
