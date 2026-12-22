// Service worker minimal : rend l'application installable.
// Les données (Supabase) ne sont JAMAIS mises en cache : elles viennent toujours du serveur.
// Les fichiers de l'application sont chargés en priorité depuis le réseau (donc toujours à jour
// après un déploiement) ; le cache ne sert que si le réseau est indisponible.
const CACHE = "commandes-v1";
const SHELL = ["./", "index.html", "style.css", "app.js", "manifest.webmanifest", "icons/icon-192.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  if (new URL(req.url).origin !== self.location.origin) return; // Supabase, polices, CDN : jamais interceptés
  e.respondWith(
    fetch(req)
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy));
        return res;
      })
      .catch(() => caches.match(req).then(m => m || caches.match("index.html")))
  );
});
