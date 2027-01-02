/* Leafrown service worker: keeps the app shell offline. API calls always go to the network. */
const CACHE = "leafrown-shell-v1732";
const SHELL = [
  "/",
  "/index.html",
  "/styles.css?v=1732",
  "/app.js?v=1732",
  "/manifest.webmanifest?v=1732",
  "/staffbadge-D97757.png?v=1732",
  "/verifiedbadge-D97757.png?v=1732",
  "/icons/favicon.svg",
  "/icons/favicon.ico",
  "/icons/icon-192.png?v=1732",
  "/icons/icon-512.png?v=1732",
  "/icons/icon-maskable-512.png?v=1732",
  "/favicon.svg",
  "/favicon.ico",
  "/favicon-16.png?v=1732",
  "/favicon-32.png?v=1732",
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

  /* Media (images, video, audio): network first, so posts and videos are never stale. */
  const isMedia =
    request.destination === "image" ||
    request.destination === "video" ||
    request.destination === "audio" ||
    /\.(png|jpe?g|gif|webp|svg|ico|mp4|webm|ogg|mp3|wav)$/i.test(url.pathname);
  if (isMedia) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res && (res.ok || res.type === "opaque")) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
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
