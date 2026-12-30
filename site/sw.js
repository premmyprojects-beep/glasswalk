// Keeps the app opening with no signal. The page asks the network first, so updates arrive when online.
const CACHE = 'glasswalk-1', SHELL = ['./', 'engine.js', 'app.js', 'manifest.webmanifest', 'icon.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    try {
      const r = await fetch(e.request, { signal: AbortSignal.timeout(6000) });
      if (r.ok) c.put(u.pathname, r.clone());
      return r;
    } catch (err) { return (await c.match(u.pathname)) || Promise.reject(err); }
  })());
});
