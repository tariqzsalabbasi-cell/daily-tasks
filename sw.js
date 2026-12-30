/* Daily Tasks service worker: newest version when online, saved copy when offline or slow.
   GitHub Pages lets phones reuse files for 10 minutes, so every download here asks for a fresh one.
   Your other apps share this web address, so only this app's own saved files are touched.
   Calls to Google (script.google.com) always go straight to the network. */
const PREFIX = 'daily-tasks-';
const CACHE = PREFIX + 'v1.4.2';
const SHELL = ['./', 'styles.css', 'app.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-192.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE), key = req.mode === 'navigate' ? './' : req;
    const saved = await cache.match(key);
    const fresh = fetch(req.url, { cache: 'no-cache' }).then(async (r) => { if (r.ok) await cache.put(key, r.clone()); return r; });
    if (!saved) return fresh;
    e.waitUntil(fresh.catch(() => {}));
    const slow = new Promise((ok) => setTimeout(() => ok(saved), 2500));
    return Promise.race([fresh.then((r) => (r.ok ? r : saved), () => saved), slow]);
  })());
});
