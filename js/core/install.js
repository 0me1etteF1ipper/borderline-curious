/**
 * The installable app (PWA). Borderline Curious is installed from the browser: on Android, Chrome's "Install app" (or our
 * Install button) adds it to the home screen and app drawer; it then opens full screen and works offline.
 * Chrome and Edge on Windows, Linux and macOS can install it as a desktop app the same way.
 *
 *   initApp({ warm })      call once at boot: registers sw.js and, once it controls the page, runs warm()
 *                          (fetch every screen and quiz mode) and caches data + flags, so all of Borderline Curious works offline
 *   canInstall()           the browser offered an install prompt (beforeinstallprompt) and we're not installed yet
 *   isInstalled()          running as the installed app (standalone window)
 *   promptInstall()        shows the browser's install dialog → 'accepted' | 'dismissed' | 'unavailable'
 *   onInstallChange(fn)    fn() runs when canInstall()/isInstalled() may have changed → unsubscribe function
 */
import { geo, flagUrl } from './data.js';

let deferred = null;
const subs = new Set();
const notify = () => subs.forEach((fn) => {
  try {
    fn();
  } catch (e) {
    console.error(e);
  }
});

// Listen right away: the browser may offer installation before boot has finished.
window.addEventListener('beforeinstallprompt', (e) => {
  deferred = e;
  notify();
});
window.addEventListener('appinstalled', () => {
  deferred = null;
  notify();
});

export const isInstalled = () =>
  matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches;

export const canInstall = () => !!deferred && !isInstalled();

export function onInstallChange(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

export async function promptInstall() {
  if (!deferred) return 'unavailable';
  const ev = deferred;
  deferred = null;
  try {
    ev.prompt();
    const { outcome } = await ev.userChoice;
    return outcome;
  } catch (e) {
    console.warn('Install prompt failed', e);
    return 'unavailable';
  } finally {
    notify();
  }
}

const secure = () => location.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

export function initApp({ warm = null } = {}) {
  if (!('serviceWorker' in navigator) || !secure()) return;
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Offline mode unavailable:', e));
  const ready = () => setTimeout(() => warmCache(warm), 2500);
  if (navigator.serviceWorker.controller) ready();
  else navigator.serviceWorker.addEventListener('controllerchange', ready, { once: true });
}

let warming = false;

/** Fetch everything Borderline Curious may need offline. Screens and modes refresh every launch; data and flags only once. */
async function warmCache(warm) {
  if (warming || !navigator.onLine || !navigator.serviceWorker.controller) return;
  warming = true;
  try {
    // Everything this page loaded before the worker took over (styles, d3, startup modules, fonts) goes through it
    // again so it lands in the cache; then every other screen and quiz mode.
    const loaded = performance.getEntriesByType('resource').map((e) => e.name).filter((u) => {
      try {
        const x = new URL(u);
        return x.origin === location.origin || x.hostname === 'fonts.googleapis.com' || x.hostname === 'fonts.gstatic.com';
      } catch {
        return false;
      }
    });
    await Promise.allSettled([...new Set(loaded)].map((u) => fetch(u)));
    if (warm) await Promise.allSettled(warm());
    const once = ['data/countries.json', 'data/world.topo.json', 'data/pairs.json', 'data/shapes.json', 'data/atlas.json', 'assets/icons/icon-192.png',
      ...geo.countries.map((c) => flagUrl(c))];
    for (let i = 0; i < once.length; i += 12) {
      const batch = once.slice(i, i + 12);
      await Promise.allSettled(batch.map(async (url) => {
        if (!(await caches.match(url))) await fetch(url);
      }));
    }
  } catch (e) {
    console.warn('Could not prepare offline mode', e);
  } finally {
    warming = false;
  }
}
