/**
 * Remove the legacy Vite PWA service worker from browsers that still have it.
 *
 * The replacement `/sw.js` is self-destructing; this plugin is the in-app
 * fallback for a browser that bypassed the old worker (for example a hard
 * reload) and loaded the Nuxt app while the registration still existed. It is
 * deliberately best-effort: cleanup must never block sign-in.
 */
export default defineNuxtPlugin(() => {
  if (!('serviceWorker' in navigator)) return

  const CLEANUP_KEY = 'usc-legacy-service-worker-cleaned-v1'

  void (async () => {
    try {
      const registrations = await navigator.serviceWorker.getRegistrations()
      if (registrations.length === 0) return

      const wasControlled = Boolean(navigator.serviceWorker.controller)
      await Promise.all(registrations.map(registration => registration.unregister()))

      if ('caches' in window) {
        const keys = await caches.keys()
        await Promise.all(keys.map(key => caches.delete(key)))
      }

      if (wasControlled && sessionStorage.getItem(CLEANUP_KEY) !== '1') {
        sessionStorage.setItem(CLEANUP_KEY, '1')
        window.location.reload()
      }
    } catch {
      // Cleanup is best-effort; never block the app.
    }
  })()
})
