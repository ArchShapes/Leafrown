/* Leafrown service worker: keeps the app shell offline. API calls always go to the network. */
const CACHE = "leafrown-shell-v1413";
const SHELL = [
  "/",
  "/index.html",
  "/styles.css?v=1318",
  "/app.js?v=1318",
  "/favicon.svg",
  "/fonts/brass-mono-regular.woff2",
  "/fonts/brass-mono-bold.woff2",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  /* Never cache the API. Posts and sign-in must always be fresh. */
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/post/")) return;

  /* GIF images: keep them on this device. A GIF you saw before opens at once. */
  const isGifImage =
    url.pathname.endsWith(".gif") ||
    url.origin === "https://media.giphy.com" ||
    url.origin === "https://media0.giphy.com" ||
    url.origin === "https://media1.giphy.com" ||
    url.origin === "https://media2.giphy.com" ||
    url.origin === "https://media3.giphy.com" ||
    url.origin === "https://media4.giphy.com";
  if (isGifImage && request.destination === "image") {
    event.respondWith(
      caches.match(request).then((hit) => {
        if (hit) return hit;
        return fetch(request).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  const APP_PATHS = ["/", "/global", "/discussions", "/home", "/create", "/feedback", "/settings", "/notifications", "/search", "/friends", "/reset-password", "/dms"];
  const isAppPath = APP_PATHS.includes(url.pathname) || url.pathname.startsWith("/dm/") || url.pathname.startsWith("/u/") || url.pathname.startsWith("/discussion/");
  if (isAppPath && request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put("/index.html", copy));
          return res;
        })
        .catch(() => caches.match("/index.html"))
    );
    return;
  }

  /* Page loads: network first, then the saved shell. */
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put("/index.html", copy));
          return res;
        })
        .catch(() => caches.match("/index.html"))
    );
    return;
  }

  /* Shell files (html, css, js, icons): network first, then cache. */
  if (SHELL.some((path) => url.pathname === path.split("?")[0])) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return res;
        })
        .catch(() => caches.match(request, { ignoreSearch: true }))
    );
    return;
  }

  /* Everything else same-origin: cache first, refresh in the background. */
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(request, { ignoreSearch: true }).then((hit) => {
        const fresh = fetch(request)
          .then((res) => {
            if (res.ok && res.type === "basic") {
              const copy = res.clone();
              caches.open(CACHE).then((cache) => cache.put(request, copy));
            }
            return res;
          })
          .catch(() => hit);
        return hit || fresh;
      })
    );
  }
});
