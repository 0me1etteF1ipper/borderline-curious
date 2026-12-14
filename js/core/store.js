/**
 * Persistent player progress (localStorage key "orbis.v1").
 *
 * There is deliberately NO XP, level, daily-goal or star system right now (removed at the user's request; a better
 * progression system will come later), and no day streak (removed 2026-12-13). What's tracked: answers, personal
 * bests, finished continents (`cleared`, behind the achievements), achievements, daily-challenge results, atlas
 * visits, per-day activity, and the spaced-repetition data behind Smart Review.
 *
 * Events (store.on(name, fn) → unsubscribe fn):
 *   'change'      (state)       any save
 *   'achievement' (definition)
 *   'settings'    (settings)
 *
 * Spaced repetition (per skill: 'map' | 'flag' | 'capital' | 'shape'), Leitner boxes 0..5 — used by Smart Review
 * to decide what is due, not shown as a score:
 *   correct & due (or box < 2) → box+1 ; correct but not due → only counters change
 *   wrong → box = min(box, 1), due now.   Intervals (days) by box: 0,1,3,7,16,35
 */
import { todayKey } from './rng.js';
import { ACHIEVEMENTS, fullSize } from './achievements.js';

const KEY = 'orbis.v1';
const DAY = 864e5;
const INTERVALS = [0, 1, 3, 7, 16, 35];
export const SKILLS = ['map', 'flag', 'capital', 'shape'];
export const SKILL_LABELS = { map: 'Map', flag: 'Flags', capital: 'Capitals', shape: 'Shapes' };

const fresh = () => ({
  version: 3,
  createdAt: Date.now(),
  activity: {}, // 'YYYY-MM-DD' → answers given that day
  bests: {}, // quizKey → { score, total, pct, timeMs, metric, at }
  cleared: {}, // '<quizId>|<region>' → time a whole region was finished with every answer right
  plays: {}, // quizKey → count
  stats: { answered: 0, correct: 0, quizzes: 0, perfect: 0, bestCombo: 0, skills: {} },
  mastery: {}, // skill → { id → { b, s, c, w, t, d } }  (spaced-repetition schedule)
  achievements: {}, // id → timestamp
  dailyChallenge: {}, // date → { score, total }
  atlasSeen: {}, // id → 1
  settings: { theme: 'dark', sound: true, motion: 'full', region: 'world', answerMode: 'type', name: '' },
  owner: null, // account id whose progress this is (null = playing as a guest); see js/core/sync.js
});

/** Everything that syncs to an account (not the device's settings or owner). */
const SYNCED = ['createdAt', 'activity', 'bests', 'cleared', 'plays', 'stats', 'mastery', 'achievements', 'dailyChallenge', 'atlasSeen'];

/* ------------------------------------------------------------------ persistence + events */

const listeners = new Map();
export function on(evt, fn) {
  if (!listeners.has(evt)) listeners.set(evt, new Set());
  listeners.get(evt).add(fn);
  return () => listeners.get(evt).delete(fn);
}
function emit(evt, payload) {
  for (const fn of listeners.get(evt) || []) {
    try {
      fn(payload);
    } catch (e) {
      console.error('[store] listener error', evt, e);
    }
  }
}

function merge(base, saved) {
  for (const [k, v] of Object.entries(saved || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') merge(base[k], v);
    else base[k] = v;
  }
  return base;
}

/** Drop data from removed systems (XP/levels/stars, the day streak, retired achievements) so it never resurfaces. */
function migrate(s) {
  delete s.xp;
  delete s.daily;
  delete s.history;
  delete s.streak;
  if (s.settings) delete s.settings.dailyGoal;
  for (const b of Object.values(s.bests || {})) delete b.stars;
  const known = new Set(ACHIEVEMENTS.map((a) => a.id));
  for (const id of Object.keys(s.achievements)) if (!known.has(id)) delete s.achievements[id];
  s.version = 3;
  return s;
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return migrate(merge(fresh(), JSON.parse(raw)));
  } catch (e) {
    console.warn('[store] could not read saved progress', e);
  }
  return fresh();
}

let state = load();

export function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (e) {
    console.warn('[store] could not save progress', e);
  }
  emit('change', state);
}

/** Read-only access to the whole state (do not mutate directly; use the functions below). */
export const getState = () => state;

/* ------------------------------------------------------------------ accounts (js/core/sync.js) */

/** A copy of the progress that syncs to an account. */
export function exportProgress() {
  const out = { version: state.version };
  for (const k of SYNCED) out[k] = state[k];
  return JSON.parse(JSON.stringify(out));
}

/** Has this device played anything worth keeping? */
export const hasProgress = () => state.stats.quizzes > 0 || state.stats.answered > 0 || Object.keys(state.achievements).length > 0;

export const progressOwner = () => state.owner || null;
export function setProgressOwner(id) {
  if (state.owner === id) return;
  state.owner = id || null;
  save();
}

