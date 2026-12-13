// Offline support. Serves the cached copy instantly, then refreshes the cache in the
// background when online, so an update shows up on the launch after you publish it.
// Bump CACHE when you add or rename files in FILES.
const CACHE = 'screwloose-v10';
const FILES = ['./', './index.html', './classic.html', './models.html', './levels.js', './theme.js', './levels2d.js', './core3d.js', './models3d.js',
  './board3d.js', './vendor/three/three.classic.min.js', './manifest.webmanifest', './icon-180.png', './icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.open(CACHE).then(async cache => {
      const cached = await cache.match(e.request, { ignoreSearch: true });
      const network = fetch(e.request)
        .then(res => { if (res.ok) cache.put(e.request, res.clone()); return res; })
        .catch(() => null);
      if (cached) { e.waitUntil(network); return cached; }
      return (await network) || (await cache.match('./index.html')) || Response.error();
    })
  );
});
