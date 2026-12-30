// ビルド後に dist のファイル一覧を埋め込んだ Service Worker を作る（オフライン対応）
import { readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const files = []
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f)
    if (statSync(p).isDirectory()) walk(p)
    else files.push(relative(dist, p).replaceAll('\\', '/'))
  }
}
walk(dist)
// pdfjs の補助ファイルは数が多いので、使われた時にだけキャッシュする
const precache = files.filter((f) => !f.startsWith('pdfjs/') && f !== 'sw.js')
const version = Date.now().toString(36)
const sw = `const CACHE = 'kaku-${version}';
const PRECACHE = ${JSON.stringify(['./', ...precache.map((f) => './' + f)])};
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(caches.match(req, { ignoreSearch: req.mode === 'navigate' }).then((hit) => hit || fetch(req).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match('./'))));
});
`
writeFileSync(join(dist, 'sw.js'), sw)
console.log('sw.js: precache', precache.length, 'files')