const later = (a, b) => (a && b ? Math.min(a, b) : a || b);
const maxMap = (a = {}, b = {}) => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) out[k] = Math.max(out[k] || 0, v || 0);
  return out;
};
const earliestMap = (a = {}, b = {}) => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) out[k] = later(out[k], v);
  return out;
};

/**
 * Merge progress from another device (the account's copy) into this one, losing nothing: the better personal
 * best, the larger counter, the earlier unlock, the most recent review of each country. Returns true when
 * anything changed.
 */
export function mergeProgress(remote) {
  if (!remote || typeof remote !== 'object') return false;
  const before = JSON.stringify(exportProgress());
  const r = migrate(merge(fresh(), JSON.parse(JSON.stringify(remote))));
  state.createdAt = later(state.createdAt, r.createdAt);
  state.activity = maxMap(state.activity, r.activity);
  state.plays = maxMap(state.plays, r.plays);
  for (const [k, v] of Object.entries(r.bests)) if (!state.bests[k] || isBetter(v, state.bests[k])) state.bests[k] = v;
  state.cleared = earliestMap(state.cleared, r.cleared);
  state.achievements = earliestMap(state.achievements, r.achievements);
  state.atlasSeen = { ...r.atlasSeen, ...state.atlasSeen };
  state.dailyChallenge = { ...r.dailyChallenge, ...state.dailyChallenge };
  const st = state.stats;
  for (const k of ['answered', 'correct', 'quizzes', 'perfect', 'bestCombo']) st[k] = Math.max(st[k] || 0, r.stats[k] || 0);
  for (const [sk, v] of Object.entries(r.stats.skills || {})) {
    const mine = (st.skills[sk] ||= { answered: 0, correct: 0 });
    mine.answered = Math.max(mine.answered, v.answered || 0);
    mine.correct = Math.max(mine.correct, v.correct || 0);
  }
  for (const [skill, items] of Object.entries(r.mastery || {})) {
    const mine = (state.mastery[skill] ||= {});
    for (const [id, e] of Object.entries(items)) if (!mine[id] || (e.t || 0) > (mine[id].t || 0)) mine[id] = e;
  }
  const changed = JSON.stringify(exportProgress()) !== before;
  if (changed) save();
  return changed;
}

/** Use the account's progress instead of this device's (settings stay). */
export function replaceProgress(remote) {
  const settings = { ...state.settings };
  state = migrate(merge(fresh(), JSON.parse(JSON.stringify(remote || {}))));
  state.settings = settings;
  save();
}

export function resetAll() {
  const settings = { ...state.settings };
  const owner = state.owner;
  state = fresh();
  state.settings = settings;
  state.owner = owner; // resetting while signed in resets the account too (sync pushes the empty progress)
  save();
}

/** Signing out: this device goes back to a blank guest (the progress is safe in the account). */
export function clearForGuest() {
  const settings = { ...state.settings };
  state = fresh();
  state.settings = settings;
  save();
}

/* ------------------------------------------------------------------ settings */

export const setting = (k) => state.settings[k];
export function setSetting(k, v) {
  state.settings[k] = v;
  save();
  emit('settings', state.settings);
}

/* ------------------------------------------------------------------ activity */

function countActivity() {
  const t = todayKey();
  state.activity[t] = (state.activity[t] || 0) + 1;
}

/* ------------------------------------------------------------------ answers + spaced repetition */

export function recordAnswer(skill, id, correct) {
  if (!skill || !id) return;
  const now = Date.now();
  const m = (state.mastery[skill] ||= {});
  const e = (m[id] ||= { b: 0, s: 0, c: 0, w: 0, t: 0, d: 0 });
  e.s++;
  if (correct) {
    e.c++;
    if (e.b < 2 || now >= e.d) e.b = Math.min(5, e.b + 1);
  } else {
    e.w++;
    e.b = Math.min(e.b, 1);
  }
  e.t = now;
  e.d = correct ? now + INTERVALS[e.b] * DAY : now;
  const sk = (state.stats.skills[skill] ||= { answered: 0, correct: 0 });
  sk.answered++;
  if (correct) sk.correct++;
  state.stats.answered++;
  if (correct) state.stats.correct++;
  countActivity();
  save();
}

/** Count an answer in global stats without touching the review schedule (for modes without a skill). */
export function recordPlainAnswer(correct) {
  state.stats.answered++;
  if (correct) state.stats.correct++;
  countActivity();
  save();
}

export function masteryEntry(skill, id) {
  return state.mastery[skill]?.[id] || null;
}

/** Review status of one country for one skill: 'new' | 'learning' | 'familiar' | 'mastered'. */
export function masteryLevel(skill, id) {
  const e = masteryEntry(skill, id);
  if (!e || !e.s) return 'new';
  if (e.b >= 5) return 'mastered';
  if (e.b >= 3) return 'familiar';
  return 'learning';
}

/** Items seen before and due for review now, most overdue first. Optional id filter (array/Set). */
export function dueItems(skill, ids = null) {
  const now = Date.now();
  const allow = ids ? new Set(ids) : null;
  return Object.entries(state.mastery[skill] || {})
    .filter(([id, e]) => e.s && e.d <= now && (!allow || allow.has(id)))
    .sort((a, b) => a[1].d - b[1].d)
    .map(([id]) => id);
}

