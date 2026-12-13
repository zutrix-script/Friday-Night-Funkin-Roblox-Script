// Offline support: caches the app itself (never your mod files, which are
// read straight from your device). Bump VERSION when the app changes.

const VERSION = 'fnf-ar-v6';
const APP = [
  './',
  './css/app.css',
  './fonts/LICENSE-luckiest-guy.txt',
  './fonts/LICENSE-vt323.txt',
  './fonts/luckiest-guy.woff2',
  './fonts/vt323.woff2',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './index.html',
  './js/assets/animate.js',
  './js/assets/animations.js',
  './js/assets/atlas.js',
  './js/assets/character.js',
  './js/assets/images.js',
  './js/assets/sheetview.js',
  './js/audio/player.js',
  './js/audio/preview.js',
  './js/game/battle.js',
  './js/game/conductor.js',
  './js/game/performer.js',
  './js/game/sizes.js',
  './js/game/timeline.js',
  './js/main.js',
  './js/mods/builtin.js',
  './js/mods/codename.js',
  './js/mods/library.js',
  './js/mods/model.js',
  './js/mods/psych.js',
  './js/mods/scanner.js',
  './js/mods/sheets.js',
  './js/mods/vslice.js',
  './js/render/actor.js',
  './js/render/cast.js',
  './js/render/lighting.js',
  './js/render/materials.js',
  './js/render/normalmap.js',
  './js/render/occlusion.js',
  './js/render/textures.js',
  './js/render/world.js',
  './js/ui/common.js',
  './js/ui/home.js',
  './js/ui/icons.js',
  './js/ui/recorder.js',
  './js/ui/sheets.js',
  './js/ui/show.js',
  './js/util/browser.js',
  './js/util/dom.js',
  './js/util/json.js',
  './js/util/paths.js',
  './js/util/xml.js',
  './js/vfs/sources.js',
  './js/vfs/vfs.js',
  './js/vfs/zip.js',
  './js/xr/ar.js',
  './js/xr/camera.js',
  './js/xr/camlight.js',
  './js/xr/floortrack.js',
  './js/xr/gestures.js',
  './js/xr/motion.js',
  './js/xr/preview.js',
  './js/xr/tracker.js',
  './js/xr/trackworker.js',
  './manifest.webmanifest',
  './vendor/three/LICENSE',
  './vendor/three/addons/controls/OrbitControls.js',
  './vendor/three/three.core.js',
  './vendor/three/three.module.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(APP)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// network first (so updates show up), cache when offline
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(fetch(req).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('./index.html'))));
});
