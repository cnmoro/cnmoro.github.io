// Keeps a copy of the whole tool, so it works with no connection after the first visit.
// Bump CACHE whenever a file under vendor/ changes.
const CACHE = 'video-cutter-v1';
const FILES = [
  './', 'index.html', 'style.css', 'app.js', 'ranges.js', 'media.js', 'convert.js', 'export.js', 'timeline.js',
  'vendor/mediabunny.min.mjs', 'vendor/mediabunny-aac-encoder.min.mjs',
  'vendor/ffmpeg/index.js', 'vendor/ffmpeg/classes.js', 'vendor/ffmpeg/const.js', 'vendor/ffmpeg/errors.js',
  'vendor/ffmpeg/types.js', 'vendor/ffmpeg/utils.js', 'vendor/ffmpeg/worker.js',
  'vendor/ffmpeg-core/ffmpeg-core.js', 'vendor/ffmpeg-core/ffmpeg-core.wasm',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('video-cutter-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // The libraries are large and fixed: serve the copy. The app itself: newest first.
    if (request.url.includes('/vendor/')) {
      return (await cache.match(request, { ignoreSearch: true })) || fetch(request);
    }
    try {
      const response = await fetch(request);
      if (response.ok) cache.put(request, response.clone());
      return response;
    } catch (error) {
      const copy = await cache.match(request, { ignoreSearch: true });
      if (copy) return copy;
      throw error;
    }
  })());
});
