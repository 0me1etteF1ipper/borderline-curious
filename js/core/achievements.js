/**
 * Achievements are about finishing modes, continent by continent (the user's design, 2026-12-13):
 *
 *  - one per mode per continent: finish the WHOLE continent in that mode, every answer right, in one run
 *    (Mystery: solve it). Tiers come from how hard that mode is and how big / unfamiliar the continent is.
 *  - "Master of <continent>": every mode finished in that continent.
 *  - World runs of each mode (platinum).
 *  - Two Godlike ones: grow the map of the whole world, and finish every mode in every continent.
 *
 * A run counts when store.recordQuiz() sees result.full (the whole region, not a practice set, list or daily; see
 * fullRun()) and score === total without giving up. It then records state.cleared['<quizId>|<region>'] = time,
 * and the checks below only read state.cleared. Old personal bests are credited once at boot (store.backfillClears,
 * using fullSize() to tell a whole-region run from a 10-question one).
 *
 * There are no streak, combo or count achievements any more (the day streak was removed at the user's request).
 * Ids must stay stable: unlocked ids are saved in players' progress.
 */
import { countriesIn } from './data.js';

export const CONTINENTS = [
  { key: 'africa', label: 'Africa', level: 2 },
  { key: 'asia', label: 'Asia', level: 2 },
  { key: 'europe', label: 'Europe', level: 1 },
  { key: 'north-america', label: 'North America', level: 1 },
  { key: 'south-america', label: 'South America', level: 0 },
  { key: 'oceania', label: 'Oceania', level: 0 },
];

/**
 * The modes, in the order they are shown. `level` is how hard a perfect continent run is (added to the continent's
 * level to pick the tier); `fixed` pins a tier; `skip` lists continents where the mode has nothing to play.
 */
export const ACH_MODES = [
  { quiz: 'countries', title: 'Roll Call', icon: 'keyboard', level: 0, desc: (r) => `Name every country in ${r}` },
  { quiz: 'find', title: 'Pinpoint', icon: 'crosshair', level: 1, desc: (r) => `Find every country in ${r} on the map` },
  { quiz: 'identify', title: 'Spotter', icon: 'target', level: 1, desc: (r) => `Name every highlighted country in ${r}` },
  { quiz: 'flags', title: 'Flag Bearer', icon: 'flag', level: 1, desc: (r) => `Name every flag in ${r}` },
  { quiz: 'capitals', title: 'Capital Gains', icon: 'landmark', level: 2, desc: (r) => `Name every capital in ${r}` },
  { quiz: 'shapes', title: 'Shape Shifter', icon: 'shapes', level: 2, desc: (r) => `Name every silhouette in ${r}` },
  { quiz: 'neighbors', title: 'Good Neighbour', icon: 'users', level: 0, desc: (r) => `Name every neighbour of every country in ${r}` },
  { quiz: 'borders', title: 'Border Patrol', icon: 'link', level: 0, skip: ['oceania'], desc: (r) => `Cover all of ${r} in Borders Blitz` },
  { quiz: 'mystery', title: 'Sherlock', icon: 'thermometer', fixed: 'bronze', desc: (r) => `Solve a Mystery Country in ${r}` },
  { quiz: 'chain', title: 'Map Maker', icon: 'layers', level: 2, desc: (r) => `Grow the whole map of ${r}` },
];

const TIERS = ['bronze', 'silver', 'gold', 'gold', 'platinum'];
export const TIER_COLORS = { bronze: '#e8a26d', silver: '#bdc1c6', gold: '#fdd663', platinum: '#a8c7fa', godlike: '#d7aefb' };

const cleared = (s, quiz, region) => !!s.cleared?.[`${quiz}|${region}`];
const modesIn = (key) => ACH_MODES.filter((m) => !m.skip?.includes(key));

