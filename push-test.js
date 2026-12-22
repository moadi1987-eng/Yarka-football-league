// Mounted only in the signed-in manager's bell. Opening it checks the current
// subscription without changing permissions or sending a notification.
(() => {
  'use strict';
  const { createElement: h, useCallback, useEffect, useRef, useState } = window.React;
  const pending = new Set(['scheduled', 'sending', 'accepted']);
  const results = {
    scheduled: ['אפשר לסגור את האתר עכשיו', 'הישארו מחוברים לחשבון המנהל.'],
    sending: ['התראת הבדיקה נשלחת', 'אפשר לסגור את האתר עכשיו ולהישאר מחוברים לחשבון המנהל.'],
    accepted: ['שירות ההתראות קיבל את הבקשה', 'ממתינים לאישור מהדפדפן במכשיר הזה.'],
    shown: ['הדפדפן אישר את הצגת ההתראה', 'אם לא ראיתם אותה, בדקו את הגדרות ההתראות בטלפון.'],
    blocked: ['הדפדפן לא הצליח להציג את ההתראה', 'בדקו את הרשאות ההתראות באתר ובטלפון.'],
    expired: ['לא התקבל אישור מהדפדפן בזמן', 'בדקו את החיבור לאינטרנט ואת הרשאות ההתראות ונסו שוב.'],
    failed: ['שליחת הבדיקה נכשלה', 'בדקו את החיבור לאינטרנט והפעילו שוב את ההתראות במכשיר הזה.']
  };
  const issues = {
    denied: 'הדפדפן חוסם התראות מהאתר. אפשרו אותן בהגדרות האתר ונסו שוב.',
    off: 'כדי לקבל את התראת הבדיקה, אשרו את בקשת ההרשאה בדפדפן.',
    install: 'באייפון או באייפד, הוסיפו את האתר למסך הבית מתפריט השיתוף ב־Safari ופתחו אותו מהסמל החדש.',
    unsupported: 'הדפדפן הזה לא תומך בהתראות. באנדרואיד פתחו את האתר ישירות ב־Chrome.',
    worker: 'שירות ההתראות בדפדפן עדיין לא מוכן. רעננו את האתר ונסו שוב.',
    error: 'הפעלת ההתראות נכשלה. בדקו את החיבור לאינטרנט ונסו שוב.',
    schedule: 'לא הצלחנו לוודא שהבדיקה נקבעה. פתחו שוב את הפעמון לבדיקת המצב.',
    read: 'לא הצלחנו לבדוק את מצב ההתראה במכשיר הזה.'
  };

  const clock = new Intl.DateTimeFormat('he-IL', {
    timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
  const day = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit' });

  async function subscription() {
    const worker = await navigator.serviceWorker?.getRegistration('/');
    const device = await worker?.pushManager?.getSubscription();
    return device?.endpoint;
  }

  async function rpc(db, name, endpoint) {
    const { data, error } = await db.rpc(name, { p_endpoint: endpoint });
    if (error) throw error;
    if (data === null && name === 'admin_device_test_status') return null;
    if (!data?.id || !Object.hasOwn(results, data.state) || !Number.isFinite(Date.parse(data.due_at))) {
      throw Error('Invalid test result');
    }
    return data;
  }

  // A slow lookup must not keep the test button disabled indefinitely.
  async function bounded(task) {
    let timer;
    try {
      return await Promise.race([task, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Timeout')), 12000);
      })]);
    } finally { clearTimeout(timer); }
  }

  function Result({ test }) {
    const due = Date.parse(test.due_at);
    const [title, detail] = results[test.state];
    const time = test.state === 'scheduled'
      ? h('span', null, 'השליחה צפויה בין ', h('bdi', { dir: 'ltr' }, clock.format(due)),
        ' ל־', h('bdi', { dir: 'ltr' }, clock.format(due + 60000)), ' בשעון ישראל. ')
      : h('small', null, 'מועד הבדיקה · ', h('bdi', { dir: 'ltr' }, day.format(due), ' · ', clock.format(due)));
    return h('div', { className: 'ypt-result', 'data-state': test.state },
      h('strong', null, title), time, detail);
  }

  window.LeaguePushTest = function LeaguePushTest({ db, onEnabled }) {
    const [view, setView] = useState({ checking: true });
    const revision = useRef(0);
    const reading = useRef(0);
    const busy = useRef(false);
    const endpoint = useRef(null);
    const waiting = pending.has(view.test?.state);
    const refresh = useCallback(async () => {
      // A slow status request must not be superseded by its own next poll.
      if (document.hidden || busy.current || reading.current) return;
      const version = ++revision.current;
      reading.current = version;
      try {
        const device = endpoint.current || await bounded(subscription());
        const test = device ? await bounded(rpc(db, 'admin_device_test_status', device)) : null;
        if (version === revision.current) setView(old =>
          old.issue && old.issue !== 'read' && !test ? old : { test });
      } catch {
        if (version === revision.current) setView(old => ({ test: old.test, issue: 'read' }));
      } finally {
        if (reading.current === version) reading.current = 0;
      }
    }, [db]);

    useEffect(() => {
      refresh();
      window.addEventListener('focus', refresh);
      window.addEventListener('online', refresh);
      document.addEventListener('visibilitychange', refresh);
      return () => {
        revision.current++;
        reading.current = 0;
        window.removeEventListener('focus', refresh);
        window.removeEventListener('online', refresh);
        document.removeEventListener('visibilitychange', refresh);
      };
    }, [refresh]);

    useEffect(() => {
      if (!waiting) return;
      const timer = setInterval(refresh, 8000);
      return () => clearInterval(timer);
    }, [waiting, refresh]);

    async function start() {
      if (busy.current || waiting || view.checking) return;
      busy.current = true;
      const version = ++revision.current;
      setView({ preparing: true });
      let enabled = false;
      try {
        // The native permission prompt needs the original button's user gesture.
        const prepared = await window.LeaguePush.prepareTest(db);
        if (version !== revision.current) return;
        if (prepared?.state !== 'on' || !prepared.endpoint) {
          setView({ issue: Object.hasOwn(issues, prepared?.state) ? prepared.state : 'error' });
          return;
        }
        enabled = true;
        endpoint.current = prepared.endpoint;
        onEnabled();
        const test = await bounded(rpc(db, 'admin_device_test', prepared.endpoint));
        if (version === revision.current) setView({ test });
      } catch {
        if (version === revision.current) setView({ issue: enabled ? 'schedule' : 'error' });
      } finally { busy.current = false; }
    }

    return h('section', { className: 'ypt', dir: 'rtl', 'aria-label': 'בדיקת התראות במכשיר הזה' },
      h('div', { role: 'status', 'aria-atomic': true },
        view.test && h(Result, { test: view.test }),
        view.issue && h('p', { className: 'ypt-warning' }, issues[view.issue]),
        !view.test && !view.issue && h('p', null, view.preparing ? 'מפעילים התראות ומכינים בדיקה…'
          : 'בדקו אם מתקבלת התראה כשהאתר סגור. התראת הבדיקה תישלח רק למכשיר הזה בתוך 20 עד 80 שניות.')),
      !waiting && h('button', { type: 'button', onClick: start, disabled: !!(view.checking || view.preparing) },
        h('svg', { width: 19, height: 19, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('rect', { x: 6, y: 2, width: 12, height: 20, rx: 3 }),
          h('path', { d: 'M11 18h2M9 10l2 2 4-4M3 7a13 13 0 0 0 0 9M21 7a13 13 0 0 1 0 9' })),
        'הפעלת התראות ובדיקה במכשיר הזה'),
      h('details', null, h('summary', null, 'לא קיבלתם התראה באנדרואיד?'),
        h('p', null, 'פתחו את האתר ישירות ב־Chrome ואפשרו התראות בהגדרות האתר. בהגדרות Android ודאו שההתראות של Chrome מותרות ושמצב ״נא לא להפריע״ כבוי.')));
  };
})();
