'use strict';

const messages = new Map([
  ['player', 'נרשם שחקן חדש לליגה'],
  ['member', 'התקבלה בקשת הצטרפות חדשה'],
  ['booking', 'התקבלה בקשה חדשה להזמנת המגרש'],
  ['signup', 'הרשמה חדשה למשחק'],
  ['promotion', '⚽ שחקן עלה מהספסל לסגל. לחצו להכנת הודעה אישית בוואטסאפ.'],
  ['bench', '⚽ התפנה מקום ונכנסת לסגל! לחצו לאישור הגעה למשחק.'],
  ['opening', '⚽ ההרשמה נפתחה! לחצו להכנת הודעה לקבוצה בוואטסאפ.'],
  ['reminder', '⚽ ההרשמה למשחק נפתחה! לחצו להרשמה']
]);

const actions = new Map([
  ['opening', { action: 'share-opening', title: 'הכנת הודעה לוואטסאפ' }],
  ['promotion', { action: 'share-promotion', title: 'הכנת הודעה לוואטסאפ' }],
  ['bench', { action: 'review-place', title: 'לאישור הגעה' }]
]);

function validId(id) {
  return typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
}

// Activate new alert types even when a league tab stays open.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));

self.addEventListener('push', event => {
  let alert;
  try {
    alert = event.data?.json();
  } catch {
    return;
  }
  if (!validId(alert?.id) || !messages.has(alert.kind)) return;
  const { id, kind } = alert;
  const action = actions.get(kind);
  const tag = kind === 'bench' ? 'bench' : kind === 'reminder' ? 'reminder' : 'alert';
  event.waitUntil(self.registration.showNotification('ירכא ליג', {
    body: kind === 'opening' && alert.test === true
      ? '⚽ בדיקת התראה לפתיחת ההרשמה. לחצו להכנת הודעה לקבוצה בוואטסאפ.'
      : kind === 'promotion' && alert.test === true
      ? '⚽ בדיקה בלבד · דני ביטל ואורי עלה מהספסל. לחצו להכנת הודעה בוואטסאפ.'
      : messages.get(kind),
    ...(action && self.Notification?.maxActions > 0 ? { actions: [action] } : {}),
    dir: 'rtl', lang: 'he',
    icon: '/league-icon.png',
    tag: 'league-' + tag + '-' + id,
    data: kind === 'reminder' || kind === 'bench' || kind === 'promotion' ? { id, kind } : { id }
  }));
});

async function openNotification(id, kind) {
  const root = self.location.origin + '/';
  const target = root + (kind === 'reminder' || kind === 'bench' ? '?game=' : '?alert=') + id;
  // Recheck the live roster and confirmation even if the exact link is already open.
  const refresh = kind === 'bench' || kind === 'promotion';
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
  const { id, kind } = event.notification.data || {};
  if (validId(id) && [undefined, 'reminder', 'bench', 'promotion'].includes(kind)) {
    event.waitUntil(openNotification(id, kind));
  }
});
