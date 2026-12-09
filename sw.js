/* BrytLab offline cache: the app opens from this cache when there is no connection,
   and refreshes it in the background when there is. Bump VERSION on each release. */
const VERSION = 'brytlab-v5';
const CORE = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const PAGE = './index.html';
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
const fonts = (u) => u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com';
const isHtml = (res) => res.ok && (res.headers.get('content-type') || '').includes('text/html');
// The page sends the font files it loaded on the first visit (before this worker was running), so they work offline too.
self.addEventListener('message', (e) => {
  const urls = (e.data && e.data.warm) || [];
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(urls.map(async (url) => {
    try {
      const u = new URL(url);
      if (!fonts(u) || (await c.match(url))) return;
      const res = await fetch(url, { mode: u.hostname === 'fonts.gstatic.com' ? 'cors' : 'no-cors' });
      if (res.ok || res.type === 'opaque') await c.put(url, res);
    } catch (err) {}
  }))));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (req.mode === 'navigate') {
    // Cached page first (instant, works offline); refresh it from the network in the background for next time.
    const net = fetch(req).then(async (res) => { if (isHtml(res)) await (await caches.open(VERSION)).put(PAGE, res.clone()); return res; });
    e.waitUntil(net.catch(() => {}));
    e.respondWith(caches.match(PAGE).then((hit) => hit || net));
    return;
  }
  if (u.origin === self.location.origin || fonts(u)) {
    e.respondWith(caches.open(VERSION).then(async (c) => {
      const hit = await c.match(req, { ignoreVary: true });
      const net = fetch(req).then((res) => { if (res.ok || res.type === 'opaque') c.put(req, res.clone()); return res; });
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      return net;
    }));
  }
});
