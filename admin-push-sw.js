'use strict';

const messages = new Map([
  ['player', 'נרשם שחקן חדש לליגה'],
  ['member', 'התקבלה בקשת הצטרפות חדשה'],
  ['booking', 'התקבלה בקשה חדשה להזמנת המגרש'],
  ['signup', 'הרשמה חדשה למשחק'],
  ['opening', '⚽ ההרשמה נפתחה! לחצו להכנת הודעה לקבוצה בוואטסאפ.'],
  ['reminder', '⚽ ההרשמה למשחק נפתחה! לחצו להרשמה']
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
  const reminder = kind === 'reminder';
  event.waitUntil(self.registration.showNotification('ירכא ליג', {
    body: kind === 'opening' && alert.test === true
      ? '⚽ בדיקת התראה לפתיחת ההרשמה. לחצו להכנת הודעה לקבוצה בוואטסאפ.'
      : messages.get(kind),
    ...(kind === 'opening' && self.Notification?.maxActions > 0
      ? { actions: [{ action: 'share-opening', title: 'הכנת הודעה לוואטסאפ' }] } : {}),
    dir: 'rtl', lang: 'he',
    icon: '/league-icon.png',
    tag: (reminder ? 'league-reminder-' : 'league-alert-') + id,
    data: reminder ? { id, kind } : { id }
  }));
});

async function openNotification(id, kind) {
  const root = self.location.origin + '/';
  const target = root + (kind === 'reminder' ? '?game=' : '?alert=') + id;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true }).catch(() => []);
  const tab = windows.find(w => w.url === target) || windows.find(w => w.url === root && w.navigate);
  if (tab) {
    try {
      const opened = tab.url === target ? tab : await tab.navigate(target);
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
  if (validId(id) && (kind === undefined || kind === 'reminder')) event.waitUntil(openNotification(id, kind));
});
