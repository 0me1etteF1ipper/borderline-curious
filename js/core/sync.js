/**
 * Progress ↔ account sync. While signed in, the player's progress (personal bests, achievements, finished
 * continents, review schedule…) lives in the `progress` table and is merged with each device's copy, so it follows
 * them everywhere. The public part (achievement count, continents mastered…) goes to their profile's `summary`
 * (shown on their profile page; hidden when they turn "show my progress" off).
 *
 *   startSync({ onAsk })           once at boot (main.js)
 *   sync.status                    { state: 'off'|'idle'|'syncing'|'error', at: time of the last good sync, error }
 *   sync.on(fn)                    status changes → unsubscribe
 *   await sync.afterSignIn()       → { ask: { local, remote } } when this device has guest progress AND the
 *                                    account already has some: the UI asks whether to add it (resolveSignIn)
 *   await sync.resolveSignIn(add)  add the guest progress to the account (true) or keep only the account's (false)
 *   await sync.pushNow({ replace })  e.g. after "Reset progress" (replace = don't merge the old copy back in)
 *   await sync.beforeSignOut()     flush, then the device goes back to a blank guest
 *
 * Merging (store.mergeProgress) never loses anything, so two devices playing at once both keep their results:
 * before every upload the account's copy is checked and merged in if another device changed it.
 */
import { account } from './account.js';
import * as store from './store.js';
import { ACHIEVEMENTS, CONTINENTS } from './achievements.js';

const PUSH_DELAY = 4000;
const listeners = new Set();
let status = { state: 'off', at: null, error: null };
let pushTimer = null;
let lastSeen = null; // updated_at of the account's copy we last merged or wrote
let pending = null; // { local, remote } while the sign-in question is open
let busy = Promise.resolve();
let started = false;

function setStatus(patch) {
  status = { ...status, ...patch };
  for (const fn of listeners) {
    try {
      fn(status);
    } catch (e) {
      console.error('[sync] listener failed', e);
    }
  }
}

/** Run sync steps one at a time. */
const serial = (fn) => (busy = busy.then(fn, fn));

const userId = () => account.user?.id || null;

/** What other players see on your profile. */
export function publicSummary() {
  const s = store.getState();
  const got = s.achievements || {};
  const ids = ACHIEVEMENTS.filter((a) => got[a.id]).map((a) => a.id);
  return {
    achievements: ids.length,
    total: ACHIEVEMENTS.length,
    ids,
    mastered: CONTINENTS.filter((c) => got[`master-${c.key}`]).map((c) => c.key),
    quizzes: s.stats.quizzes,
    answered: s.stats.answered,
    accuracy: s.stats.answered ? Math.round((s.stats.correct / s.stats.answered) * 100) : null,
  };
}

const describe = (p) => ({
  quizzes: p?.stats?.quizzes || 0,
  achievements: Object.keys(p?.achievements || {}).length,
});

async function fetchRemote() {
  const rows = await account.rest(`progress?select=data,updated_at&user_id=eq.${userId()}`);
  return rows && rows[0] ? rows[0] : null;
}

async function upload() {
  const rows = await account.rest('progress?on_conflict=user_id', {
    method: 'POST', body: { user_id: userId(), data: store.exportProgress() },
    prefer: 'resolution=merge-duplicates,return=representation',
  });
  lastSeen = rows && rows[0] ? rows[0].updated_at : lastSeen;
}

let lastSummary = '';
async function publishSummary() {
  const summary = publicSummary();
  const json = JSON.stringify(summary);
  if (json === lastSummary) return;
  await account.rest(`profiles?id=eq.${userId()}`, { method: 'PATCH', body: { summary } });
  lastSummary = json;
}

/** Merge the account's copy if another device changed it since we last looked, then upload ours. */
async function push({ replace = false } = {}) {
  if (!userId() || pending) return;
  setStatus({ state: 'syncing' });
  try {
    if (!replace) {
      const head = await account.rest(`progress?select=updated_at&user_id=eq.${userId()}`);
      if (head && head[0] && head[0].updated_at !== lastSeen) {
        const remote = await fetchRemote();
        if (remote) store.mergeProgress(remote.data);
      }
    }
    await upload();
    await publishSummary();
    setStatus({ state: 'idle', at: Date.now(), error: null });
  } catch (e) {
    console.warn('[sync] upload failed', e);
    setStatus({ state: 'error', error: e.message });
  }
}

function schedulePush() {
  if (!userId() || pending) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => serial(() => push()), PUSH_DELAY);
}

/** First contact after signing in (or at boot with a saved session). */
async function connect() {
  if (!userId()) return null;
  setStatus({ state: 'syncing', error: null });
  try {
    const remote = await fetchRemote();
    const owner = store.progressOwner();
    const mine = owner === userId();
    if (!remote) {
      // A new account: this device's progress becomes the account's.
      store.setProgressOwner(userId());
      await upload();
    } else if (mine || !store.hasProgress()) {
      store.setProgressOwner(userId());
      store.mergeProgress(remote.data);
      lastSeen = remote.updated_at;
      await upload();
    } else if (owner && owner !== userId()) {
      // Another account's progress was left on this device: use this account's own.
      store.replaceProgress(remote.data);
      store.setProgressOwner(userId());
      lastSeen = remote.updated_at;
    } else {
      // Guest progress on this device and progress in the account: ask before mixing them.
      pending = { local: describe(store.exportProgress()), remote: describe(remote.data), remoteData: remote.data, remoteAt: remote.updated_at };
      setStatus({ state: 'idle' });
      return { ask: { local: pending.local, remote: pending.remote } };
    }
    await publishSummary();
    setStatus({ state: 'idle', at: Date.now(), error: null });
  } catch (e) {
    console.warn('[sync] could not reach the account', e);
    setStatus({ state: 'error', error: e.message });
  }
  return null;
}

export const sync = {
  get status() {
    return { ...status };
  },
  on(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  publicSummary,
  afterSignIn: () => serial(connect),
  resolveSignIn: (add) => serial(async () => {
    if (!pending) return;
    const p = pending;
    pending = null;
    if (add) store.mergeProgress(p.remoteData);
    else store.replaceProgress(p.remoteData);
    store.setProgressOwner(userId());
    lastSeen = p.remoteAt;
    await push({ replace: true });
  }),
  pushNow: (opts) => {
    clearTimeout(pushTimer);
    return serial(() => push(opts));
  },
  async beforeSignOut() {
    clearTimeout(pushTimer);
    if (!pending) await serial(() => push());
    pending = null;
    lastSeen = null;
    lastSummary = '';
    store.clearForGuest();
    setStatus({ state: 'off', at: null, error: null });
  },
};

/**
 * Boot: sync on sign-in, after every change (batched), and when the app goes to the background. `onAsk(ask)` shows
 * the "add this device's progress?" question if a saved session meets guest progress at boot.
 */
export function startSync({ onAsk = null } = {}) {
  if (started || !account.available) return;
  started = true;
  store.on('change', () => {
    if (userId() && store.progressOwner() === userId()) schedulePush();
  });
  account.on('change', (user) => {
    if (!user) {
      clearTimeout(pushTimer);
      setStatus({ state: 'off' });
    }
  });
  const flush = () => {
    if (pushTimer && userId()) {
      clearTimeout(pushTimer);
      pushTimer = null;
      serial(() => push());
    }
  };
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
  window.addEventListener('pagehide', flush);
  if (userId()) sync.afterSignIn().then((r) => r && r.ask && onAsk && onAsk(r.ask));
}
