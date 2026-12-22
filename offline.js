const cacheName = 'stack-solver-v76';
const assets = ['./', './index.html', './assets/stack-trainer-logo.png', './app.css?v=33', './app.css?v=35', './app.css?v=36', './app.mjs', './i18n.mjs', './solver.mjs', './presets.mjs', './worker.mjs',
  './app.mjs?v=35', './solver.mjs?v=35', './worker.mjs?v=35', './i18n.mjs?v=35', './route-replay.mjs?v=35',
  './trainer.html', './trainer.css?v=33', './trainer.css?v=34', './trainer.css?v=35', './trainer.css?v=36', './trainer.css?v=45', './trainer.css?v=48', './trainer.css?v=54', './trainer.css?v=64',
  './trainer.mjs?v=34', './trainer.mjs?v=35', './trainer.mjs?v=42', './trainer.mjs?v=43', './trainer.mjs?v=44',
  './assistant-scan.mjs?v=42', './assistant-scan.mjs?v=45', './assistant-scan.mjs?v=46', './assistant-scan.mjs?v=47', './assistant-scan.mjs?v=48', './assistant-scan.mjs?v=49', './assistant-scan.mjs?v=50', './assistant-scan.mjs?v=51', './assistant-scan.mjs?v=52', './assistant-scan.mjs?v=53', './assistant-scan.mjs?v=54', './assistant-scan.mjs?v=55', './assistant-scan.mjs?v=56',
  './assistant-scan.mjs?v=57', './assistant-detail.mjs?v=57', './assistant-corners.mjs?v=57', './assistant-diagnostics.mjs?v=57',
  './assistant-scan.mjs?v=58', './assistant-diagnostics.mjs?v=58', './assistant-corners.mjs?v=58',
  './assistant-scan.mjs?v=59', './assistant-diagnostics.mjs?v=59',
  './assistant-scan.mjs?v=60', './assistant-diagnostics.mjs?v=60',
  './assistant-scan.mjs?v=61', './assistant-diagnostics.mjs?v=61', './assistant-camera.mjs?v=61',
  './assistant-scan.mjs?v=62', './assistant-diagnostics.mjs?v=62', './assistant-scan-logic.mjs?v=62',
  './assistant-scan.mjs?v=63', './assistant-diagnostics.mjs?v=63', './assistant-camera.mjs?v=63',
  './assistant-scan.mjs?v=64', './assistant-diagnostics.mjs?v=64',
  './assistant-scan.mjs?v=65', './assistant-diagnostics.mjs?v=65', './assistant-scan-logic.mjs?v=65',
  './assistant-scan.mjs?v=66', './assistant-diagnostics.mjs?v=66', './assistant-scan-logic.mjs?v=66', './trainer.css?v=66',
  './assistant-scan.mjs?v=67', './assistant-diagnostics.mjs?v=67', './assistant-scan-logic.mjs?v=67',
  './assistant-scan.mjs?v=68', './assistant-diagnostics.mjs?v=68', './assistant-scan-logic.mjs?v=68',
  './assistant-scan.mjs?v=69', './assistant-diagnostics.mjs?v=69', './assistant-corners.mjs?v=69',
  './assistant-scan.mjs?v=70', './assistant-diagnostics.mjs?v=70', './assistant-perform.mjs?v=70',
  './trainer.mjs?v=70', './trainer.css?v=70',
  './assistant-scan.mjs?v=71', './assistant-diagnostics.mjs?v=71', './assistant-perform.mjs?v=71',
  './assistant-scan.mjs?v=72', './assistant-diagnostics.mjs?v=72', './assistant-perform.mjs?v=72', './trainer.css?v=72',
  './assistant-scan.mjs?v=73', './assistant-diagnostics.mjs?v=73',
  './trainer.mjs?v=74',
  './trainer.mjs?v=75', './trainer.css?v=75', './drills.mjs?v=75',
  './trainer.mjs?v=76',
  './assistant-detail.mjs?v=49', './assistant-detail.mjs?v=50', './assistant-detail.mjs?v=52',
  './assistant-camera.mjs?v=45', './assistant-camera.mjs?v=46', './assistant-camera.mjs?v=47', './assistant-camera.mjs?v=48', './assistant-camera.mjs?v=52', './assistant-camera.mjs?v=54', './assistant-camera.mjs?v=55',
  './assistant-scan-logic.mjs?v=39', './assistant-scan-logic.mjs?v=46', './assistant-scan-logic.mjs?v=48', './assistant-scan-logic.mjs?v=55', './assistant-scan-logic.mjs?v=56',
  './assistant-corners.mjs?v=41', './assistant-corners.mjs?v=50', './assistant-corners.mjs?v=51', './assistant-corners.mjs?v=52', './assistant-corners.mjs?v=54', './assistant-packet.mjs?v=42',
  './assistant-diagnostics.mjs?v=42', './assistant-diagnostics.mjs?v=45', './assistant-diagnostics.mjs?v=46', './assistant-diagnostics.mjs?v=47', './assistant-diagnostics.mjs?v=48', './assistant-diagnostics.mjs?v=49', './assistant-diagnostics.mjs?v=50', './assistant-diagnostics.mjs?v=51', './assistant-diagnostics.mjs?v=52', './assistant-diagnostics.mjs?v=53', './assistant-diagnostics.mjs?v=54', './assistant-diagnostics.mjs?v=55', './assistant-diagnostics.mjs?v=56', './assistant-card-shapes.mjs?v=40', './vendor/ocrad/ocrad.js',
  './trainer-copy.mjs?v=30', './trainer-progress.mjs', './drills.mjs', './stack-library.mjs', './stack-csv.mjs',
  './beyond.mjs?v=34', './beyond.mjs?v=42', './beyond.mjs?v=43', './beyond.mjs?v=44',
  './beyond-copy.mjs?v=34', './beyond-copy.mjs?v=42', './beyond-copy.mjs?v=43', './beyond-copy.mjs?v=44', './jazzing.mjs?v=34', './drills.mjs?v=33'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('stack-solver-') && key !== cacheName)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !assets.some(path => new URL(path, self.location).href === request.url)) return;
  event.respondWith(fetch(request).then(response => {
    if (response.ok) {
      const copy = response.clone();
      event.waitUntil(caches.open(cacheName).then(cache => cache.put(request, copy)));
    }
    return response;
  }).catch(() => caches.match(request)));
});
