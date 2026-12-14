/* Service worker du site ANA : permet l'installation sur smartphone et un affichage
   minimal hors connexion. Les données (/api/...) ne sont JAMAIS mises en cache :
   places et inscriptions sont toujours lues en direct. */
const CACHE = 'ana-v1';
const FICHIERS = ['/', '/index.html', '/hors-connexion.html', '/img/logo.png', '/img/hero.jpg', '/img/icone-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FICHIERS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((cles) => Promise.all(cles.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/organisateurs')) return; // toujours en direct
  // Pages : réseau d'abord (contenu à jour), copie locale si pas de connexion
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then((r) => {
          const copie = r.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copie));
          return r;
        })
        .catch(() => caches.match(e.request).then((r) => r || caches.match('/hors-connexion.html'))),
    );
    return;
  }
  // Images et fichiers : copie locale d'abord
  e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
