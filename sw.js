/* BrytLab offline cache: the app opens from this cache when there is no connection (or a very slow one),
   and refreshes it whenever the network answers. Bump VERSION on each release. */
const VERSION = 'brytlab-v36';
// AI vocals: the model parts are saved by ai/stems-worker.js itself (cache brytlab-ai-model-1); the AI runtime files
// are kept here across releases, so a new version of BrytLab doesn't download them again. Bump AI_RT when ai/ort* change.
const AI_RT = 'brytlab-ai-rt-1', SHARE = 'brytlab-share';
const CORE = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const PAGE = './index.html';
const FONT_CSS = 'https://fonts.googleapis.com/css2?family=Manrope:wght@400;600;800&family=JetBrains+Mono:wght@500&family=Unbounded:wght@600;800&display=swap';
// Save the fonts too (Latin sets only), so the offline app looks the same. If this fails the app still works with system fonts.
async function cacheFonts(c) {
  try {
    const res = await fetch(FONT_CSS, { mode: 'cors' });
    if (!res.ok) return;
    const css = await res.clone().text();
    await c.put(FONT_CSS, res);
    const urls = new Set();
    for (const part of css.split('/*')) if (/^ latin(-ext)? \*\//.test(part)) (part.match(/https:\/\/fonts\.gstatic\.com\/[^)'"\s]+/g) || []).forEach((u) => urls.add(u));
    await Promise.all([...urls].map(async (u) => { try { const r = await fetch(u, { mode: 'cors' }); if (r.ok) await c.put(u, r); } catch (err) {} }));
  } catch (err) {}
}
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(CORE).then(() => cacheFonts(c))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION && k !== SHARE && !k.startsWith('brytlab-ai-')).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
const fonts = (u) => u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com';
const isHtml = (res) => res.ok && (res.headers.get('content-type') || '').includes('text/html');
self.addEventListener('fetch', (e) => {
  const req = e.request;
  // Share target (manifest share_target): a song shared to the installed app is kept for the page, which opens it.
  if (req.method === 'POST' && /\/share$/.test(new URL(req.url).pathname)) {
    e.respondWith((async () => {
      try {
        const f = (await req.formData()).get('song');
        if (f && f.size) await (await caches.open(SHARE)).put('shared-song', new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || 'Shared song') } }));
      } catch (err) { /* the page says the song did not arrive */ }
      return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
    })());
    return;
  }
  if (req.method !== 'GET') return;
  if (req.headers.has('range') || /\.mp4$/.test(new URL(req.url).pathname)) return; // video streams straight from the network
  const u = new URL(req.url);
  if (req.mode === 'navigate') {
    // Fresh page from the network when it answers within 2.5 s (so updates show at once); otherwise, or offline, the saved copy.
    const net = fetch(req).then(async (res) => { if (isHtml(res)) await (await caches.open(VERSION)).put(PAGE, res.clone()); return res; });
    e.waitUntil(net.catch(() => {}));
    e.respondWith(new Promise((resolve) => {
      let done = false;
      const finish = (r) => { if (!done && r) { done = true; resolve(r); } };
      const timer = setTimeout(() => caches.match(PAGE).then(finish), 2500);
      net.then((res) => { clearTimeout(timer); finish(res); })
        .catch(() => { clearTimeout(timer); caches.match(PAGE).then((hit) => finish(hit || Response.error())); });
    }));
    return;
  }
  if (u.origin === self.location.origin && /\/lrclib\//.test(u.pathname)) return; // lyrics search: always live from the network
  if (u.origin === self.location.origin && /\/api\//.test(u.pathname)) return; // Exact chords (Music.AI bridge): always live
  if (u.origin === self.location.origin && /\/ai\//.test(u.pathname)) {
    if (/\.onnx\.\d+$/.test(u.pathname)) return; // model parts: the worker downloads and saves them
    e.respondWith(caches.open(AI_RT).then(async (c) => {
      const hit = await c.match(req);
      const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; });
      if (hit) { if (/stems-worker\.js$/.test(u.pathname)) e.waitUntil(net.catch(() => {})); return hit; }
      return net;
    }));
    return;
  }
  if (u.origin === self.location.origin || fonts(u)) {
    // Fonts always as CORS without cookies: the page is cross-origin isolated (for the AI), which refuses opaque replies.
    const get = fonts(u) ? new Request(req.url, { mode: 'cors', credentials: 'omit' }) : req;
    e.respondWith(caches.open(VERSION).then(async (c) => {
      const hit = await c.match(req, { ignoreVary: true });
      const net = fetch(get).then((res) => { if (res.ok) c.put(req, res.clone()); return res; });
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      return net;
    }));
  }
});
