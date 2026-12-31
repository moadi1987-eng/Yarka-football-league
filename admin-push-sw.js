'use strict';

const messages = new Map([
  ['player', 'נרשם שחקן חדש לליגה'],
  ['member', 'התקבלה בקשת הצטרפות חדשה'],
  ['booking', 'התקבלה בקשה חדשה להזמנת המגרש'],
  ['signup', 'הרשמה חדשה למשחק'],
  ['confirmation_due', 'ההרשמה נסגרה ויש מחליפים שעדיין לא אישרו הגעה. לחצו לבדיקת הסגל.'],
  ['attendance_due', 'המשחק התחיל ועדיין חסרים סימוני נוכחות בסגל. לחצו להשלמה.'],
  ['promotion', '⚽ שחקן עלה מהספסל לסגל. לחצו להכנת הודעה אישית בוואטסאפ.'],
  ['bench', '⚽ התפנה מקום ונכנסת לסגל! לחצו לאישור הגעה למשחק.'],
  ['opening', '⚽ ההרשמה נפתחה! לחצו להכנת הודעה לקבוצה בוואטסאפ.'],
  ['report', '⚽ המשחק הסתיים! אם שיחקתם, עדכנו שערים, בישולים, הצלות וניצחונות עד 24 שעות מסיום המשחק.'],
  ['reminder', '⚽ ההרשמה למשחק נפתחה! לחצו להרשמה']
]);

const actions = new Map([
  ['confirmation_due', { action: 'review-roster', title: 'בדיקת הסגל' }],
  ['attendance_due', { action: 'mark-attendance', title: 'סימון נוכחות' }],
  ['opening', { action: 'share-opening', title: 'הכנת הודעה לוואטסאפ' }],
  ['report', { action: 'report-match', title: 'דיווח נתוני משחק' }],
  ['promotion', { action: 'share-promotion', title: 'הכנת הודעה לוואטסאפ' }],
  ['bench', { action: 'review-place', title: 'לאישור הגעה' }]
]);

// The original kind still controls the destination and buttons on every worker.
const activityMessages = new Map([
  ['signup', new Map([
    ['bench_signup', '⚽ הרשמה חדשה לספסל המחליפים'],
    ['withdrawal', 'שחקן מהסגל ביטל את ההרשמה למשחק.'],
    ['bench_withdrawal', 'שחקן ביטל את ההרשמה לספסל המחליפים.']
  ])],
  ['promotion', new Map([
    ['replacement', '⚽ שחקן ביטל את ההרשמה ומחליף עלה מהספסל לסגל. לחצו להכנת הודעה אישית בוואטסאפ.']
  ])]
]);

function validId(id) {
  return typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
}

const fieldMessages = new Map([
  ['field_request', 'בקשת שריון חדשה'],
  ['field_approved', 'בקשת השריון אושרה'],
  ['field_rejected', 'בקשת השריון נדחתה']
]);
const weekdays = ['ראשון','שני','שלישי','רביעי','חמישי','שישי','שבת'];

function validClub(id) {
  return Number.isSafeInteger(id) && id > 0 && id < 1e15;
}

function fieldNotification({ id, activity, field_request }) {
  const { club, club_id, date, weekday, start, end } = field_request || {};
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!validClub(club_id) || typeof club !== 'string' || !club.trim() || [...club].length > 60 ||
      /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(club) ||
      !Number.isInteger(weekday) || !weekdays[weekday] ||
      typeof start !== 'string' || typeof end !== 'string' || !time.test(start) || !time.test(end) || start >= end ||
      (date !== null && (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)))) return;
  const when = date === null ? 'בכל יום ' + weekdays[weekday] : '\u2066' + date.split('-').reverse().join('/') + '\u2069';
  return {
    body: fieldMessages.get(activity) + ' · \u2068' + club + '\u2069\n' + when + ' · \u2066' + start + '–' + end + '\u2069',
    action: activity === 'field_request' ? { action: 'review-request', title: 'לבדיקת הבקשה' }
      : { action: 'view-decision', title: 'לצפייה בהחלטה' },
    data: { id, kind: 'booking', club_id }
  };
}

// Activate new alert types even when a league tab stays open.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));

