import { ref } from 'vue'

/**
 * Spots a new version of the board: /version.json holds the id of the build deployed, the
 * app carries its own (vite.config.ts). Read when the app comes back to the foreground and
 * every 15 minutes. A file of the old build that is gone after a deploy (a page loaded
 * later) also means the app must be reloaded.
 */
export const updateAvailable = ref(false)

const EVERY = 15 * 60_000
const MIN_GAP = 60_000
let lastCheck = 0

export async function checkForUpdate() {
  if (!import.meta.env.PROD || updateAvailable.value) return
  if (Date.now() - lastCheck < MIN_GAP) return
  lastCheck = Date.now()
  try {
    const res = await fetch('/version.json', { cache: 'no-store' })
    if (!res.ok) return
    const { build } = (await res.json()) as { build?: string }
    if (build && build !== __BUILD_ID__) updateAvailable.value = true
  } catch {
    // Offline or a network hiccup: the next check will tell.
  }
}

export function watchForUpdates() {
  if (!import.meta.env.PROD) return
  void checkForUpdate()
  setInterval(() => void checkForUpdate(), EVERY)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkForUpdate()
  })
  window.addEventListener('vite:preloadError', () => {
    updateAvailable.value = true
  })
}

/**
 * Reloads the app from the network: the manifests (names of the shortcuts, icons) and the
 * page are fetched again past the HTTP cache, any cache or service worker left is dropped,
 * then the page reloads. The installed app's icon and shortcuts are then updated by the
 * system at its own pace.
 */
export async function reloadApp() {
  const fresh = (url: string) => fetch(url, { cache: 'reload' }).catch(() => undefined)
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="manifest"]')]
  await Promise.all([
    fresh('/'),
    fresh('/manifest.webmanifest'),
    fresh('/manifest.en.webmanifest'),
    ...links.map((link) => fresh(link.href)),
    'caches' in window
      ? caches
          .keys()
          .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
          .catch(() => undefined)
      : undefined,
    navigator.serviceWorker
      ?.getRegistrations()
      .then((regs) => Promise.all(regs.map((reg) => reg.unregister())))
      .catch(() => undefined),
  ])
  location.reload()
}
