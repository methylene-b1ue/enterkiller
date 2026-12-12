// 오프라인 사용을 위한 service worker. 앱 파일만 저장하며, 사용자의 글과 문서는
// 요청으로 나가지 않으므로 캐시에 들어갈 수 없다.
//
// VERSION은 ASSETS 내용의 해시다. 파일을 고치면 `npm run stamp`로 갱신한다
// (갱신하지 않으면 테스트가 실패한다). 설치할 때 전체 파일을 한 번에 받으므로
// 서로 다른 버전의 파일이 섞이지 않는다.
const VERSION = '80ea30d118a6';
const CACHE_PREFIX = 'enterkiller-';
const CACHE = CACHE_PREFIX + VERSION;
const ASSETS = [
  './',
  './style.css',
  './app.js',
  './convert.js',
  './docx.js',
  './xml.js',
  './zip.js',
  './manifest.webmanifest',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];
const ASSET_URLS = new Set(ASSETS.map((path) => new URL(path, self.location).href));
const HOME_URL = new URL('./', self.location).href;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // HTTP 캐시에 남은 이전 파일을 쓰지 않는다.
      await cache.addAll(ASSETS.map((path) => new Request(path, { cache: 'reload' })));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // 같은 출처(github.io)의 다른 앱 캐시는 건드리지 않는다.
      for (const key of await caches.keys()) {
        if (key.startsWith(CACHE_PREFIX) && key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  url.search = '';
  url.hash = '';
  let key = url.href;
  if (request.mode === 'navigate' && key === `${HOME_URL}index.html`) key = HOME_URL;
  if (!ASSET_URLS.has(key)) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match(key)) ?? fetch(request);
    })(),
  );
});
