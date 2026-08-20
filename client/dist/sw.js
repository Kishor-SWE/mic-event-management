// Service worker: makes the scanner page work offline (Hard requirement #3).
// Runtime-caches same-origin GET assets (JS/CSS/HTML) as they are fetched, and
// serves them from cache when the network is gone. API calls are never cached
// here — the app queues scans locally and syncs them itself.
const CACHE = 'event-checkin-v2';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(e.request).then(
          (m) => m || caches.match('/index.html')
        )
      )
  );
});