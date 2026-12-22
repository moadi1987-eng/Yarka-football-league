// A player confirms a particular promotion, never a spot from an old notification.
// The private manager query is the only place this panel receives other players' phones.
(() => {
  'use strict';
  const { createElement: h, Fragment, useCallback, useEffect, useRef, useState } = window.React;

  async function rpc(db, name, args) {
    let timeout;
    try {
      const { data, error } = await Promise.race([db.rpc(name, args),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('timeout')), 15000); })]);
      if (error) throw error;
      return data;
    } finally {
      clearTimeout(timeout);
    }
  }

  // Panels are keyed by game and player/roster. A browser permission prompt
  // can trigger focus events during a write, so ignore reads until it settles.
  function usePanel(read, poll = false) {
    const [view, setView] = useState({});
    const version = useRef(0);
    const saving = useRef(false);
    const refresh = useCallback(async () => {
      if (saving.current || document.hidden) return;
      const ticket = ++version.current;
      try {
        const data = await read();
        if (ticket === version.current) setView({ data });
      } catch {
        if (ticket === version.current) setView({ failed: true });
      }
    }, [read]);

    useEffect(() => {
      refresh();
      window.addEventListener('focus', refresh);
      window.addEventListener('online', refresh);
      document.addEventListener('visibilitychange', refresh);
      const timer = poll && setInterval(refresh, 30000);
      return () => {
        version.current++;
        window.removeEventListener('focus', refresh);
        window.removeEventListener('online', refresh);
        document.removeEventListener('visibilitychange', refresh);
        if (timer) clearInterval(timer);
      };
    }, [refresh, poll]);

    async function write(save) {
      if (saving.current) return false;
      saving.current = true;
      const ticket = ++version.current;
      setView({ data: view.data, busy: true });
      try {
        const data = await save();
        if (ticket !== version.current) return false;
        setView({ data });
        return true;
      } catch (error) {
        // A timeout can mean the answer arrived. Read before offering another write.
        if (ticket === version.current) setView({ failed: true, uncertain: true,
          checkedIn: error?.message === 'כבר סומנה נוכחות. יש לפנות למנהל' });
        return false;
      } finally {
        saving.current = false;
      }
    }
    return { ...view, refresh, write };
  }

  function retry(panel, message) {
    return h('div', { className: 'yfb-retry', role: 'alert' }, message,
      h('button', { type: 'button', className: 'yfm-btn', onClick: panel.refresh }, 'בדיקה חוזרת'));
  }

  const hints = {
    off: 'כשתיכנסו לסגל, תקבלו התראה במכשיר הזה עם קישור לאישור הגעה.',
    on: 'ההתראה פעילה במכשיר הזה למשחק הזה. כשתיכנסו לסגל, תתבקשו לאשר הגעה.',
    denied: 'ההתראות חסומות. אפשר לאפשר אותן בהגדרות האתר בדפדפן.',
    unsupported: 'הדפדפן הזה לא תומך בהתראות. אפשר לחזור לעמוד המשחק כדי לבדוק אם נכנסתם לסגל.',
    install: 'לקבלת התראה באייפון או באייפד, פתחו את האתר ב־Safari ובחרו ״שיתוף״ ואז ״הוספה למסך הבית״. פתחו את המשחק מהסמל החדש.'
  };

  function BenchNotice({ db, game, phone }) {
    const read = useCallback(async () => {
      const state = await window.LeaguePush.benchStatus(db, game.id, phone);
      if (!hints[state]) throw Error('Unavailable');
      return state;
    }, [db, game.id, phone]);
    const panel = usePanel(read);
    const state = panel.data;
    function toggle() {
      panel.write(async () => {
        const next = await window.LeaguePush.toggleBench(db, game.id, phone, state);
        if (!hints[next]) throw Error('Unavailable');
        return next;
      });
    }
    if (panel.failed) return retry(panel, panel.uncertain ?
      'לא הצלחנו לוודא שהשינוי בהתראה נשמר.' : 'בדיקת מצב ההתראה נכשלה.');
    return h('div', { className: 'yfm-reminder yfb-notice' },
      (state === 'on' || state === 'off') && h('button', {
        type: 'button', onClick: toggle, disabled: panel.busy, 'data-enabled': state === 'on'
      }, h('svg', { width: 19, height: 19, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M12 2v2M10 21a2.4 2.4 0 0 0 4 0M18 10a6 6 0 0 0-12 0c0 4-1 5-3 7h18c-2-2-3-3-3-7' })),
      panel.busy ? 'מעדכן…' : state === 'on' ? 'ביטול ההתראה' : 'עדכנו אותי כשיתפנה מקום'),
      h('p', { role: 'status' }, hints[state] || 'בודק את מצב ההתראה…'));
  }

  function PlayerPromotion({ db, game, phone, onRefresh, started, children }) {
    const read = useCallback(async () => {
      const row = await rpc(db, 'league_my_promotion', { p_game: game.id, p_phone: phone });
      if (row !== null && (!row?.id || typeof row.confirmed !== 'boolean')) throw Error('Invalid promotion');
      return row;
    }, [db, game.id, phone]);
    const panel = usePanel(read);
    const row = panel.data;
    async function answer(accept) {
      if (!accept && !window.confirm('לוותר על המקום במשחק? ההרשמה שלך תבוטל והמקום יתפנה.')) return;
      const saved = await panel.write(async () => {
        const ok = await rpc(db, 'league_answer_promotion', {
          p_game: game.id, p_phone: phone, p_promotion: row.id, p_accept: accept
        });
        if (ok !== true) throw Error('Stale promotion');
        return accept ? { ...row, confirmed: true } : { declined: true };
      });
      if (saved) onRefresh(accept);
    }
    if (panel.checkedIn) return retry(panel, 'המנהל כבר סימן שהגעת. לביטול יש לפנות אליו.');
    if (panel.failed) return h(Fragment, null, children, retry(panel, panel.uncertain ?
      'לא הצלחנו לוודא שהתשובה נשמרה. ייתכן שהסגל השתנה.' : 'לא הצלחנו לבדוק אם נדרש אישור הגעה.'));
    if (!row) return children || null;
    if (row.declined) return h('p', { className: 'yfb-done', role: 'status' }, 'המקום התפנה וההרשמה שלך בוטלה.');
    if (row.confirmed) return h(Fragment, null, children,
      h('p', { className: 'yfb-done', role: 'status' }, '✓ אישרת הגעה אחרי הכניסה מהספסל'));
    return h('section', { className: 'yfb-panel yfb-offer', 'aria-label': 'אישור הגעה מהספסל' },
      h('strong', { role: 'status' }, '⚽ התפנה מקום ונכנסת לסגל!'),
      h('p', null, started ? 'המשחק כבר התחיל. אפשר להגיע עכשיו?' : 'אפשר להגיע למשחק? נא לאשר הגעה או לפנות את המקום לבא בתור.'),
      h('div', { className: 'yfm-row' },
        h('button', { type: 'button', className: 'yfm-btn yfm-primary', disabled: panel.busy,
          onClick: () => answer(true) }, panel.busy ? 'שומר…' : 'אישור הגעה'),
        h('button', { type: 'button', className: 'yfm-btn yfm-danger', disabled: panel.busy,
          onClick: () => answer(false) }, 'ויתור על המקום')));
  }

  window.LeagueBenchPlayer = function LeagueBenchPlayer(props) {
    const { game, phone, place, children } = props;
    const key = game.id + ':' + phone;
    return place > 0 ? h(Fragment, null, children,
      window.LeaguePush?.benchStatus && h(BenchNotice, { ...props, key })) :
      h(PlayerPromotion, { ...props, key });
  };

  function whatsapp(game, row, test = false) {
    const digits = (row.phone || '').replace(/[\s()-]/g, '');
    const mobile = /^(?:0|\+?972)?(5\d{8})$/.exec(digits);
    if (!test && !mobile) return null;
    const day = window.LeagueTime.day(game.game_date);
    const date = game.game_date.split('-').slice(1).reverse().join('/');
    const details = [
      '📅 ' + (day === 'שבת' ? day : 'יום ' + day) + ' · ' + date,
      '⏰ ' + (game.end_time ? 'מ־' + game.start_time.slice(0, 5) + ' עד ' + game.end_time.slice(0, 5)
        : 'בשעה ' + game.start_time.slice(0, 5)) + ' (שעון ישראל)',
      game.field?.trim() && '🏟️ ' + game.field.trim()
    ].filter(Boolean);
    const text = [test ? '⚽ *ירכא ליג · בדיקה בלבד*' : '⚽ *ירכא ליג*', '', 'היי ' + row.full_name.trim() + ' 👋',
      test ? 'בדיקה של כניסה מהספסל לסגל. אין שינוי בהרכב המשחק.' : 'התפנה מקום ונכנסת לסגל המשחק!',
      '', ...details, '', ...(test ? ['אין צורך לאשר הגעה.'] : [
        '👇 נא לאשר הגעה או לוותר על המקום בקישור',
        window.location.origin + '/?game=' + encodeURIComponent(game.id)])].join('\n');
    const recipient = test ? '' : 'phone=972' + mobile[1] + '&';
    return 'https://api.whatsapp.com/send/?' + recipient + 'text=' + encodeURIComponent(text);
  }

  window.LeagueBenchTest = function LeagueBenchTest({ game }) {
    return h('section', { className: 'yfm-card yfb-panel yfb-test', dir: 'rtl' },
      h('h3', null, '⚽ בדיקת החלפה מהספסל'),
      h('p', null, 'בדוגמה הזו דני ביטל ואורי עלה מהספסל. הסגל האמיתי נשאר כפי שהיה.'),
      h('p', { className: 'yfm-note' }, 'הכפתור יפתח טיוטה בלי נמען. אפשר לבחור את הצ׳אט שלך כדי לנסות את השליחה.'),
      h('a', { className: 'yfm-btn yfm-whatsapp', target: '_blank', rel: 'noopener noreferrer',
        href: whatsapp(game, { full_name: 'אורי' }, true) }, 'הודעת בדיקה בוואטסאפ'));
  };

  function ManagerPromotions({ db, game, fromAlert }) {
    const read = useCallback(async () => {
      const rows = await rpc(db, 'admin_game_promotions', { p_game: game.id });
      if (!Array.isArray(rows)) throw Error('Invalid promotions');
      return rows.slice().sort((a, b) => Number(a.confirmed) - Number(b.confirmed));
    }, [db, game.id]);
    const panel = usePanel(read, true);
    if (panel.failed) return retry(panel, 'טעינת אישורי ההגעה מהספסל נכשלה.');
    const rows = panel.data;
    if (!rows?.length) return fromAlert ? h('p', { className: 'yfb-done', role: 'status' },
      rows ? 'אין כרגע שחקנים שנכנסו מהספסל בסגל המשחק.' : 'בודק אישורי הגעה…') : null;
    const pending = rows.filter(row => !row.confirmed).length;
    return h('section', { className: 'yfb-panel', 'aria-label': 'אישורי הגעה מהספסל' },
      h('div', { className: 'yfb-head' },
        h('h4', null, 'נכנסו מהספסל'),
        h('span', { role: 'status', 'data-pending': !!pending },
          pending === 0 ? 'כולם אישרו הגעה' : pending === 1 ? 'ממתינים לאישור אחד' : 'ממתינים ל־' + pending + ' אישורים')),
      h('ul', null, rows.map(row => {
        const link = !row.confirmed && whatsapp(game, row);
        return h('li', { key: row.id },
          h('div', null, h('strong', null, h('bdi', null, row.full_name)),
            h('span', { 'data-pending': !row.confirmed }, row.confirmed ? '✓ אישר הגעה' : 'טרם אישר הגעה')),
          link ? h('a', { className: 'yfm-btn yfm-whatsapp', href: link, target: '_blank', rel: 'noopener noreferrer',
            'aria-label': 'שליחת הודעה בוואטסאפ אל ' + row.full_name }, 'הודעה בוואטסאפ')
            : !row.confirmed && h('p', { className: 'yfm-note' }, 'יש לעדכן מספר נייד ישראלי תקין בכרטיס השחקן.'));
      })));
  }

  window.LeagueBenchManager = function LeagueBenchManager(props) {
    const { game, roster, fromAlert } = props;
    if (!roster.length && !fromAlert) return null;
    const key = game.id + ':' + roster.map(p => p.id).join(',');
    return h(ManagerPromotions, { ...props, key });
  };
})();