/** Items with the worst accuracy (seen at least once). */
export function weakItems(skill, n = 10, ids = null) {
  const allow = ids ? new Set(ids) : null;
  return Object.entries(state.mastery[skill] || {})
    .filter(([id, e]) => e.s && e.w > 0 && (!allow || allow.has(id)))
    .sort((a, b) => a[1].c / a[1].s - b[1].c / b[1].s || b[1].w - a[1].w)
    .slice(0, n)
    .map(([id]) => id);
}

export function totalDue(ids = null) {
  return SKILLS.reduce((n, s) => n + dueItems(s, ids).length, 0);
}

/* ------------------------------------------------------------------ quizzes + personal bests */

export const quizKey = ({ quizId, region, mode }) => `${quizId}|${region || 'world'}|${mode || ''}`;

function isBetter(r, prev) {
  const p = r.total ? r.score / r.total : 0;
  if (p !== prev.pct) return p > prev.pct;
  if (r.metric && prev.metric && r.metric.value !== prev.metric.value) {
    return r.metric.lowerIsBetter ? r.metric.value < prev.metric.value : r.metric.value > prev.metric.value;
  }
  return (r.timeMs || Infinity) < (prev.timeMs || Infinity);
}

/** Best result for a quiz+region across answer modes (for home cards). { score, total, pct, timeMs, metric, at } */
export function bestFor(quizId, region = 'world') {
  let best = null;
  for (const [k, v] of Object.entries(state.bests)) {
    const [q, rg] = k.split('|');
    if (q === quizId && rg === region && (!best || isBetter({ ...v, total: v.total }, best))) best = v;
  }
  return best;
}

export const playsFor = (quizId) =>
  Object.entries(state.plays).reduce((n, [k, v]) => (k.startsWith(quizId + '|') ? n + v : n), 0);

/**
 * Record a finished quiz. result = { quizId, region, mode, score, total, timeMs, gaveUp, metric?, maxCombo, daily?,
 * full? } — `full` = the whole region was played (achievements.fullRun), so a perfect run finishes it.
 * Returns { newBest, firstTime, prev, unlocked: [achievement defs] }
 */
export function recordQuiz(r) {
  const key = quizKey(r);
  state.plays[key] = (state.plays[key] || 0) + 1;
  state.stats.quizzes++;
  if (r.total >= 5 && r.score === r.total) state.stats.perfect++;
  state.stats.bestCombo = Math.max(state.stats.bestCombo, r.maxCombo || 0);
  const prev = state.bests[key] ? { ...state.bests[key] } : null;
  const better = !prev || isBetter(r, prev);
  if (better) {
    state.bests[key] = { score: r.score, total: r.total, pct: r.total ? r.score / r.total : 0, timeMs: r.timeMs, metric: r.metric || null, at: Date.now() };
  }
  const clearKey = `${r.quizId}|${r.region}`;
  if (r.full && !r.gaveUp && r.total > 0 && r.score === r.total && !state.cleared[clearKey]) state.cleared[clearKey] = Date.now();
  if (r.daily && !r.gaveUp && !state.dailyChallenge[todayKey()]) state.dailyChallenge[todayKey()] = { score: r.score, total: r.total };
  save();
  const unlocked = checkAchievements(r);
  return { newBest: better && !!prev, firstTime: !prev, prev, unlocked };
}

export const dailyDone = () => state.dailyChallenge[todayKey()] || null;

/* ------------------------------------------------------------------ atlas + achievements */

export function markAtlasSeen(id) {
  if (state.atlasSeen[id]) return;
  state.atlasSeen[id] = 1;
  save();
  checkAchievements(null);
}

/**
 * Credit perfect whole-region runs saved as personal bests before `cleared` existed (once per version, at boot,
 * after loadData). Unlocks quietly and returns the newly unlocked achievements.
 */
export function backfillClears() {
  if (state.clearedFrom >= 3) return [];
  for (const [k, v] of Object.entries(state.bests)) {
    const [quizId, region] = k.split('|');
    const size = fullSize(quizId, region);
    if (size == null || !v.total || v.score !== v.total || (size && v.total !== size)) continue;
    const key = `${quizId}|${region}`;
    if (!state.cleared[key]) state.cleared[key] = v.at || Date.now();
  }
  state.clearedFrom = 3;
  return checkAchievements(null, { quiet: true });
}

export function checkAchievements(result = null, { quiet = false } = {}) {
  const unlocked = [];
  for (const a of ACHIEVEMENTS) {
    if (state.achievements[a.id]) continue;
    let ok = false;
    try {
      ok = a.check(state, result);
    } catch (e) {
      console.warn('[achievements]', a.id, e);
    }
    if (ok) {
      state.achievements[a.id] = Date.now();
      unlocked.push(a);
    }
  }
  if (unlocked.length || quiet) save();
  if (!quiet) for (const a of unlocked) emit('achievement', a);
  return unlocked;
}