self.addEventListener('message', event => {
  if (event.data?.type === 'league-push-capabilities') {
    event.ports?.[0]?.postMessage(event.data.feature === 'report' ? 'league-push-report-v1' : 'league-push-receipt-v1');
  }
});

async function bounded(task, ms) {
  let timer;
  try {
    return await Promise.race([task, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Timed out')), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function display(options) {
  try {
    await self.registration.showNotification('ירכא ליג', options);
  } catch (error) {
    if (!options.actions) throw error;
    // Some browsers advertise actions but reject a notification containing them.
    const { actions, ...simple } = options;
    await self.registration.showNotification('ירכא ליג', simple);
  }
}

async function deliver(options, receipt) {
  let shown = false;
  try {
    await bounded(display(options), 8000);
    // The browser accepted showNotification. This does not imply a human saw it.
    shown = true;
  } catch { /* Report display failure only for an explicit drill. */ }
  if (!receipt) return;
  const controller = new AbortController();
  try {
    await bounded(fetch('https://xbrrxdxxfsmxllgtnoep.supabase.co/functions/v1/league-admin-push', {
      method: 'POST', headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ receipt, shown }), credentials: 'omit',
      referrerPolicy: 'no-referrer', redirect: 'error', signal: controller.signal
    }), 5000);
  } catch { /* Offline or timed out. Never show the notification twice. */ }
  finally { controller.abort(); }
}

self.addEventListener('push', event => {
  let alert;
  try {
    alert = event.data?.json();
  } catch {
    return;
  }
  if (!validId(alert?.id) || !messages.has(alert.kind)) return;
  const { id, kind } = alert;
  const isField = kind === 'booking' && fieldMessages.has(alert.activity);
  const field = isField ? fieldNotification(alert) : null;
  if (isField && !field) return;
  const action = field?.action || actions.get(kind);
  const tag = ['bench', 'reminder', 'report'].includes(kind) ? kind : 'alert';
  const receipt = kind === 'promotion' && alert.test === true && validId(alert.receipt) ? alert.receipt : null;
  event.waitUntil(deliver({
    body: kind === 'opening' && alert.test === true
      ? '⚽ בדיקת התראה לפתיחת ההרשמה. לחצו להכנת הודעה לקבוצה בוואטסאפ.'
      : kind === 'promotion' && alert.test === true
      ? '⚽ בדיקה בלבד · דני ביטל ואורי עלה מהספסל. לחצו להכנת הודעה בוואטסאפ.'
      : field?.body ?? activityMessages.get(kind)?.get(alert.activity) ?? messages.get(kind),
    ...(action && self.Notification?.maxActions > 0 ? { actions: [action] } : {}),
    dir: 'rtl', lang: 'he',
    icon: '/league-icon.png',
    tag: 'league-' + tag + '-' + id,
    data: field?.data ?? (tag !== 'alert' || kind === 'promotion' ? { id, kind } : { id })
  }, receipt));
});

async function openNotification(id, kind, clubId) {
  const root = self.location.origin + '/';
  const query = kind === 'booking' ? '?club=' + clubId + '&alert='
    : kind === 'report' ? '?profile=1&report='
    : kind === 'reminder' || kind === 'bench' ? '?game=' : '?alert=';
  const target = root + query + id;
  // Recheck eligibility and deadlines even if the exact link is already open.
  const refresh = kind === 'booking' || kind === 'bench' || kind === 'promotion' || kind === 'report';
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true }).catch(() => []);
  const tab = windows.find(w => w.url === target) || windows.find(w => w.url === root && w.navigate);
  if (tab) {
    try {
      const opened = tab.url === target && !refresh ? tab : await tab.navigate(target);
      if (opened) return await opened.focus();
    } catch {
      // A window can close between listing clients and focusing the alert.
    }
  }
  return self.clients.openWindow(target);
}

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const { id, kind, club_id } = event.notification.data || {};
  if (validId(id) && (kind === 'booking' ? validClub(club_id) :
      [undefined, 'reminder', 'bench', 'promotion', 'report'].includes(kind))) {
    event.waitUntil(openNotification(id, kind, club_id));
  }
});
