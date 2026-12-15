#!/usr/bin/env python3
"""Refresh the offline cache after editing the web app."""
from hashlib import sha256
import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
names = [
    "index.html", "styles.v1.css", "app.v1.mjs", "core.v1.mjs",
    "camera.v2.mjs", "frame-worker.v1.mjs", "frames.v1.mjs", "logo.v1.svg", "manifest.webmanifest",
    "icon-180.png", "icon-192.png", "icon-512.png",
]
assets = [root / name for name in sorted(names)]
hashes = {path.name: sha256(path.read_bytes()).hexdigest() for path in assets}
release = sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest()[:16]
worker = r"""const RELEASE = '__RELEASE__';
const HASHES = __HASHES__;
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
"""
worker = worker.replace("__RELEASE__", release).replace("__HASHES__", json.dumps(hashes, indent=2))
(root / "sw.js").write_text(worker)
print(f"Offline release {release} includes {len(hashes)} assets")
