import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';

const base = 'https://johnweaver22.github.io/video-review/';
const script = await readFile(new URL('../sw.js', import.meta.url), 'utf8');

function worker({ corrupt = false } = {}) {
  const listeners = new Map();
  const stored = new Map();
  let claimCount = 0;
  let activationCount = 0;
  const keyFor = request => typeof request === 'string' ? request : request.url;
  const cacheStorage = {
    async open(name) {
      if (!stored.has(name)) stored.set(name, new Map());
      const entries = stored.get(name);
      return {
        async put(request, response) { entries.set(keyFor(request), response.clone()); },
        async match(request) { return entries.get(keyFor(request))?.clone(); }
      };
    },
    async delete(name) { return stored.delete(name); }
  };
  const self = {
    registration: { scope: base },
    clients: { async claim() { claimCount++; } },
    skipWaiting() { activationCount++; },
    addEventListener(name, listener) { listeners.set(name, listener); }
  };
  const scope = vm.createContext({
    self, caches: cacheStorage, crypto: webcrypto, URL, Response,
    async fetch(address) {
      const name = new URL(keyFor(address)).pathname.split('/').pop();
      if (corrupt && name === 'app.v1.mjs') return new Response('<html>Sign in</html>');
      return new Response(await readFile(new URL('../' + name, import.meta.url)));
    }
  });
  vm.runInContext(script, scope);
  return {
    listeners, stored,
    get claimCount() { return claimCount; },
    get activationCount() { return activationCount; }
  };
}

function lifetime(listener, fields = {}) {
  let promise;
  listener({ ...fields, waitUntil(value) { promise = value; } });
  return promise;
}

test('offline install verifies the complete release before claiming the app', async () => {
  const app = worker();
  await lifetime(app.listeners.get('install'));
  await lifetime(app.listeners.get('activate'));
  assert.equal(app.claimCount, 1);
  const [cache] = app.stored.values();
  assert.ok(cache.has(base));
  assert.ok(cache.has(base + 'app.v1.mjs'));
  assert.ok(cache.has(base + 'frame-worker.v1.mjs'));
  assert.ok(cache.has(base + 'icon-180.png'));
  let pending;
  app.listeners.get('fetch')({
    request: { method: 'GET', mode: 'navigate', url: base, headers: new Headers() },
    respondWith(value) { pending = value; }
  });
  assert.match(await (await pending).text(), /Apex Video Review/);
});

test('a corrupt or sign-in response cannot become an offline release', async () => {
  const app = worker({ corrupt: true });
  app.stored.set('race-data-cache', new Map([['saved', 'untouched']]));
  await assert.rejects(lifetime(app.listeners.get('install')), /Offline release incomplete/);
  assert.deepEqual([...app.stored.keys()], ['race-data-cache']);
});

test('the worker leaves video requests and other apps outside its cache', () => {
  const app = worker();
  for (const request of [
    { method: 'POST', url: base },
    { method: 'GET', url: base + 'clip.mp4', headers: new Headers({ Range: 'bytes=0-999' }) },
    { method: 'GET', mode: 'navigate', url: 'https://johnweaver22.github.io/race-data/' },
    { method: 'GET', url: 'https://another.example/app.v1.mjs' }
  ]) {
    app.listeners.get('fetch')({
      request: { headers: new Headers(), ...request },
      respondWith() { assert.fail('Unrelated request intercepted'); }
    });
  }
  app.listeners.get('message')({ data: { type: 'OTHER' } });
  assert.equal(app.activationCount, 0);
  app.listeners.get('message')({ data: { type: 'ACTIVATE' } });
  assert.equal(app.activationCount, 1);
});
