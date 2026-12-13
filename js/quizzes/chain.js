/* global topojson */
/**
 * Engine: Grow the Map (chain). Build a map from nothing by naming border PAIRS on a blank canvas.
 *
 * The map starts empty (WorldMap { blank: true }: no sphere, graticule, countries or territories). Every answer is a
 * pair from loadPairs():
 *   - two neighbouring countries ("France Germany") → their shared border line is drawn ('land'; 'touch' = a dot);
 *   - a country and a water body ("Spain Atlantic") → that country's coastline on that water is drawn ('coast';
 *     'dot' = Tuvalu). Sea names count as their ocean ("Spain Mediterranean" = Atlantic, and we say so).
 * The first pair can be anything in the quiz; after that a pair must touch your map (one of its two members is
 * already drawn). Oceans connect landmasses: "Spain Atlantic", then "Atlantic Brazil". If a custom country list
 * (config.ids) splits into separate pieces, a new piece can start anywhere once nothing touches the map.
 * When all of a country's pairs are named it is complete: filled ('found'), labelled and pulsed.
 *
 * Pool: config.ids or the region. Quiz pairs = land/touch pairs with both countries in the pool + coast/dot pairs of
 * pool countries; total = number of quiz pairs. The map is the flat Mercator map (like the Shapes silhouettes). In a
 * region quiz, a country's outlying parts outside the region's view (P.far: the Canaries and Azores in Europe, French
 * Guiana) are neither drawn nor filled, and a pair with nothing left to draw in view (Russia + Pacific in Europe) is
 * not part of the quiz. Score = pairs named. Give up / time up draw the remaining pairs
 * dashed, fill incomplete countries as missed, then finish.
 *
 * Typing (one box): the two names in any order with or without a separator ("France, Germany", "france-germany",
 * "francegermany", "UK Ireland"); the parser tries explicit separators, then word splits, then character splits, and
 * prefers a new pair touching your map. Auto-accept as soon as one new pair is named, even when the last name could
 * still grow into another valid pair ("Chad Niger" counts at once); typing on carries over, so "…ia" then counts
 * "Chad Nigeria" too, like "UK" / "Ukraine" in js/quiz/answer-input.js (whose absorb logic is mirrored here).
 * Enter also forgives one small typo per name. Two-step entry: Enter on a single name that is on your map makes it an
 * anchor chip ("France +"); the next name completes the pair. Backspace in the empty box or a tap removes it.
 */
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo, REGIONS, REGION_VIEWS, countriesIn, flagUrl, loadPairs, mapOptionsForRegion, pairGeometry, regionOf } from '../core/data.js';
import { WorldMap } from '../map/worldmap.js';
import { ANSWER_WAIT_MS, explainNonCountry } from '../quiz/answer-input.js';
import { keysOf, norm } from '../core/match.js';
import { mulberry32 } from '../core/rng.js';
import { confetti } from '../core/fx.js';

const GRACE_MS = 1600; // how long the rest of an already-accepted name keeps being absorbed
const COMBO_DECAY_MS = 15000;
const FOLLOW_MAX_SCALE = 6;
const FOLLOW_PAUSE_MS = 10000; // after the player pans or zooms, the camera stops following for a while
const HINT_MS = 2500;
const FINISH_MS = 1400; // pause on the finished map before the results
const REVEAL_MS = 3200; // pause on the revealed map (give up / time up) before the results
const LOG_MAX = 40;

const WATER = '~'; // node keys: country id ('FRA') or '~' + water id ('~ATL'): India and the Indian Ocean are both IND
const isWater = (node) => node[0] === WATER;
const pk = (x, y) => (x < y ? `${x}|${y}` : `${y}|${x}`);
const SEP = /\s*(?:[,;/+&|–—-]|\band\b)\s*/gi;
const RANK = { new: 0, already: 1, far: 2, outside: 3, none: 4, waters: 5 };
const byRank = (x, y) => x.r - y.r || x.fixes - y.fixes || x.tier - y.tier;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** Candidate split points of a pair: [explicit separators, word gaps, character gaps], each a list of [left, right]. */
function splitsOf(text) {
  const s = text.trim();
  const tiers = [[], [], []];
  const seen = new Set();
  const add = (tier, l, r) => {
    l = l.trim();
    r = r.trim();
    if (!l || !r || seen.has(l + '\u0000' + r)) return;
    seen.add(l + '\u0000' + r);
    tiers[tier].push([l, r]);
  };
  for (const m of s.matchAll(SEP)) add(0, s.slice(0, m.index), s.slice(m.index + m[0].length));
  for (const m of s.matchAll(/\s+/g)) add(1, s.slice(0, m.index), s.slice(m.index + m[0].length));
  for (let i = 1; i < s.length; i++) if (/\S/.test(s[i - 1]) && /\S/.test(s[i])) add(2, s.slice(0, i), s.slice(i));
  return tiers;
}

export default {
  start(stage, { quiz, config, session }) {
    let destroyed = false;
    let game = null;
    const holder = h('div.chain-loading');
    stage.append(holder);

    const showLoading = () => holder.replaceChildren(h('div.empty-state',
      h('div.chain-spinner', { 'aria-hidden': 'true' }),
      h('p.muted', { role: 'status' }, 'Loading borders…')));
    const boot = () => {
      showLoading();
      loadPairs().then((P) => {
        if (destroyed) return;
        try {
          game = play(stage, { quiz, config, session, P });
          holder.remove();
        } catch (err) {
          console.error(err);
          if (!holder.isConnected) stage.append(holder);
          holder.replaceChildren(h('div.empty-state',
            h(`div.hud-icon.hue-${quiz.hue}`, icon('layers', { size: 22 })),
            h('h2', 'This map could not be built'),
            h('p.muted', String(err.message || err)),
            h('a.btn.btn-primary', { href: '#/' }, icon('home', { size: 16 }), 'Home')));
        }
      }, () => {
        if (destroyed) return;
        holder.replaceChildren(h('div.empty-state',
          h(`div.hud-icon.hue-${quiz.hue}`, icon('layers', { size: 22 })),
          h('h2', 'The borders could not load'),
          h('p.muted', 'Check your connection, then try again.'),
          h('button.btn.btn-primary', { type: 'button', onclick: boot }, icon('refresh', { size: 16 }), 'Try again')));
      });
    };
    boot();

    return {
      destroy() {
        destroyed = true;
        if (game) game.destroy();
        game = null;
      },
    };
  },
};

