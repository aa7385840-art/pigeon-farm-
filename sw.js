/* Service Worker: تشغيل البرنامج من غير إنترنت بعد أول فتح */
const CACHE = "pigeon-farm-v7";
const FILES = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./manifest.webmanifest",
  "./icon.svg"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  /* طلبات Supabase (دخول ومزامنة) ما تتخزنش في الكاش أبدًا */
  if (new URL(event.request.url).origin !== self.location.origin) return;
  /* الشبكة أولًا لملفات البرنامج عشان التحديثات توصل فورًا، والكاش بديل أوفلاين بس */
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
