// In-app admin controls only. The parent owns fetching, read state, the queue and Web Push.
(function () {
  'use strict';
  const timestamp = new Intl.DateTimeFormat('he-IL', {
    timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const push = {
    off: ['רוצים לקבל עדכון גם כשהאתר סגור?', 'הפעלת התראות במכשיר'],
    on: ['התראות במכשיר פעילות', 'כיבוי התראות במכשיר'],
    busy: ['מעדכנים את הגדרות ההתראות…'],
    denied: ['ההתראות חסומות. אפשר לאפשר אותן בהגדרות האתר בדפדפן.'],
    unsupported: ['הדפדפן הזה לא תומך בהתראות למכשיר. ההתראות באתר ימשיכו להופיע.'],
    install: ['באייפון, פתחו את האתר ב־Safari, בחרו ״שיתוף״ ואז ״הוספה למסך הבית״. פתחו מהסמל החדש כדי להפעיל התראות.'],
    error: ['העדכון לא הצליח. אפשר לנסות שוב.', 'ניסיון נוסף']
  };

  function BellIcon() {
    const h = window.React.createElement;
    return h('svg', { viewBox: '0 0 24 24', 'aria-hidden': true, focusable: false,
      width: 22, height: 22, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
      strokeLinecap: 'round', strokeLinejoin: 'round' },
    h('path', { d: 'M18.5 10a6.5 6.5 0 0 0-13 0c0 3.2-.7 4.5-2.1 6.2A1.1 1.1 0 0 0 4.3 18h15.4a1.1 1.1 0 0 0 .9-1.8c-1.4-1.7-2.1-3-2.1-6.2ZM10 20.5a2.5 2.5 0 0 0 4 0M12 2v1.4' }));
  }

  function hasDraft(item) {
    return item.kind === 'opening' || (['promotion', 'replacement'].includes(item.kind) && item.status !== 'confirmed');
  }

  function Toast({ item, onOpen, onDismiss }) {
    const { createElement: h, useEffect, useRef, useState } = window.React;
    const draft = hasDraft(item);
    const [focused, setFocused] = useState(false);
    const [hovered, setHovered] = useState(false);
    const dismiss = useRef(onDismiss);
    useEffect(() => { dismiss.current = onDismiss; }, [onDismiss]);
    // A new event gets a new keyed Toast. Parent rerenders must not restart its timer.
    useEffect(() => {
      if (focused || hovered) return;
      const timer = setTimeout(() => dismiss.current(), 10000);
      return () => clearTimeout(timer);
    }, [focused, hovered]);

    return h('div', { className: item.fieldAction ? 'yfa-toast yfa-field-toast' : 'yfa-toast',
      onFocus: () => setFocused(true),
      onBlur: e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); },
      onPointerEnter: e => { if (e.pointerType === 'mouse') setHovered(true); },
      onPointerLeave: () => setHovered(false),
      onKeyDown: e => { if (e.key === 'Escape') onDismiss(); } },
    h('div', { className: 'yfa-toast-icon' }, h(BellIcon)),
    h('div', { role: 'status', 'aria-atomic': true, className: 'yfa-message' },
      h('strong', null, item.title),
      item.body && h('p', null, item.body)),
    h('button', { type: 'button', className: 'yfa-open', 'aria-label': item.fieldAction || (draft ? 'הכנת הודעה לוואטסאפ' : 'פתיחת ההתראה'),
      onClick: () => onOpen(item) }, item.fieldAction || (draft ? 'לוואטסאפ' : 'פתיחה')),
    h('button', { type: 'button', className: 'yfa-close', 'aria-label': 'סגירת ההתראה',
      onClick: () => onDismiss() }, '×'));
  }

  window.LeagueAlertsUI = function LeagueAlertsUI({
    items = [], latest, onOpen, onReadAll, onDismiss, pushState = 'off', onTogglePush, loading, error, onRetry,
    deviceTest, openTest = false
  }) {
    const { createElement: h, Fragment, useId, useEffect, useLayoutEffect, useState, useRef } = window.React;
    const id = useId();
    const bell = useRef(null);
    const panel = useRef(null);
    const closeButton = useRef(null);
    const [open, setOpen] = useState(openTest);
    const [visible, setVisible] = useState(!document.hidden);
    const [anchor, setAnchor] = useState({ top: 0, left: 0 });
    const unread = items.filter(item => !item.read).length;
    const [hint, action] = push[pushState] || push.unsupported;

    function close() {
      setOpen(false);
      bell.current?.focus({ preventScroll: true });
    }

    function openItem(item) {
      setOpen(false);
      onOpen(item);
    }

    useEffect(() => {
      function visibility() {
        setVisible(!document.hidden);
        if (document.hidden) setOpen(false);
      }
      document.addEventListener('visibilitychange', visibility);
      return () => document.removeEventListener('visibilitychange', visibility);
    }, []);

    useLayoutEffect(() => {
      if (!open) return;
      function position() {
        const rect = bell.current.getBoundingClientRect();
        if (rect.bottom <= 0) return setOpen(false);
        setAnchor({ top: Math.round(rect.bottom) + 8, left: Math.round(rect.left) });
      }
      function outside(e) {
        if (!panel.current?.contains(e.target) && !bell.current?.contains(e.target)) setOpen(false);
      }
      function escape(e) {
        if (e.key === 'Escape') close();
      }
      position();
      closeButton.current?.focus({ preventScroll: true });
      window.addEventListener('resize', position);
      window.addEventListener('scroll', position, { passive: true });
      document.addEventListener('pointerdown', outside);
      document.addEventListener('focusin', outside);
      document.addEventListener('keydown', escape);
      return () => {
        window.removeEventListener('resize', position);
        window.removeEventListener('scroll', position);
        document.removeEventListener('pointerdown', outside);
        document.removeEventListener('focusin', outside);
        document.removeEventListener('keydown', escape);
      };
    }, [open]);

    const recent = open && h('section', { id, ref: panel, role: 'dialog', 'aria-labelledby': id + '-heading',
      className: 'yfa-panel', style: { '--yfa-left': anchor.left + 'px' } },
      h('div', { className: 'yfa-head' },
        h('h2', { id: id + '-heading' }, 'התראות אחרונות'),
        h('button', { type: 'button', className: 'yfa-close', ref: closeButton,
          'aria-label': 'סגירת חלונית ההתראות', onClick: close }, '×')),
      h('div', { className: 'yfa-content' },
        openTest && deviceTest,
        h('div', { className: 'yfa-push', 'aria-live': 'polite' },
          h('p', null, hint),
          action && h('button', { type: 'button', className: 'yfa-push-button', onClick: () => onTogglePush() }, action)),
        !openTest && deviceTest,
        unread > 0 && h('button', { type: 'button', className: 'yfa-text-action',
          onClick: () => onReadAll(), disabled: !!loading }, 'סימון הכול כנקרא'),
        error && h('div', { role: 'alert', className: 'yfa-state' },
          h('p', null, 'לא הצלחנו לטעון את ההתראות.'),
          h('button', { type: 'button', className: 'yfa-text-action', disabled: !!loading, onClick: () => onRetry() }, 'טעינה מחדש')),
        !items.length && !error && h('p', { className: 'yfa-state' }, loading ? 'טוען התראות…' : 'אין עדיין התראות'),
        items.length > 0 && h('ul', { className: 'yfa-list' }, items.map(item => {
          const date = Date.parse(item.created_at);
          return h('li', { key: item.id },
            h('button', { type: 'button', className: 'yfa-event', onClick: () => openItem(item) },
              !item.read && h('span', { className: 'yfa-dot', role: 'img', 'aria-label': 'לא נקראה' }),
              h('strong', null, item.title),
              item.body && h('span', null, item.body),
              item.fieldAction && h('span', { className: 'yfa-field-action' }, item.fieldAction + ' ←'),
              hasDraft(item) && h('span', { className: 'yfa-draft' }, 'הכנת הודעה לוואטסאפ ←'),
              Number.isFinite(date) && h('time', { dateTime: item.created_at, dir: 'ltr' }, timestamp.format(date))));
        }))));

    return h(Fragment, null,
      h('button', { type: 'button', ref: bell, className: 'yfa-bell', 'aria-haspopup': 'dialog',
        'aria-expanded': open, 'aria-controls': open ? id : undefined,
        'aria-label': 'התראות מנהלים' + (unread ? ' · ' + unread + ' שלא נקראו' : ''),
        onClick: () => setOpen(!open) },
      h(BellIcon),
      unread > 0 && h('span', { className: 'yfa-badge', dir: 'ltr', 'aria-hidden': true }, unread > 99 ? '99+' : unread)),
      visible && (open || latest) && window.ReactDOM.createPortal(
        h('div', { className: 'yfa-layer', dir: 'rtl', style: { top: open ? anchor.top : 0 } },
          recent,
          latest && h(Toast, { key: latest.id, item: latest, onOpen: openItem, onDismiss })),
        document.body));
  };
})();
