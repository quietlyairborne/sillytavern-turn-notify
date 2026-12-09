/**
 * Scoped Service Worker for SillyTavern Turn Notify.
 *
 * Registered within the extension directory scope so no server-side
 * Service-Worker-Allowed headers are required. Enables showNotification() on
 * Android Chrome and focuses the existing SillyTavern tab on notification click.
 */

self.addEventListener('install', () => {
    self.skipWaiting();
});

self.addEventListener('activate', () => {
    // Intentionally does not intercept fetch requests or claim page control.
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();

    const rawTargetUrl = event.notification.data?.url || '/';
    let targetHref;
    try {
        targetHref = new URL(rawTargetUrl, self.location.origin).href;
    } catch {
        targetHref = `${self.location.origin}/`;
    }

    event.waitUntil((async () => {
        const clientList = await self.clients.matchAll({
            type: 'window',
            includeUncontrolled: true,
        });

        // Prefer the exact SillyTavern tab that originated the notification.
        const exactMatch = clientList.find((client) => client.url === targetHref && 'focus' in client);
        if (exactMatch) {
            return exactMatch.focus();
        }

        // Fall back to any open same-origin SillyTavern window.
        const sameOriginMatch = clientList.find((client) => {
            try {
                return new URL(client.url).origin === self.location.origin && 'focus' in client;
            } catch {
                return false;
            }
        });
        if (sameOriginMatch) {
            return sameOriginMatch.focus();
        }

        // Last resort: open SillyTavern if the tab was closed.
        if (self.clients.openWindow) {
            return self.clients.openWindow(targetHref);
        }
    })());
});