function play(stage, { quiz, config, session, P }) {
  const custom = !!(config.ids && config.ids.length);
  const regionLabel = regionOf(config.region).label;
  const pool = custom ? [...new Set(config.ids)].map((id) => geo.byId.get(id)).filter(Boolean) : countriesIn(config.region);
  const poolIds = new Set(pool.map((c) => c.id));
  const rand = mulberry32(config.seed);

  /* ---------- outlying parts: in a region quiz, islands far from their country and outside the view are left out */
  // Only the built-in region quizzes: a custom list (config.ids) may span regions whatever config.region says.
  const view = !custom && config.region && config.region !== 'world' ? REGION_VIEWS[config.region]?.bbox || null : null;
  /** Is [lon, lat] inside the region's view (grown by `margin` degrees)? Oceania's view runs past 180°. */
  const inView = ([lon, lat], margin = 0) => {
    const [[x0, y0], [x1, y1]] = view;
    if (lon < x0 - margin) lon += 360;
    return lon >= x0 - margin && lon <= x1 + margin && lat >= y0 - margin && lat <= y1 + margin;
  };
  const topoGeoms = geo.topo.objects.countries.geometries;
  const polysOf = (g) => (g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : []);
  const hiddenArcs = new Set();
  const hiddenParts = new Map(); // country id → Set of 'geometry:polygon' keys left out of this map
  if (view) {
    for (const [id, gi, pi, centre] of P.far) {
      if (!poolIds.has(id) || inView(centre)) continue;
      for (const ring of polysOf(topoGeoms[gi])[pi] || []) for (const a of ring) hiddenArcs.add(a < 0 ? ~a : a);
      if (!hiddenParts.has(id)) hiddenParts.set(id, new Set());
      hiddenParts.get(id).add(`${gi}:${pi}`);
    }
  }
  /** Does a pair's geometry reach into the view at all? */
  const touchesView = (g) => {
    if (!view || !g) return true;
    if (g.type === 'Point') return inView(g.coordinates, 2);
    return g.coordinates.some((line) => line.some((pt) => inView(pt, 2)));
  };

  /* ---------- the pairs of this quiz */
  const all = new Map(); // canonical key → pair record (every pair in the world, for explanations)
  const quizPairs = [];
  const pairsOf = new Map(); // node → quiz pair records
  for (const p of P.pairs) {
    const coast = p.kind === 'coast' || p.kind === 'dot';
    const a = p.a;
    const b = coast ? WATER + p.b : p.b;
    const countries = coast ? [a] : [a, b];
    const rec = { p, k: pk(a, b), a, b, kind: p.kind, coast, countries, inQuiz: countries.every((id) => poolIds.has(id)) };
    all.set(rec.k, rec);
    if (!rec.inQuiz) continue;
    rec.geom = pairGeometry(p, hiddenArcs);
    if (!rec.geom || !touchesView(rec.geom)) {
      // Real, but nothing of it to draw in this region (Russia's Pacific coast in a Europe quiz).
      rec.inQuiz = false;
      rec.offView = true;
      continue;
    }
    quizPairs.push(rec);
    for (const n of [a, b]) {
      if (!pairsOf.has(n)) pairsOf.set(n, []);
      pairsOf.get(n).push(rec);
    }
  }
  const total = quizPairs.length;
  const quizCountries = pool.filter((c) => pairsOf.has(c.id));
  const watersInPlay = P.waters.filter((w) => pairsOf.has(WATER + w.id));
  const totalLand = quizPairs.filter((r) => !r.coast).length;
  const totalCoast = total - totalLand;

  if (!total) return emptyState(stage, { quiz, config, custom, regionLabel });

  /* ---------- names */
  const waterOf = (node) => P.waterById.get(node.slice(1));
  const nameOf = (node) => (isWater(node) ? waterOf(node).name : geo.byId.get(node)?.name || node);
  const theName = (node) => (isWater(node) ? `the ${nameOf(node)}` : nameOf(node));
  const pairLabel = (rec) => (rec.coast ? `${nameOf(rec.a)} + ${nameOf(rec.b)}` : `${nameOf(rec.a)}–${nameOf(rec.b)}`);
  /** The pair as the player typed it ("France–Germany"); a coast always reads country first. */
  const labelOf = (cand) => (cand.rec.coast ? pairLabel(cand.rec) : `${nameOf(cand.a.node)}–${nameOf(cand.b.node)}`);
  const orNames = (nodes) => {
    const names = [...new Set(nodes)].map(nameOf);
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names[0] || '';
  };
  const matcherOf = (node) => (isWater(node) ? { m: P.waterMatcher, id: node.slice(1) } : { m: geo.countryMatcher, id: node });

  /** "The Mediterranean" when the player named a sea of this water, else null. */
  function seaOf(text, wid) {
    const w = P.waterById.get(wid);
    const typed = new Set(keysOf(text, true));
    const own = [w.name, w.short, ...w.aliases].some((n) => keysOf(n, true).some((k) => typed.has(k)));
    if (own) return null;
    return w.seas.find((s) => keysOf(s, true).some((k) => typed.has(k))) || text.trim();
  }
  const seaNote = (ent) => {
    if (!ent || !ent.sea) return null;
    const the = /^\S+ Bay$/.test(ent.sea) ? '' : 'The ';
    return `${the}${the ? ent.sea : cap(ent.sea)} is part of ${theName(ent.node)}.`;
  };

  /** Everything a piece of text names: countries (all of them) and waters. */
  function resolve(text) {
    if (!norm(text)) return [];
    const out = geo.countryMatcher.matchAll(text).map((id) => ({ node: id, sea: null, fuzzy: false }));
    for (const id of P.waterMatcher.matchAll(text)) out.push({ node: WATER + id, sea: seaOf(text, id), fuzzy: false });
    return out;
  }
  /** One clearly-closest country or water for a near-miss spelling ("Germny", "Atlantik"). */
  function resolveFuzzy(text) {
    const c = geo.countryMatcher.fuzzy(text);
    const w = P.waterMatcher.fuzzy(text);
    if (c && (!w || c.dist <= w.dist)) return [{ node: c.id, sea: null, fuzzy: true }];
    if (w) return [{ node: WATER + w.id, sea: null, fuzzy: true }];
    return [];
  }

  /* ---------- state */
  const named = new Set(); // canonical keys
  const onMap = new Map(); // node → named pairs that include it
  const leftOf = new Map(quizCountries.map((c) => [c.id, pairsOf.get(c.id).length])); // unnamed pairs per country
  const complete = new Set();
  const coastsOn = new Map(); // water node → named coasts
  const hinted = new Set();
  const timers = new Set();
  let namedLand = 0;
  let frontier = [];
  let openMode = false; // nothing touches the map any more but pairs remain (separate pieces): start anywhere
  let anchor = null; // { node, sea }
  let phase = 'play'; // 'play' | 'reveal' | 'done'
  let revealGaveUp = false;
  let ended = false;
  let lastCorrect = performance.now();
  let userMovedAt = -Infinity;
  let hintEl = null;

  const isOn = (node) => (onMap.get(node) || 0) > 0;
  const unnamed = (node) => (pairsOf.get(node) || []).filter((r) => !named.has(r.k)).length;
  const addable = (rec) => !named.has(rec.k) && (!named.size || openMode || isOn(rec.a) || isOn(rec.b));

  function classify(x, y) {
    if (x === y) return null;
    if (isWater(x) && isWater(y)) return 'waters';
    const rec = all.get(pk(x, y));
    if (!rec) return 'none';
    if (!rec.inQuiz) return 'outside';
    if (named.has(rec.k)) return 'already';
    return addable(rec) ? 'new' : 'far';
  }

  /* ---------- examples from this quiz ("France Germany", "Spain Atlantic") */
  const lands = quizPairs.filter((r) => !r.coast);
  const coasts = quizPairs.filter((r) => r.coast);
  const exLand = lands.length ? lands[Math.floor(rand() * lands.length)] : null;
  const exCoast = coasts.find((r) => exLand && exLand.countries.includes(r.a)) || coasts[Math.floor(rand() * coasts.length)] || null;
  const exText = (rec) => (rec.coast ? `${nameOf(rec.a)} ${waterOf(rec.b).short}` : `${nameOf(rec.a)} ${nameOf(rec.b)}`);
  const firstPlaceholder = exLand ? `Two neighbours, e.g. ${exText(exLand)}` : exCoast ? `A country + its ocean, e.g. ${exText(exCoast)}` : 'Two neighbours, or a country and its ocean';

  /* ---------- layout */
  const input = h('input.answer-input', {
    type: 'text', placeholder: firstPlaceholder, autocomplete: 'off', autocorrect: 'off',
    autocapitalize: 'off', spellcheck: false, enterkeyhint: 'go', 'aria-label': 'Two neighbours, or a country and an ocean',
  });
  const keep = (e) => e.preventDefault(); // buttons next to the box must not steal focus (keeps phone keyboards open)
  const anchorBtn = h('button.chain-anchor', { type: 'button', hidden: true, onpointerdown: keep });
  const addBtn = h('button.btn.btn-secondary.chain-btn', { type: 'button', title: 'Add the pair (Enter)', 'aria-label': 'Add the pair', onpointerdown: keep },
    icon('plus', { size: 18 }));
  const hintBtn = h('button.btn.btn-ghost.chain-btn.chain-hint-btn', { type: 'button', title: 'Show a pair you can add (resets your in-a-row count)', 'aria-label': 'Hint', onpointerdown: keep },
    icon('lightbulb', { size: 18 }), h('span.chain-btn-text', 'Hint'));
  const feedback = h('div.answer-feedback.chain-feedback', { 'aria-live': 'polite' });

  const mapBox = h('div.chain-map');
  const canAddText = h('span');
  const canAddChip = h('div.chain-canadd', h('i.chain-canadd-dot'), canAddText);
  const blankNote = h('div.chain-blank',
    h('div.chain-blank-icon', icon('map', { size: 26 })),
    h('b', 'Your map is blank'),
    h('span', 'Name two neighbours to draw their border, or a country and its ocean for its coast.'));
  const mapWrap = h('div.chain-mapwrap', mapBox, canAddChip, blankNote);

  const countEl = h('span.chain-count', '0');
  const pctEl = h('span.chain-pct', '0%');
  const barFill = h('i');
  const bar = h('div.chain-bar', { role: 'progressbar', 'aria-label': 'Pairs named', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': '0' }, barFill);
  const landEl = h('b', `0 / ${totalLand}`);
  const coastEl = h('b', `0 / ${totalCoast}`);
  const doneEl = h('b', `0 / ${quizCountries.length}`);
  const nowEl = h('b', '0');
  const watersEl = h('div.chain-waters');
  const logEmpty = h('li.chain-log-empty', 'Every pair you name shows up here.');
  const logList = h('ol.chain-log', { 'aria-label': 'Pairs named, newest first' }, logEmpty);

  const side = h('aside.chain-side', { 'aria-label': 'Map progress' },
    h('section.chain-progress',
      h('div.chain-title', icon('layers', { size: 15 }), 'Your map'),
      h('div.chain-progress-head', h('div', countEl, h('span.chain-of', ` / ${total} pairs`)), pctEl),
      bar,
      h('div.chain-stats',
        totalLand ? h('span.chain-stat', h('i.chain-swatch.chain-kind-land'), 'Borders ', landEl) : null,
        totalCoast ? h('span.chain-stat', h('i.chain-swatch.chain-kind-coast'), 'Coasts ', coastEl) : null,
        h('span.chain-stat', icon('check', { size: 13 }), 'Countries ', doneEl),
        h('span.chain-stat', icon('plus', { size: 13 }), 'Can add ', nowEl))),
    h('section.chain-waters-wrap', h('div.chain-title', icon('anchor', { size: 15 }), 'Oceans on your map'), watersEl),
    h('section.chain-log-wrap', h('div.chain-title', icon('link', { size: 15 }), 'Recent pairs'), logList),
    h('p.chain-tip', icon('info', { size: 14 }),
      h('span', 'Every answer is a pair: two neighbours draw their border, a country and its ocean draw its coast. Oceans carry you across the sea.')));

  stage.append(h('div.chain',
    h('div.chain-main',
      h('div.answer-bar.chain-bar-row',
        h('div.answer-field.chain-field', { onclick: (e) => { if (!e.target.closest('button, input')) input.focus(); } },
          h('span.chain-field-icon', icon('keyboard', { size: 18 })), anchorBtn, input),
        addBtn, hintBtn),
      feedback,
      mapWrap),
    side));

  /* ---------- map */
  const map = new WorldMap(mapBox, {
    ...mapOptionsForRegion(config.region),
    projection: 'mercator',
    blank: true,
    interactive: false,
    graticule: false,
    maxZoom: 30,
  });
  // Zoom limits are in map units; a phone draws the map ~2.5x smaller, so allow proportionally more zoom there.
  const maxFollow = () => FOLLOW_MAX_SCALE / Math.min(1, map.px || 1);
  const frameStart = (duration) => {
    if (custom) map.fitIds(quizCountries.map((c) => c.id), { duration, maxScale: maxFollow() });
    else map.focusRegion(config.region, { duration });
  };
  frameStart(0);
  // Countries with hidden outlying parts fill without them.
  for (const [id, parts] of hiddenParts) {
    const keep = [];
    topoGeoms.forEach((g, gi) => {
      if (g.id === id) polysOf(g).forEach((poly, pi) => parts.has(`${gi}:${pi}`) || keep.push({ type: 'Polygon', arcs: poly }));
    });
    if (keep.length) map.setShape(id, topojson.merge(geo.topo, keep));
  }
  map.zoom.on('zoom.chain', (e) => {
    if (e.sourceEvent) userMovedAt = performance.now();
  });
  const onMapControl = (e) => {
    if (e.target.closest('.map-controls')) userMovedAt = performance.now();
  };
  mapBox.addEventListener('click', onMapControl);
  const following = () => performance.now() - userMovedAt >= FOLLOW_PAUSE_MS;
  const mapIds = () => [...onMap.keys()].filter((n) => !isWater(n));
  function follow() {
    const ids = mapIds();
    if (following() && ids.length) map.fitIds(ids, { duration: 800, maxScale: maxFollow() });
  }
  /** The zoom fitIds() will settle on for these countries (same maths), so a drawing line is measured at its end size. */
  function fitScale(ids) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const id of ids) {
      const x = map.base.byId.get(id);
      const b = x && (x.mainBounds || (x.xy && [x.xy, x.xy]));
      if (!b) continue;
      x0 = Math.min(x0, b[0][0]); y0 = Math.min(y0, b[0][1]);
      x1 = Math.max(x1, b[1][0]); y1 = Math.max(y1, b[1][1]);
    }
    if (!Number.isFinite(x0)) return map.k;
    const dx = (x1 - x0) * 1.16 + 10;
    const dy = (y1 - y0) * 1.16 + 10;
    const { vw, vh } = map.view || { vw: map.W, vh: map.H }; // the visible map area (taller on phones)
    return Math.max(1, Math.min(maxFollow(), 0.9 / Math.max(dx / vw, dy / vh)));
  }
  /**
   * Draw-in animation for a new line. The stroke doesn't scale with zoom (non-scaling-stroke), so the dash is in screen
   * pixels: measure the line on screen (at the larger of the current and the upcoming zoom) and let CSS run the dash
   * from hidden to drawn. The dash only exists inside the keyframes, so the finished line is always solid.
   */
  function drawIn(el, ids) {
    if (!el) return;
    if (el.tagName === 'path') {
      const ctm = map.svg.node().getScreenCTM();
      const k = Math.max(map.k, following() ? fitScale([...mapIds(), ...ids]) : map.k);
      const len = Math.ceil(el.getTotalLength() * (ctm ? ctm.a : 1) * k) + 4;
      el.style.setProperty('--chain-len', `${len}px`);
    }
    el.classList.add('chain-new');
  }

  /* ---------- session */
  session.begin({
    total,
    timeLimit: config.timed ? config.timeLimit : null,
    onTimeUp: () => reveal(false),
    showCombo: true,
    scoreLabel: 'Pairs named',
  });
  session.onGiveUp = () => {
    if (phase === 'play') reveal(true);
    else end(phase === 'reveal' ? revealGaveUp : false); // a second click skips the wait
  };
  const decay = setInterval(() => {
    if (!session.isPaused && session.combo > 0 && performance.now() - lastCorrect > COMBO_DECAY_MS) session.breakCombo();
  }, 500);

  /* ---------- helpers */
  const later = (fn, ms) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
    return t;
  };
  const say = (parts, cls = '') => {
    feedback.className = 'answer-feedback chain-feedback ' + cls;
    feedback.replaceChildren(h('span', parts));
  };
  const shake = () => {
    input.classList.remove('shake');
    void input.offsetWidth;
    input.classList.add('shake');
  };
  const isActive = () => !ended && phase === 'play' && !session.isPaused;

  /* ---------- typing: wait + absorb (mirrors js/quiz/answer-input.js) */
  let waitTimer = null;
  // The name just accepted, while more of it may still be typed: { m, id, typed, prefix, longer }. `longer` = other
  // nodes whose name starts the same and would make another pair with the same first name ("Niger" → Nigeria);
  // `prefix` = the text before that name ("Chad "), so typing on into a longer one rebuilds the whole pair.
  let grace = null;
  let graceTimer = null;
  const clearWait = () => {
    clearTimeout(waitTimer);
    waitTimer = null;
  };
  const waitThenCheck = () => {
    clearWait();
    waitTimer = setTimeout(() => check(true, true), ANSWER_WAIT_MS);
  };
  const endGrace = (clearText) => {
    clearTimeout(graceTimer);
    graceTimer = null;
    if (clearText && grace) input.value = '';
    grace = null;
    input.classList.remove('is-continuing');
  };
  /** A longer name the accepted one is growing into ("Niger" + "ia" → Nigeria), or null. */
  const longerOf = (combined) => (grace ? grace.longer.find((node) => {
    const { m, id } = matcherOf(node);
    return m.continuation(combined, id);
  }) || null : null);
  const refreshGrace = () => {
    clearTimeout(graceTimer);
    graceTimer = setTimeout(() => {
      // A pause half-way into a longer name: put the whole pair back in the box so it can be finished.
      const combined = grace ? grace.typed + input.value : '';
      if (grace && input.value && !grace.m.continuation(combined, grace.id) && longerOf(combined)) {
        const text = grace.prefix + combined;
        endGrace(false);
        input.value = text;
      } else endGrace(true);
    }, GRACE_MS);
  };
  /**
   * Clear the box; if the last name typed can still grow ("Czech" → "…Republic"), absorb the rest of it. With
   * `longer` (other nodes that name could grow into) and `prefix`, typing on into one of them makes that pair.
   */
  function settle(cand, exact, longer = [], prefix = null) {
    clearWait();
    endGrace(false);
    input.value = '';
    if (!exact || !cand) return;
    const { m, id } = matcherOf(cand.b.node);
    const carry = prefix != null && !/\s$/.test(cand.rightText) ? longer : [];
    if (carry.length || m.canContinue(cand.rightText, id)) {
      grace = { m, id, typed: cand.rightText, prefix: prefix || '', longer: carry };
      refreshGrace();
    }
  }
  function absorb(force) {
    if (!grace) return false;
    const { m, id, typed } = grace;
    const combined = typed + input.value;
    const state = m.continuation(combined, id);
    const longer = state ? null : longerOf(combined);
    if (longer) {
      // "Chad Niger" + "ia": once it's a whole name, or on Enter, read the full pair ("Chad Nigeria") as usual.
      const { m: lm, id: lid } = matcherOf(longer);
      if (force || lm.continuation(combined, lid) === 'complete') {
        const text = grace.prefix + combined;
        endGrace(false);
        input.value = text;
        return false;
      }
      input.classList.add('is-continuing');
      refreshGrace();
      return true;
    }
    if (!state) {
      // They moved on to the next pair: keep only what follows the longest complete name.
      const v = input.value;
      let cut = 0;
      for (let i = v.length - 1; i > 0; i--) {
        if (m.continuation(typed + v.slice(0, i), id) === 'complete') {
          cut = i;
          break;
        }
      }
      endGrace(false);
      input.value = v.slice(cut);
      return false;
    }
    if (force || (state === 'complete' && !m.canContinue(combined, id))) {
      endGrace(true);
      return true;
    }
    input.classList.add('is-continuing');
    refreshGrace();
    return true;
  }

  /* ---------- parsing */
  function pairCands(lefts, rights, rightText, tier) {
    const out = [];
    for (const a of lefts) {
      for (const b of rights) {
        const cls = classify(a.node, b.node);
        if (!cls) continue;
        out.push({ a, b, cls, r: RANK[cls], tier, fixes: (a.fuzzy ? 1 : 0) + (b.fuzzy ? 1 : 0), rightText, rec: all.get(pk(a.node, b.node)) || null });
      }
    }
    return out;
  }

  /** What the box says: { cands } (pair readings, best first), { single } (one name), or null. */
  function interpret(text) {
    if (anchor) {
      const ents = resolve(text);
      if (ents.length) {
        const c = pairCands([anchor], ents, text, -1);
        if (c.length) return { cands: c.sort(byRank), anchored: true };
        return { self: true }; // only the anchor's own name so far (it may still grow: "Niger" → "Nigeria")
      }
    } else {
      const whole = resolve(text);
      if (whole.length) return { single: whole };
    }
    const cands = [];
    const tail = /\s$/.test(text) ? ' ' : ''; // a trailing space means the last name is finished ("Chad Niger ")
    splitsOf(text).forEach((splits, tier) => {
      for (const [l, r] of splits) {
        const L = resolve(l);
        if (!L.length) continue;
        const R = resolve(r);
        if (R.length) cands.push(...pairCands(L, R, r + tail, tier));
      }
    });
    return cands.length ? { cands: cands.sort(byRank) } : null;
  }

  /** The text before the last name ("Chad " in "Chad Niger"), or null when the box doesn't end with it. */
  function prefixOf(text, rightText) {
    const s = text.trim();
    const r = rightText.trim();
    return r && s.endsWith(r) ? s.slice(0, s.length - r.length) : null;
  }

  /** Other names the last-typed text could still become that would form a pair with `ok(class)`. */
  function stillGrowing(cand, ok) {
    const left = cand.a.node;
    const text = cand.rightText;
    const self = cand.b.node;
    const cPool = new Set(geo.countries.map((c) => c.id).filter((id) => id !== self && ok(classify(left, id))));
    const wPool = new Set(P.waters.map((w) => w.id).filter((id) => WATER + id !== self && ok(classify(left, WATER + id))));
    const out = [];
    if (cPool.size && geo.countryMatcher.isAmbiguous(text, isWater(self) ? null : self, cPool)) {
      out.push(...geo.countryMatcher.extensions(text, cPool, self));
    }
    if (wPool.size && P.waterMatcher.isAmbiguous(text, isWater(self) ? self.slice(1) : null, wPool)) {
      out.push(...P.waterMatcher.extensions(text, wPool, self.slice(1)).map((id) => WATER + id));
    }
    return out;
  }

  function check(force = false, fromTimer = false) {
    if (!isActive()) return;
    if (absorb(force)) return;
    const text = input.value;
    if (!norm(text)) {
      clearWait();
      if (text && !text.trim()) input.value = ''; // stray spaces after an answer: keep the box clean
      return;
    }
    const res = interpret(text);
    if (res && res.cands) {
      handle(res.cands, force, fromTimer);
      return;
    }
    if (res && res.single) {
      if (force && !fromTimer) {
        clearWait();
        single(res.single, text, false);
      }
      return;
    }
    if (res && res.self) {
      if (force && !fromTimer) {
        clearWait();
        say([h('b', nameOf(anchor.node)), ' is already in the pair: now name ', isWater(anchor.node) ? 'a country on its coast.' : 'a neighbour or its ocean.'], 'is-info');
      }
      return;
    }
    if (!force || fromTimer) return; // still typing: unknown text is only judged on Enter
    clearWait();
    enterFallback(text);
  }

  function handle(cands, force, fromTimer) {
    const best = cands[0];
    if (best.cls === 'new') {
      const fresh = cands.filter((c) => c.cls === 'new');
      if (new Set(fresh.map((c) => c.rec.k)).size > 1) {
        // A shared name ("Angola Congo": both Congos border Angola).
        if (force) {
          clearWait();
          const seen = new Set();
          const labels = fresh.filter((c) => !seen.has(c.rec.k) && seen.add(c.rec.k)).map(labelOf);
          say([`Did you mean ${labels.slice(0, -1).join(', ')} or ${labels[labels.length - 1]}? Add a little more.`], 'is-info');
        } else waitThenCheck();
        return;
      }
      // Accept at once, even if the last name could still grow into another pair ("Chad Niger" / "Chad Nigeria"):
      // typing on carries over into it. Enter means "this one", so nothing carries then.
      const longer = force ? [] : stillGrowing(best, (cls) => cls === 'new' || cls === 'already');
      settle(best, true, longer, best.tier >= 0 ? prefixOf(input.value, best.rightText) : null);
      accept(best, 'exact');
      return;
    }
    if (best.cls === 'already') {
      if (force || !stillGrowing(best, (cls) => cls === 'new').length) {
        settle(best, true);
        report(best);
      } else waitThenCheck();
      return;
    }
    const couldGrow = stillGrowing(best, (cls) => cls && cls !== 'waters').length > 0;
    if (force && (!couldGrow || !fromTimer)) {
      settle(null, false);
      report(best);
    } else if (!force && !couldGrow) waitThenCheck();
  }

  /** Enter on one name: make it the anchor, or explain why it can't be one. */
  function single(ents, text, fuzzy) {
    const ok = ents.filter((e) => unnamed(e.node) > 0 && (!named.size || openMode || isOn(e.node)));
    if (ok.length === 1) {
      setAnchor(ok[0], fuzzy);
      return;
    }
    if (ok.length > 1) {
      say([`“${text.trim()}” could be ${orNames(ok.map((e) => e.node))}. Add a little more.`], 'is-info');
      return;
    }
    const e = ents[0];
    const node = e.node;
    const note = seaNote(e);
    let msg;
    if (isWater(node) && !pairsOf.has(node)) msg = `No country in this quiz touches ${theName(node)}.`;
    else if (!isWater(node) && !pairsOf.has(node)) msg = outsideMsg(node);
    else if (!unnamed(node)) {
      msg = isWater(node) ? `Every coast on ${theName(node)} is already drawn.` : `${nameOf(node)} is complete: all its borders are drawn.`;
    } else {
      msg = isWater(node)
        ? `${cap(theName(node))} isn't on your map yet. Pair it with a country on its coast that is.`
        : `${nameOf(node)} isn't on your map yet. Pair it with a neighbour or an ocean that is.`;
    }
    input.value = '';
    say([icon('info', { size: 16 }), ' ', msg, note ? ` ${note}` : null], 'is-warn');
  }

  function outsideMsg(id) {
    const c = geo.byId.get(id);
    if (!c) return 'That isn\'t in this quiz.';
    if (poolIds.has(id)) return `${c.name} has no border or coast to draw in this quiz.`;
    return custom ? `${c.name} isn't in this quiz.` : `${c.name} isn't in this quiz: it's in ${c.continent}.`;
  }

  /** Enter on text that isn't an exact pair or name: forgive small typos, else explain. */
  function enterFallback(text) {
    // One small typo per name.
    const cands = [];
    if (anchor) {
      const ents = resolveFuzzy(text);
      if (ents.length) cands.push(...pairCands([anchor], ents, text, -1));
    } else {
      const squashed = !/\s/.test(text.trim()) && text.trim().length <= 40;
      splitsOf(text).forEach((splits, tier) => {
        if (tier === 2 && !squashed) return;
        for (const [l, r] of splits) {
          const L = resolve(l).length ? resolve(l) : resolveFuzzy(l);
          if (!L.length) continue;
          const R = resolve(r).length ? resolve(r) : resolveFuzzy(r);
          if (R.length) cands.push(...pairCands(L, R, r, tier));
        }
      });
    }
    cands.sort(byRank);
    const best = cands[0];
    if (best && best.r <= RANK.outside) {
      settle(null, false);
      if (best.cls === 'new') accept(best, 'fuzzy');
      else report(best);
      return;
    }
    if (!anchor) {
      const one = resolveFuzzy(text);
      if (one.length) {
        single(one, text, true);
        return;
      }
    }
    // Well-known non-countries ("England", "Greenland"), alone or as one half of a pair.
    let note = explainNonCountry(text);
    if (!note) {
      for (const [l, r] of splitsOf(text).slice(0, 2).flat()) {
        note = (resolve(l).length && explainNonCountry(r)) || (resolve(r).length && explainNonCountry(l)) || null;
        if (note) break;
      }
    }
    if (note) {
      input.value = '';
      say([icon('info', { size: 16 }), ' ', note], 'is-warn');
      return;
    }
    const near = new Set(geo.countryMatcher.near(text));
    for (const [l, r] of splitsOf(text)[1]) {
      if (resolve(l).length) for (const id of geo.countryMatcher.near(r)) near.add(id);
      else if (resolve(r).length) for (const id of geo.countryMatcher.near(l)) near.add(id);
    }
    const tips = [...near].slice(0, 3);
    say([`“${text.trim()}” isn't a country or ocean we know.`, tips.length ? ` Did you mean ${orNames(tips)}?` : ' Check the spelling?'], 'is-bad');
    shake();
  }

  /** Feedback for a real reading that isn't a new pair. No penalty: building a map is exploration. */
  function report(cand) {
    const { a, b, cls, rec } = cand;
    const notes = [seaNote(a), seaNote(b), cand.fixes ? `(Read as ${nameOf(a.node)} and ${nameOf(b.node)}.)` : null].filter(Boolean);
    let msg;
    let tone = 'is-warn';
    if (cls === 'already') {
      msg = rec.coast ? `You've already drawn ${nameOf(rec.a)}'s coast on ${theName(rec.b)}.` : `You've already drawn ${labelOf(cand)}.`;
      tone = 'is-info';
    } else if (cls === 'far') {
      msg = rec.coast
        ? `${labelOf(cand)} is a real coast, but it doesn't touch your map yet. Grow toward it, or cross an ocean.`
        : `${labelOf(cand)} is a border, but it doesn't touch your map yet. Grow toward it, or cross an ocean.`;
    } else if (cls === 'outside') {
      msg = rec.offView
        ? `${labelOf(cand)} is real, but it lies far outside ${regionLabel}, so it isn't part of this map.`
        : outsideMsg(rec.countries.find((id) => !poolIds.has(id)));
    } else if (cls === 'waters') {
      msg = 'Two waters don\'t make a pair. Pair an ocean with a country on its coast.';
    } else {
      const water = [a, b].find((e) => isWater(e.node));
      if (water) {
        const id = [a, b].find((e) => !isWater(e.node)).node;
        const coasts = [...all.values()].filter((r) => r.coast && r.a === id).map((r) => theName(r.b));
        const c = geo.byId.get(id);
        if (!coasts.length) msg = `${c.name} is landlocked, so it has no coast on ${theName(water.node)}.`;
        else {
          msg = `${c.name} doesn't touch ${theName(water.node)}. Its coast${coasts.length > 1 ? 's are' : ' is'} on ${coasts.length > 1 ? `${coasts.slice(0, -1).join(', ')} and ${coasts[coasts.length - 1]}` : coasts[0]}.`;
        }
      } else {
        msg = `${nameOf(a.node)} and ${nameOf(b.node)} don't share a border.`;
      }
    }
    say([icon(cls === 'already' ? 'check' : 'info', { size: 16 }), ' ', msg, notes.length ? ` ${notes.join(' ')}` : null], tone);
    if (cls !== 'already') shake();
  }

  /* ---------- anchor (two-step entry) */
  function setAnchor(ent, fuzzy) {
    anchor = { node: ent.node, sea: null, fuzzy: false }; // its sea note is shown now, not again with the pair
    input.value = '';
    endGrace(false);
    const node = ent.node;
    anchorBtn.replaceChildren(
      isWater(node) ? h(`i.chain-swatch.chain-ocean-${node.slice(1)}`) : h('img.flag-xs', { src: flagUrl(node), alt: '' }),
      h('span.chain-anchor-name', isWater(node) ? waterOf(node).short : nameOf(node)),
      h('span.chain-anchor-plus', '+'),
      icon('x', { size: 14 }));
    anchorBtn.setAttribute('aria-label', `Remove ${nameOf(node)} from the pair`);
    anchorBtn.title = 'Remove (Backspace)';
    anchorBtn.hidden = false;
    input.placeholder = isWater(node) ? 'a country on its coast…' : pairsOf.get(node).some((r) => r.coast) ? 'a neighbour or its ocean…' : 'a neighbour…';
    const note = seaNote(ent);
    const coastal = !isWater(node) && pairsOf.get(node).some((r) => r.coast);
    say(['Pairing with ', h('b', nameOf(node)), ': now name ', isWater(node) ? 'a country on its coast.' : coastal ? 'a neighbour or its ocean.' : 'a neighbour.',
      fuzzy ? ` (Close enough! It's spelled ${nameOf(node)}.)` : null, note ? ` ${note}` : null], 'is-info');
  }
  function clearAnchor() {
    if (!anchor) return false;
    anchor = null;
    anchorBtn.hidden = true;
    anchorBtn.replaceChildren();
    input.placeholder = named.size ? 'Name the next pair…' : firstPlaceholder;
    return true;
  }
  anchorBtn.addEventListener('click', () => {
    if (clearAnchor()) say(['Cleared. Type a pair, or one name and Enter.'], '');
    input.focus();
  });

  /* ---------- naming a pair */
  function accept(cand, how) {
    const rec = cand.rec;
    const wasEmpty = !named.size;
    named.add(rec.k);
    if (!rec.coast) namedLand++;
    const joined = [];
    for (const n of [rec.a, rec.b]) {
      if (!isOn(n)) joined.push(n);
      onMap.set(n, (onMap.get(n) || 0) + 1);
    }
    clearAnchor();
    lastCorrect = performance.now();

    // Draw it.
    const kindCls = rec.coast ? `chain-kind-coast chain-ocean-${rec.b.slice(1)}` : 'chain-kind-land';
    drawIn(map.addPath(rec.geom, { cls: `chain-line ${kindCls}` }), rec.countries);
    for (const n of joined) {
      if (!isWater(n)) continue;
      const w = waterOf(n);
      map.addMarker(w.labels?.[config.region] || w.label, { cls: `chain-water chain-ocean-${w.id}`, r: 0, label: w.name });
    }
    if (rec.coast) coastsOn.set(rec.b, (coastsOn.get(rec.b) || 0) + 1);

    // Completed countries.
    const finished = [];
    for (const id of rec.countries) {
      const n = leftOf.get(id) - 1;
      leftOf.set(id, n);
      if (n === 0) {
        complete.add(id);
        finished.push(id);
        map.setState(id, 'found');
        // Microstates show as a filled dot; their names would pile up on the neighbours' labels.
        if (!map.base.byId.get(id)?.tiny) map.addLabel(id, nameOf(id), { cls: 'chain-label' });
        map.pulse(id, { cls: 'pulse-good' });
      }
    }

    session.correct({ anchor: input });
    session.setScore(named.size, total);
    const nowOpen = refreshFrontier();
    logEntry(rec, labelOf(cand));

    // Feedback.
    const parts = [icon('check', { size: 16 }), ' '];
    if (rec.coast) parts.push(h('b', labelOf(cand)), ': coast added');
    else parts.push('+ ', h('b', labelOf(cand)), rec.kind === 'touch' ? ' (a tiny border, drawn as a dot)' : '');
    const extra = [];
    if (how === 'fuzzy') {
      const fixed = [cand.a, cand.b].filter((e) => e.fuzzy).map((e) => nameOf(e.node));
      extra.push(`Close enough! It's spelled ${fixed.join(' and ')}.`);
    }
    for (const e of [cand.a, cand.b]) if (seaNote(e)) extra.push(seaNote(e));
    for (const n of joined) if (isWater(n)) extra.push(`${cap(theName(n))} joins your map.`);
    if (finished.length) extra.push(`${finished.map(nameOf).join(' and ')} ${finished.length > 1 ? 'are' : 'is'} complete!`);
    if (wasEmpty && named.size < total) extra.push('Every next pair must touch your map.');
    if (nowOpen) extra.push('Nothing else touches your map, so start a new piece anywhere.');
    if (extra.length) parts.push(h('span.chain-extra', ` ${extra.join(' ')}`));
    say(parts, 'is-good');

    if (wasEmpty) blankNote.classList.add('is-hidden');
    renderPanel();
    if (named.size === total) {
      done();
      return;
    }
    follow();
  }

  function refreshFrontier() {
    frontier = quizPairs.filter((r) => !named.has(r.k) && (isOn(r.a) || isOn(r.b)));
    const was = openMode;
    openMode = named.size > 0 && named.size < total && !frontier.length;
    return openMode && !was;
  }

  function logEntry(rec, label) {
    logEmpty.remove();
    const order = rec.coast || label.startsWith(nameOf(rec.a)) ? rec.countries : [...rec.countries].reverse();
    const marks = order.map((id) => h('img.flag-xs', { src: flagUrl(id), alt: '' }));
    if (rec.coast) marks.push(h(`i.chain-swatch.chain-ocean-${rec.b.slice(1)}`));
    logList.prepend(h(`li.chain-entry${rec.coast ? '.is-coast' : ''}`,
      h('span.chain-entry-marks', marks),
      h('span.chain-entry-name', rec.coast ? `${nameOf(rec.a)} + ${waterOf(rec.b).short}` : label)));
    while (logList.children.length > LOG_MAX) logList.lastChild.remove();
  }

  function renderPanel() {
    const n = named.size;
    countEl.textContent = String(n);
    pctEl.textContent = `${Math.floor((n / total) * 100)}%`;
    barFill.style.width = `${(n / total) * 100}%`;
    bar.setAttribute('aria-valuenow', String(n));
    landEl.textContent = `${namedLand} / ${totalLand}`;
    coastEl.textContent = `${n - namedLand} / ${totalCoast}`;
    doneEl.textContent = `${complete.size} / ${quizCountries.length}`;
    const start = !n || openMode;
    const canAdd = start ? total - n : frontier.length;
    nowEl.textContent = phase === 'play' ? String(canAdd) : '–';
    canAddText.textContent = phase === 'done' ? 'Map complete!'
      : phase === 'reveal' ? 'The full map'
        : !n ? `${plural(total, 'pair')} to find. Start anywhere`
          : start ? `Start a new piece: ${plural(canAdd, 'pair')} left`
            : `${plural(canAdd, 'pair')} can be added now`;
    canAddChip.classList.toggle('is-done', phase === 'done');
    const ws = watersInPlay.filter((w) => isOn(WATER + w.id));
    watersEl.replaceChildren(...(ws.length
      ? ws.map((w) => h(`span.chip.chain-water-chip.chain-ocean-${w.id}`, { title: `${coastsOn.get(WATER + w.id) || 0} coasts drawn` },
        h('i.chain-swatch'), w.short, h('span.chain-water-n', String(coastsOn.get(WATER + w.id) || 0))))
      : [h('span.chain-muted', watersInPlay.length
        ? `None yet. ${watersInPlay.map((w) => w.short).join(', ')} ${watersInPlay.length > 1 ? 'are' : 'is'} waiting.`
        : 'No coasts in this quiz.')]));
  }

  /* ---------- hint: a pair you can add, shown as a dashed glow */
  function hint() {
    if (!isActive()) return;
    const start = !named.size || openMode;
    const options = start ? quizPairs.filter((r) => !named.has(r.k)) : frontier;
    if (!options.length) return;
    const fresh = options.filter((r) => !hinted.has(r.k));
    const list = fresh.length ? fresh : options;
    const rec = list[Math.floor(rand() * list.length)];
    hinted.add(rec.k);
    session.breakCombo();
    const kindOf = (node) => (isWater(node) ? (waterOf(node).id === 'CAS' ? 'a sea' : 'an ocean') : 'a country');
    const first = (node) => `“${(isWater(node) ? waterOf(node).short : nameOf(node))[0]}”`;
    let known = isOn(rec.a) ? rec.a : isOn(rec.b) ? rec.b : null;
    let msg;
    if (known && isOn(rec.a) && isOn(rec.b)) {
      msg = rec.coast ? `${nameOf(rec.a)}'s coast on ${theName(rec.b)} is still missing.` : `${pairLabel(rec)} is still missing.`;
    } else {
      const lead = known || (rec.coast ? rec.a : rand() < 0.5 ? rec.a : rec.b);
      known = lead;
      const other = lead === rec.a ? rec.b : rec.a;
      const verb = isWater(lead) || isWater(other) ? 'touches' : 'has a border with';
      msg = isOn(lead)
        ? `${cap(theName(lead))} ${verb} ${kindOf(other)} starting with ${first(other)}.`
        : `Try ${theName(lead)}: it ${verb} ${kindOf(other)} starting with ${first(other)}.`;
    }
    say([icon('lightbulb', { size: 16 }), ' ', msg], 'is-info');
    if (hintEl) hintEl.remove();
    const el = map.addPath(rec.geom, { cls: 'chain-hint' });
    hintEl = el;
    if (!isOn(known) && !isWater(known)) map.pulse(known, { cls: 'pulse-good' });
    later(() => {
      if (el) el.remove();
      if (hintEl === el) hintEl = null;
    }, HINT_MS);
    input.focus();
  }
  hintBtn.addEventListener('click', hint);
  addBtn.addEventListener('click', () => {
    check(true);
    input.focus();
  });

  /* ---------- input events */
  const onInput = () => {
    clearWait();
    check(false);
  };
  const onKeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      check(true);
    } else if (e.key === 'Backspace' && anchor && !input.value && isActive()) {
      e.preventDefault();
      clearAnchor();
      say(['Cleared. Type a pair, or one name and Enter.'], '');
    }
  };
  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onKeydown);
  // Typing anywhere focuses the answer box.
  const onKey = (e) => {
    if (ended || session.isPaused || document.querySelector('.modal-backdrop')) return;
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && document.activeElement !== input) input.focus();
  };
  window.addEventListener('keydown', onKey);

  /* ---------- go */
  refreshFrontier();
  renderPanel();
  say([
    exLand ? ['Name two neighbours to draw their border, like ', h('b', exText(exLand))] : null,
    exLand && exCoast ? ', or a country and its ocean, like ' : null,
    !exLand && exCoast ? 'Name a country and its ocean to draw its coast, like ' : null,
    exCoast ? h('b', exText(exCoast)) : null, '.'], 'is-info');
  later(() => input.focus(), 50);

  /* ---------- end */
  function stopTyping() {
    clearWait();
    endGrace(false);
    input.readOnly = true;
    addBtn.disabled = true;
    hintBtn.disabled = true;
    if (hintEl) hintEl.remove();
    hintEl = null;
  }

  function finishLater(ms, gaveUp) {
    later(() => (session.isPaused ? finishLater(600, gaveUp) : end(gaveUp)), ms);
  }

  function done() {
    phase = 'done';
    stopTyping();
    clearAnchor();
    input.value = '';
    input.placeholder = 'Map complete!';
    renderPanel();
    const where = custom ? 'the whole map' : config.region === 'world' ? 'the whole world' : `all of ${regionLabel}`;
    say([icon('check', { size: 16 }), ` You built ${where}: ${plural(total, 'pair')}, ${plural(quizCountries.length, 'country', 'countries')}!`], 'is-good');
    frameStart(900);
    const b = mapWrap.getBoundingClientRect();
    confetti({ origin: [b.left + b.width / 2, b.top + b.height / 3] });
    session.stopClock();
    finishLater(FINISH_MS, false);
  }

  /** Give up / time up: draw what's left (dashed), mark unfinished countries, then the results. */
  function reveal(gaveUp) {
    if (phase !== 'play' || ended) return;
    phase = 'reveal';
    revealGaveUp = gaveUp;
    session.stopClock(); // the recorded time ends here, not after the reveal pause
    stopTyping();
    clearAnchor();
    input.value = '';
    input.placeholder = gaveUp ? 'Here is the full map' : 'Time is up';
    const left = quizPairs.filter((r) => !named.has(r.k));
    for (const rec of left) {
      const kindCls = rec.coast ? `chain-kind-coast chain-ocean-${rec.b.slice(1)}` : 'chain-kind-land';
      map.addPath(rec.geom, { cls: `chain-line ${kindCls} chain-missed` });
    }
    for (const w of watersInPlay) {
      if (!isOn(WATER + w.id)) map.addMarker(w.labels?.[config.region] || w.label, { cls: `chain-water chain-ocean-${w.id} is-missed`, r: 0, label: w.name });
    }
    for (const c of quizCountries) if (!complete.has(c.id)) map.setState(c.id, 'missed');
    blankNote.classList.add('is-hidden');
    renderPanel();
    frameStart(900);
    const lead = gaveUp ? 'Here is the full map.' : 'Time is up! Here is the full map.';
    say([icon('eye', { size: 16 }), ` ${lead} You named ${named.size} of ${plural(total, 'pair')}; the dashed lines are the ones still to learn. `,
      h('button.btn.btn-ghost.btn-sm.chain-results-btn', { type: 'button', onclick: () => end(gaveUp) }, 'See results', icon('arrow-right', { size: 14 }))], 'is-info');
    finishLater(REVEAL_MS, gaveUp);
  }

  function cleanup() {
    clearWait();
    clearTimeout(graceTimer);
    clearInterval(decay);
    for (const t of timers) clearTimeout(t);
    timers.clear();
  }

  function end(gaveUp) {
    if (ended) return;
    ended = true;
    cleanup();
    const missed = quizCountries.filter((c) => !complete.has(c.id)).map((c) => c.id);
    const mapStates = {};
    for (const c of quizCountries) mapStates[c.id] = complete.has(c.id) ? 'correct' : 'missed';
    session.finish({ score: named.size, total, gaveUp, missed, mapStates });
  }

  return {
    destroy() {
      ended = true;
      cleanup();
      input.removeEventListener('input', onInput);
      input.removeEventListener('keydown', onKeydown);
      window.removeEventListener('keydown', onKey);
      mapBox.removeEventListener('click', onMapControl);
      map.zoom.on('zoom.chain', null);
      map.destroy();
    },
  };
}

/** Nothing to draw (a custom list with no shared borders and no coasts). */
function emptyState(stage, { quiz, config, custom, regionLabel }) {
  const timed = config.timed ? '&timed=1' : '';
  stage.append(h('div.chain-empty',
    h('div.empty-state',
      h(`div.hud-icon.hue-${quiz.hue}`, icon(quiz.icon, { size: 22 })),
      h('h2', 'No borders to draw here'),
      h('p.muted', `${custom ? 'These countries' : `The countries of ${regionLabel}`} share no border and touch no ocean, so there is no pair to name.`),
      h('p.muted.small', 'Pick a region to build instead:'),
      h('div.chain-empty-regions', REGIONS.map((r) => h('a.btn.btn-secondary.btn-sm', { href: `#/play/chain?region=${r.key}${timed}` }, r.label))),
      h('a.btn.btn-ghost', { href: '#/' }, icon('home', { size: 16 }), 'Back home'))));
  return { destroy() {} };
}
