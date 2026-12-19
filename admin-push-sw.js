'use strict';

const messages = new Map([
  ['player', 'נרשם שחקן חדש לליגה'],
  ['member', 'התקבלה בקשת הצטרפות חדשה'],
  ['booking', 'התקבלה בקשה חדשה להזמנת המגרש'],
  ['signup', 'הרשמה חדשה למשחק']
]);

function validId(id) {
  return typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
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
  event.waitUntil(self.registration.showNotification('ליגת המגרש', {
    body: messages.get(kind),
    dir: 'rtl', lang: 'he',
    icon: '/league-icon.png',
    tag: 'league-alert-' + id,
    data: { id }
  }));
});

async function openAlert(id) {
  const root = self.location.origin + '/';
  const target = root + '?alert=' + id;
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
  const id = event.notification.data?.id;
  if (validId(id)) event.waitUntil(openAlert(id));
});
