const RELEASE = '950ebe0a8361caf9';
const HASHES = {
  "app.v1.mjs": "561a64856d311adc7d94c8bb7444907a1f0206c182d7991add3ba609bc32a284",
  "camera.v2.mjs": "fc27a0b9ffd5950544ecfc5680e06a807e94ce3d77c88ac0eb2b8b6d35f369a8",
  "core.v1.mjs": "594cf7bb3e4068aaace43c552ed024b9e1b5b3a9effb0f1c47d43fe5175fb013",
  "frame-worker.v1.mjs": "8afd07df2b192930cb347d081d92cad40b590f52affde2292f89a9335aeacb6a",
  "frames.v1.mjs": "30b96a4094622c7413cd6f64e1e30dad71ff96704146f370702677d4d0c08065",
  "icon-180.png": "9760d8e8cdb9cac990b29275af50dc2f88d0fd26dc4957b7c1ed9754613c59f6",
  "icon-192.png": "8c96732a3873fe95ed9bb804aeafa51b1a73d95407bb02b550515c610fb6aa5e",
  "icon-512.png": "1e18b491d39d0e66214f0e0ab1479fcfc8e32d094231cfff787927b09a9bbbeb",
  "index.html": "50b5b0754b4c3b22f5a3704b49d159597a786c4b2635d76268fa9e6bb5d70bd9",
  "logo.v1.svg": "09fa58e0c3badf3e342d4b746dee388ca6e4939b1c5de872c69070c16de0c9de",
  "manifest.webmanifest": "c826c8127e25537fd99e6202f440c7b75c03283b4b3dd6c109714237d74270c8",
  "styles.v1.css": "b06d8a58ca45993aae67a687265c8e583a061c1f166b661df0819517435ab104"
};
const PREFIX = 'apex-video-review:' + self.registration.scope + ':';
const CACHE = PREFIX + RELEASE;
const BASE = self.registration.scope;
const urls = new Set(Object.keys(HASHES).map(name => new URL(name, BASE).href));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const results = await Promise.allSettled(Object.entries(HASHES).map(async ([name, expected]) => {
      const url = new URL(name, BASE).href;
      const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok || response.type === 'opaque') throw new Error('Offline asset unavailable');
      const bytes = await response.clone().arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const actual = Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
      if (actual !== expected) throw new Error('Offline release incomplete');
      await cache.put(url, response);
    }));
    if (results.some(result => result.status === 'rejected')) {
      await caches.delete(CACHE);
      throw new Error('Offline release incomplete');
    }
    const index = await cache.match(new URL('index.html', BASE).href);
    await cache.put(BASE, index);
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'ACTIVATE') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('Range')) return;
  const url = new URL(request.url);
  if (url.origin !== new URL(BASE).origin) return;
  const home = url.pathname === new URL(BASE).pathname ||
    url.pathname === new URL('index.html', BASE).pathname;
  if (request.mode === 'navigate' && home) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match(BASE)) || fetch(request);
    })());
  } else if (urls.has(url.href)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match(request)) || fetch(request);
    })());
  }
});
