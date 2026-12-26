/**
 * Offline support. The build fills in the version and the file list.
 *
 * A new version is stored next to the old one and takes over only after every
 * tab is closed, so an update can never interrupt a running transfer.
 */
const CACHE = 'site-__VERSION__';
const FILES = __FILES__;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)))),
  );
});

/** The page itself comes from the network when there is one, so that both devices get new formats soon. */
const NETWORK_WAIT_MS = 3000;

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== location.origin) return;
  event.respondWith(event.request.mode === 'navigate' ? openPage(event.request) : openFile(event.request));
});

async function openPage(request) {
  try {
    const response = await fetch(request, { signal: AbortSignal.timeout(NETWORK_WAIT_MS) });
    // A login page of a hotel network arrives as a redirect.
    if (response.ok && !response.redirected) return response;
  } catch {
    // Offline or too slow.
  }
  return (await stored('./')) ?? fetch(request);
}

async function openFile(request) {
  return (await stored(request)) ?? fetch(request);
}

/** Looks at this version first, then at one that waits to take over. */
async function stored(wanted) {
  // Some hosts send "Vary: Origin", which would keep stored scripts from matching.
  const options = { ignoreSearch: true, ignoreVary: true };
  const cache = await caches.open(CACHE);
  return (await cache.match(wanted, options)) ?? caches.match(wanted, options);
}
