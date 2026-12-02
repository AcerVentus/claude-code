'use strict';

// The service worker exists for one job: ring this device when a call comes
// in while Parlor is closed. It caches nothing — the app needs the network.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    /* show a generic notification below */
  }
  const name = data.name || 'Someone';
  let title = 'Parlor';
  const options = { icon: '/icon-192.png', badge: '/icon-192.png', data };

  if (data.kind === 'ring') {
    title = `${name}${data.guest ? ' (guest)' : ''} is calling`;
    options.body = `Incoming ${data.video ? 'video' : 'voice'} call — tap to answer`;
    options.tag = `call-${data.callId}`;
    options.renotify = true;
    options.requireInteraction = true;
    options.vibrate = [300, 200, 300, 200, 300, 200, 300];
  } else if (data.kind === 'missed') {
    title = `Missed call from ${name}`;
    options.tag = `call-${data.callId}`; // replaces the ringing notification
  } else if (data.kind === 'answered' || data.kind === 'declined') {
    // The call was dealt with on another device: quietly replace the ringing notification.
    title = data.kind === 'answered' ? `Call from ${name} answered on another device` : `Call from ${name} declined`;
    options.tag = `call-${data.callId}`;
    options.silent = true;
  } else if (data.kind === 'request') {
    title = `${name} wants to connect`;
    options.body = 'Open Parlor to accept.';
    options.tag = 'request';
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (windows.length) return windows[0].focus();
      return self.clients.openWindow('/');
    })(),
  );
});