function build() {
  const list = [];
  for (const c of CONTINENTS) {
    for (const m of modesIn(c.key)) {
      list.push({
        id: `${m.quiz}-${c.key}`, group: c.key, short: m.title, title: `${m.title} · ${c.label}`,
        desc: m.desc(c.label), icon: m.icon,
        tier: m.fixed || TIERS[Math.min(TIERS.length - 1, m.level + c.level)],
        check: (s) => cleared(s, m.quiz, c.key),
      });
    }
    list.push({
      id: `master-${c.key}`, group: c.key, short: `Master of ${c.label}`, title: `Master of ${c.label}`,
      desc: `Finish every mode in ${c.label}`, icon: 'award', tier: 'platinum',
      check: (s) => modesIn(c.key).every((m) => cleared(s, m.quiz, c.key)),
    });
  }
  // The whole world, one mode at a time (Grow the Map of the world is Godlike, below).
  for (const m of ACH_MODES.filter((x) => x.quiz !== 'chain' && x.quiz !== 'mystery')) {
    list.push({
      id: m.quiz === 'countries' ? 'whole-world' : `${m.quiz}-world`, group: 'world', short: m.title,
      title: m.quiz === 'countries' ? 'The Whole World' : `${m.title} · World`,
      desc: m.desc('the world'), icon: m.quiz === 'countries' ? 'globe' : m.icon, tier: 'platinum',
      check: (s) => cleared(s, m.quiz, 'world'),
    });
  }
  list.push({
    id: 'world-builder', group: 'godlike', short: 'World Builder', title: 'World Builder',
    desc: 'Grow the map of the entire world, every border and coast', icon: 'globe', tier: 'godlike',
    check: (s) => cleared(s, 'chain', 'world'),
  });
  list.push({
    id: 'godlike', group: 'godlike', short: 'Godlike', title: 'Godlike',
    desc: 'Finish every mode in every continent', icon: 'sparkles', tier: 'godlike',
    check: (s) => CONTINENTS.every((c) => modesIn(c.key).every((m) => cleared(s, m.quiz, c.key))),
  });
  return list;
}

export const ACHIEVEMENTS = build();

/** Sections for the Progress page, in order: the continents, then the world, then the two Godlike ones. */
export const ACH_GROUPS = [
  ...CONTINENTS.map((c) => ({ key: c.key, label: c.label })),
  { key: 'world', label: 'The whole world' },
  { key: 'godlike', label: 'Godlike' },
];

const ACH_QUIZZES = new Set(ACH_MODES.map((m) => m.quiz));
const ACH_REGIONS = new Set(['world', ...CONTINENTS.map((c) => c.key)]);

// Silhouettes have no outline for these (data/shapes.json), so Shapes leaves them out.
const NO_SHAPE = new Set(['VAT', 'MCO', 'SMR', 'NRU']);

/** Neighbours plays the countries with 2+ land borders (or 1+ when none has 2, as in Oceania). */
function neighbourTargets(pool) {
  const two = pool.filter((c) => c.borders.length >= 2);
  return two.length ? two : pool.filter((c) => c.borders.length >= 1);
}

/** How many countries a whole-region run draws from. */
function poolSize(quizId, region) {
  const pool = countriesIn(region);
  if (quizId === 'shapes') return pool.filter((c) => !NO_SHAPE.has(c.id)).length;
  if (quizId === 'neighbors') return neighbourTargets(pool).length;
  return pool.length;
}

/** Does this run cover the whole region (not a practice set, community list, user quiz or the daily)? */
export function fullRun(quizId, config) {
  if (!ACH_QUIZZES.has(quizId) || !ACH_REGIONS.has(config.region)) return false;
  if (config.ids || config.list || config.daily) return false;
  return config.count === 'all' || Number(config.count) >= poolSize(quizId, config.region);
}

/**
 * How many answers a whole-region run of this quiz has, to credit personal bests saved before `full` was recorded.
 * Returns 0 when any perfect best counts (quizzes that always play the whole region), or null when it can't count.
 */
export function fullSize(quizId, region) {
  if (!ACH_QUIZZES.has(quizId) || !ACH_REGIONS.has(region)) return null;
  if (['countries', 'borders', 'chain', 'mystery'].includes(quizId)) return 0;
  if (quizId === 'neighbors') return neighbourTargets(countriesIn(region)).reduce((n, c) => n + c.borders.length, 0);
  return poolSize(quizId, region);
}
