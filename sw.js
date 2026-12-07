// DAYNOTE 서비스 워커: 앱 파일을 저장해 두어 인터넷 없이도 열리게 함
const CACHE = 'daynote-v10';
const FILES = [
  './', 'index.html', 'style.css', 'app.js', 'sync.js', 'firebase-config.js', 'vendor/firebase.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 네트워크 우선, 실패하면 저장된 파일 사용 (업데이트가 바로 반영되도록)
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  if (new URL(e.request.url).origin !== location.origin) return; // Firebase 통신은 그대로 통과
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }) // 항상 최신 파일 확인 (업데이트 바로 반영)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
  );
});
