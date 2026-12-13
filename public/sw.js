/*
 * One-time migration from the legacy Vite PWA.
 *
 * The previous production app registered a Workbox service worker at /sw.js.
 * The Nuxt app does not use a service worker, so the old worker would keep
 * serving cached legacy assets to returning officers. This replacement worker
 * clears every cache, unregisters itself and reloads the controlled clients so
 * they receive the Nuxt app. It never intercepts fetches.
 */
self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.map((key) => caches.delete(key)))
    await self.registration.unregister()

    const clients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true
    })
    for (const client of clients) {
      try {
        await client.navigate(client.url)
      } catch {
        // A client that cannot be navigated will load fresh on its next visit.
      }
    }
  })())
})
