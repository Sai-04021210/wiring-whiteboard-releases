// Keeps the published web app on the device, so that it opens without internet.
// scripts/build-web.sh fills in the two values; app/web itself runs without this.
const PREFIX = 'wiring-app-', BUILD = '0.6.0-7b93f73572', CACHE = PREFIX + BUILD, FILES = ["./", "icons/apple-touch-icon.png", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/icon.svg", "index.html", "manifest.webmanifest", "sim/bench.js", "sim/blockdefs.js", "sim/blockgen.js", "sim/blocksamples.js", "sim/boards.js", "sim/builtins.js", "sim/circuit.js", "sim/compile.js", "sim/devices.js", "sim/draw.js", "sim/feel.js", "sim/lexer.js", "sim/libraries.js", "sim/machine.js", "sim/panel.css", "sim/panel.js", "sim/parser.js", "sim/parts.js", "sim/screen.js", "sim/types.js", "sim/voices.js", "sim/workspace.js", "vendor/blockly/LICENSE", "vendor/blockly/blockly_compressed.js", "vendor/blockly/blocks_compressed.js", "vendor/blockly/en.js", "vendor/blockly/media/1x1.gif", "vendor/blockly/media/delete-icon.svg", "vendor/blockly/media/dropdown-arrow.svg", "vendor/blockly/media/foldout-icon.svg", "vendor/blockly/media/handclosed.cur", "vendor/blockly/media/handdelete.cur", "vendor/blockly/media/handopen.cur", "vendor/blockly/media/quote0.png", "vendor/blockly/media/quote1.png", "vendor/blockly/media/resize-handle.svg", "vendor/blockly/media/sprites.svg"];

// The build in the address: the server may hand out an old file under the plain name for some minutes after a release.
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE)
  .then(c => c.addAll(FILES.map(f => new Request(`${f}?v=${BUILD}`, { cache: 'reload' }))))));

// A new version waits until the page asks for it, so all files on screen are always from one version.
self.addEventListener('message', e => { if (e.data === 'use') self.skipWaiting(); });

// Other apps on the same address keep their own copies there: delete only what is ours.
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith(PREFIX) && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE), saved = await c.match(req, { ignoreSearch: true });
    return saved || (req.mode === 'navigate' && await c.match('index.html', { ignoreSearch: true })) || fetch(req);
  })());
});
