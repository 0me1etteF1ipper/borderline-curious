/* global d3 */
/**
 * Engine: "Mystery Country" (mystery), a hot/cold deduction game.
 *
 * A hidden target is drawn (seeded) from the region pool (or config.ids). The player guesses ANY real country, by
 * typing (autocomplete with arrows + Enter, forgiving names: "UK", "S Korea", "newzealand") or by clicking the map.
 * Each guess is painted by its border-to-border distance to the target (YlOrRd heat, 12,000 km → 0 km) and logged in
 * a list sorted by distance, with an arrow pointing toward the target. Hints unlock after 5 / 8 / 12 guesses
 * (continent, subregion, first letter); hints are free once unlocked (no stars: removed at the user's request). Win → confetti, the target turns 'correct',
 * the map zooms to it. Give up → the target is revealed (zoom + pulse) before the results.
 */
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';
import {
  geo, countriesIn, flagUrl, mapOptionsForRegion, regionOf,
  countryDistance, bearing, compassLong, fmtKm, fmtPopulation,
} from '../core/data.js';
import { norm } from '../core/match.js';
import { WorldMap } from '../map/worldmap.js';
import { explainNonCountry, orList } from '../quiz/answer-input.js';
import { mulberry32, pick } from '../core/rng.js';
import { confetti } from '../core/fx.js';
import { sfx } from '../core/sound.js';

const HEAT_MAX = 12000; // km at which the heat scale is coldest
const SUGGEST_LIMIT = 6;
const WIN_FINISH_MS = 3200; // time to enjoy the win before the results
const REVEAL_FINISH_MS = 2600; // time to see the answer after giving up
const PAUSE_POLL_MS = 250;
const HINT_AT = [5, 8, 12];

const heatWord = (km) => (km < 1 ? 'Borders it!' : km < 500 ? 'Scorching' : km < 1500 ? 'Hot' : km < 3000 ? 'Warm' : km < 6000 ? 'Cool' : 'Cold');

/** Friendly rounding for distances: 612 → 610 km. */
function roundKm(km) {
  if (km < 1) return '0 km';
  if (km < 10) return 'under 10 km';
  const step = km >= 1000 ? 50 : km >= 100 ? 10 : 5;
  return fmtKm(Math.round(km / step) * step);
}

function arrow(deg, label) {
  return h('span.mystery-arrow', { role: 'img', 'aria-label': label, title: label, style: `--mystery-rot: ${Math.round(deg)}deg` },
    icon('arrow-up', { size: 15, stroke: 2.5 }));
}

/** Dot-sized on the world map (WorldMap draws these as clickable dots). */
const isTiny = (c) => !c.feature || c.area < 3000;

/** Projected distance (map units) beyond which "fit with the nearest country" would zoom out too far. */
const NEAR_FIT_MAX = 220;

/**
 * The country drawn closest to c on this map (context for island microstates). Projected distance, not
 * great-circle: Tonga's great-circle neighbour Fiji sits across the antimeridian, at the other edge of the map.
 */
function nearestOnMap(map, c) {
  const a = map.project(c.center);
  let best = null;
  let bestD = Infinity;
  if (!a) return { id: null, dist: Infinity };
  for (const o of geo.countries) {
    if (o.id === c.id) continue;
    const b = map.project(o.center);
    if (!b) continue;
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  return { id: best ? best.id : null, dist: bestD };
}

/** "10–50 million people" style bracket (an informative first hint when the pool has no other contrast). */
function populationBracket(n) {
  if (n == null) return 'Population unknown';
  if (n < 1e5) return 'Under 100,000 people';
  if (n < 1e6) return '100,000 to 1 million people';
  if (n < 1e7) return '1 to 10 million people';
  if (n < 5e7) return '10 to 50 million people';
  if (n < 1e8) return '50 to 100 million people';
  return 'Over 100 million people';
}

export default {
  start(stage, { quiz, config, session }) {
    const explicit = config.ids && config.ids.length ? [...new Set(config.ids)] : null;
    const pool = explicit ? explicit.map((id) => geo.byId.get(id)).filter(Boolean) : countriesIn(config.region);

    if (!pool.length) {
      session.begin({ total: 0, showCombo: false, showScore: false });
      stage.append(h('div.empty-state',
        h(`div.hud-icon.hue-${quiz.hue}`, icon(quiz.icon, { size: 22 })),
        h('h2', 'No mystery to solve here'),
        h('p.muted', 'This quiz has no countries in it. Pick a region and start a fresh round.'),
        h('a.btn.btn-primary', { href: '#/' }, icon('home', { size: 16 }), 'Back to quizzes')));
      return { destroy() {} };
    }

    const target = pick(pool, mulberry32(config.seed));
    const region = regionOf(config.region);
    const matcher = geo.countryMatcher;
    const continents = new Set(pool.map((c) => c.continent));
    // YlOrRd over 12,000 km → 0 km. The sqrt transform spreads the close range (most regional guesses are within
    // 3,000 km), and the palette starts just past its palest yellow so far guesses stand out from plain land.
    const heat = d3.scaleSequentialSqrt((t) => d3.interpolateYlOrRd(0.08 + 0.92 * t)).domain([HEAT_MAX, 0]).clamp(true);

    const guesses = []; // { c, km, deg, n }
    const byId = new Map();
    const timers = new Set();
    let closest = null;
    let hintsUsed = 0;
    let phase = 'play'; // 'play' | 'won' | 'revealed'
    let ended = false;
    let sugIds = [];
    let active = -1;

    /* ---------- hints: continent, subregion, first letter. When the pool is a single continent the continent is
       already known, so the first hint is the most telling contrast the pool actually has. */
    function firstHint() {
      if (continents.size > 1) return { label: 'Continent', value: target.continent };
      if (new Set(pool.map((c) => !!c.landlocked)).size > 1) {
        return { label: 'Coastline', value: target.landlocked ? 'Landlocked: no coastline' : 'Has a coastline' };
      }
      const nb = target.borders.length;
      if (new Set(pool.map((c) => c.borders.length > 0)).size > 1) {
        return { label: 'Neighbours', value: nb ? `Shares land borders with ${nb} countr${nb === 1 ? 'y' : 'ies'}` : 'No land borders: an island nation' };
      }
      return { label: 'Population', value: populationBracket(target.population) };
    }
    const hints = [
      firstHint(),
      { label: 'Subregion', value: target.subregion || target.continent },
      { label: 'First letter', value: `“${target.name[0]}” · ${target.name.normalize('NFD').replace(/[^A-Za-z]/g, '').length} letters` },
    ].map((x, i) => ({ ...x, at: HINT_AT[i], revealed: false }));

    /* ---------- layout */
    const input = h('input.answer-input', {
      type: 'text', placeholder: 'Guess any country…', autocomplete: 'off', autocorrect: 'off',
      autocapitalize: 'off', spellcheck: false, 'aria-label': 'Guess a country', role: 'combobox',
      'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'mystery-suggest',
    });
    const sugEl = h('div.suggest.mystery-suggest#mystery-suggest', { role: 'listbox', 'aria-label': 'Matching countries', hidden: true });
    const feedback = h('div.answer-feedback.mystery-feedback', { 'aria-live': 'polite' },
      h('span.muted', 'Type a country or click one on the map. The closer you are, the hotter it glows.'));
    const mapBox = h('div.mystery-map');

    const guessCount = h('b.mystery-stat-value', '0');
    const closestEl = h('b.mystery-stat-value', '–');
    const hintsEl = h('b.mystery-stat-val', '0');
    const hintList = h('ul.mystery-hints');
    const listEmpty = h('li.mystery-empty', 'Your guesses appear here, closest first. Arrows point toward the mystery country.');
    const guessList = h('ol.mystery-list', { 'aria-label': 'Your guesses, closest first' }, listEmpty);
    const legendBar = h('div.mystery-legend-bar', {
      style: `background: linear-gradient(90deg, ${d3.range(0, 1.0001, 0.125).map((t) => heat(HEAT_MAX * (1 - t) ** 2)).join(', ')})`,
    });
    const where = explicit
      ? pool.length === 1 ? 'the one country in this quiz' : `one of the ${pool.length} countries in this quiz`
      : config.region === 'world' ? 'somewhere in the world' : `somewhere in ${region.label}`;

    const side = h('aside.mystery-side', { 'aria-label': 'Clues and guesses' },
      h('section.mystery-brief',
        h('div.mystery-title', icon('thermometer', { size: 15 }), 'Mystery country'),
        h('p.mystery-where', 'It is ', h('b', where), '. Any country counts as a guess.'),
        h('div.mystery-stats',
          h('div.mystery-stat', h('span.mystery-stat-label', 'Guesses'), guessCount),
          h('div.mystery-stat', h('span.mystery-stat-label', 'Closest'), closestEl),
          h('div.mystery-stat', h('span.mystery-stat-label', 'Hints used'), hintsEl)),
        h('div.mystery-legend', legendBar,
          h('div.mystery-legend-labels', h('span', '12,000+ km'), h('span', '3,000 km'), h('span', 'Borders it')))),
      h('section.mystery-hint-wrap',
        h('div.mystery-title', icon('lightbulb', { size: 15 }), 'Hints'),
        hintList),
      h('section.mystery-list-wrap',
        h('div.mystery-title', icon('compass', { size: 15 }), 'Guesses'),
        guessList));

    stage.append(h('div.mystery',
      h('div.mystery-main',
        h('div.mystery-field-wrap',
          h('label.answer-field', icon('search', { size: 18 }), input),
          sugEl),
        feedback,
        mapBox),
      side));

    /* ---------- map */
    const map = new WorldMap(mapBox, {
      ...mapOptionsForRegion(config.region),
      tooltip: (c) => {
        const g = byId.get(c.id);
        if (phase !== 'play' && c.id === target.id) return `${c.name} · the mystery country`;
        return g ? `${c.name} · ${g.km < 1 ? 'borders it' : roundKm(g.km)}` : c.name;
      },
      territoryTooltip: (f) => (f ? `${f.properties.name} · ${f.properties.of}` : null),
      onClick: (c) => {
        if (canPlay()) guess(c.id, 'click');
      },
      onTerritoryClick: (f) => {
        if (!canPlay() || !f) return;
        const note = explainNonCountry(f.properties.name);
        say(h('span', icon('info', { size: 16 }), ' ', note || `${f.properties.name} is not a country.`, ' Try a country nearby.'), 'is-warn');
      },
      onBackgroundClick: () => {
        if (canPlay()) input.focus();
      },
    });
    const focusHome = (duration) => {
      if (explicit && pool.length > 1) map.fitIds(pool.map((c) => c.id), { duration, maxScale: 6 });
      else map.focusRegion(explicit ? 'world' : config.region, { duration });
    };
    focusHome(0);

    /* ---------- session */
    session.begin({ total: 1, showCombo: false, showScore: false, scoreLabel: 'Mystery solved' });
    session.onGiveUp = () => reveal();

    /* ---------- helpers */
    const canPlay = () => !ended && phase === 'play' && !session.isPaused;
    const later = (fn, ms) => {
      const t = setTimeout(() => {
        timers.delete(t);
        if (ended) return;
        if (session.isPaused) later(fn, PAUSE_POLL_MS);
        else fn();
      }, ms);
      timers.add(t);
    };
    const say = (node, cls = '') => {
      feedback.className = `answer-feedback mystery-feedback ${cls}`.trim();
      feedback.replaceChildren(node);
    };
    const shake = () => {
      input.classList.remove('shake');
      void input.offsetWidth;
      input.classList.add('shake');
    };
    /** Both map nodes of a country: its path and (for microstates) its dot. */
    const nodesOf = (id) => [...mapBox.querySelectorAll(`path.country[data-id="${id}"], .tiny[data-id="${id}"]`)];
    later(() => input.focus(), 50);

    /* ---------- side panel */
    function renderStats() {
      guessCount.textContent = String(guesses.length);
      closestEl.textContent = phase === 'won' ? 'Found!' : closest ? (closest.km < 1 ? 'Borders it' : roundKm(closest.km)) : '–';
      hintsEl.textContent = String(hintsUsed);
    }

    function renderHints() {
      hintList.replaceChildren(...hints.map((hint, i) => {
        if (hint.revealed) {
          return h('li.mystery-hint.is-revealed', icon('lightbulb', { size: 16 }),
            h('div.mystery-hint-body', h('span.mystery-hint-label', hint.label), h('b.mystery-hint-value', hint.value)));
        }
        const left = hint.at - guesses.length;
        if (left > 0 || phase !== 'play') {
          return h('li.mystery-hint.is-locked', icon('lock', { size: 16 }),
            h('div.mystery-hint-body', h('span.mystery-hint-label', hint.label),
              h('span.mystery-hint-lock', phase !== 'play' ? 'Not used' : `Unlocks in ${left} guess${left === 1 ? '' : 'es'}`)));
        }
        return h('li.mystery-hint.is-ready', icon('lightbulb', { size: 16 }),
          h('div.mystery-hint-body', h('span.mystery-hint-label', hint.label), h('span.mystery-hint-lock', 'Ready')),
          h('button.btn.btn-secondary.btn-sm', { type: 'button', onclick: () => useHint(i), title: 'Reveal this hint' }, icon('eye', { size: 13 }), 'Reveal'));
      }));
    }

    function useHint(i) {
      const hint = hints[i];
      if (!canPlay() || hint.revealed || guesses.length < hint.at) return;
      hint.revealed = true;
      hintsUsed++;
      sfx.click();
      say(h('span', icon('lightbulb', { size: 16 }), ` ${hint.label}: `, h('b', hint.value)), 'is-info');
      renderHints();
      renderStats();
      input.focus();
    }

    function renderList() {
      listEmpty.remove();
      const isT = (g) => (g.c.id === target.id ? 1 : 0);
      const sorted = [...guesses].sort((a, b) => isT(b) - isT(a) || a.km - b.km || a.n - b.n);
      const latest = guesses[guesses.length - 1];
      guessList.replaceChildren(...sorted.map((g, i) => {
        const isTarget = g.c.id === target.id;
        const dir = compassLong(g.deg);
        const cls = ['mystery-row', i === 0 ? 'is-closest' : '', g === latest ? 'is-new' : '', isTarget ? 'is-target' : ''].filter(Boolean).join('.');
        return h(`li.${cls}`, { style: `--mystery-heat: ${isTarget ? 'var(--m-correct)' : heat(g.km)}`, dataset: { id: g.c.id } },
          h('span.mystery-row-n', `#${g.n}`),
          h('img.flag-xs', { src: flagUrl(g.c), alt: '' }),
          h('span.mystery-row-name', g.c.name),
          h('span.mystery-row-km', isTarget ? 'Found!' : g.km < 1 ? 'Borders it!' : roundKm(g.km)),
          isTarget ? h('span.mystery-row-check', icon('check', { size: 15, stroke: 3 })) : arrow(g.deg, `Mystery country is to the ${dir}`));
      }));
    }

    function markClosest(prev) {
      if (prev) for (const n of nodesOf(prev.c.id)) n.classList.remove('mystery-closest');
      if (closest) for (const n of nodesOf(closest.c.id)) n.classList.add('mystery-closest');
    }

    /* ---------- guessing */
    function guess(id, how = 'exact') {
      const c = geo.byId.get(id);
      if (!c || !canPlay()) return;
      closeSuggest();
      input.value = '';
      if (byId.has(id)) {
        const g = byId.get(id);
        say(h('span', `You already tried `, h('b', c.name), ` (${g.km < 1 ? 'it borders the mystery country' : roundKm(g.km)}). Pick another.`), 'is-warn');
        const row = guessList.querySelector(`[data-id="${id}"]`);
        if (row) {
          row.classList.remove('is-flash');
          void row.offsetWidth;
          row.classList.add('is-flash');
        }
        map.pulse(id);
        return;
      }
      const n = guesses.length + 1;
      if (id === target.id) {
        win(c, n);
        return;
      }
      const km = countryDistance(id, target.id);
      const deg = bearing(c.center, target.center);
      const g = { c, km, deg, n };
      guesses.push(g);
      byId.set(id, g);
      const prev = closest;
      const isBest = !prev || km < prev.km;
      if (isBest) closest = g;

      map.setFill(id, heat(km));
      map.setState(id, 'guess');
      markClosest(prev);
      map.pulse(id, { cls: km < 1 ? 'pulse-bad' : '', duration: 1400 });
      sfx.click();

      const dir = compassLong(deg);
      const spelled = how === 'fuzzy' ? 'Close enough! ' : null;
      if (km < 1) {
        say(h('span', icon('flame', { size: 16 }), ' ', spelled, h('b', c.name), ' borders the mystery country! It lies to the ', h('b', dir), '.'), 'is-hot');
      } else if (isBest) {
        say(h('span', arrow(deg, `Toward the ${dir}`), ' ', spelled, h('b', c.name), `: ${roundKm(km)}. `,
          h('b', prev ? 'Warmer!' : heatWord(km) + '.'), ` Head ${dir}.`), 'is-good');
      } else {
        say(h('span', arrow(deg, `Toward the ${dir}`), ' ', spelled, h('b', c.name), `: ${roundKm(km)}. Colder than `,
          h('b', closest.c.name), ` (${closest.km < 1 ? 'borders it' : roundKm(closest.km)}).`), 'is-info');
      }

      const unlocked = hints.find((x) => x.at === guesses.length);
      if (unlocked) {
        const at = guesses.length;
        later(() => {
          if (phase === 'play' && guesses.length === at) say(h('span', icon('lightbulb', { size: 16 }), ' A new hint is ready: ', h('b', unlocked.label), '.'), 'is-info');
        }, 1600);
      }
      session.setStatus(`${guesses.length} guess${guesses.length === 1 ? '' : 'es'}`);
      renderList();
      renderHints();
      renderStats();
    }

    /** Paint, label and zoom to the target. Dot-sized countries get a ring + side label and nearby context. */
    function showTarget(state) {
      const c = target;
      map.setFill(c.id, null);
      map.setState(c.id, state);
      map.pulse(c.id, { cls: state === 'correct' ? 'pulse-good' : 'pulse-bad', duration: 4000 });
      if (!isTiny(c)) {
        map.addLabel(c.id, c.name);
        map.zoomToCountry(c.id, { context: 4, maxScale: 8, duration: 900 });
        return;
      }
      map.addMarker(c.center, { cls: `mystery-ring is-${state}`, r: 10, label: c.name });
      if (c.borders.length) {
        map.zoomToCountry(c.id, { context: 4, maxScale: 30, duration: 900 });
        return;
      }
      const near = nearestOnMap(map, c);
      if (near.id && near.dist <= NEAR_FIT_MAX) map.fitIds([c.id, near.id], { maxScale: 20, duration: 900 });
      else map.zoomToCountry(c.id, { context: 3, maxScale: 24, duration: 900 });
    }

    function factCard(title, cls, extra) {
      const c = target;
      const facts = [
        c.capital ? `Capital ${c.capital}` : null,
        c.subregion || c.continent,
        `${fmtPopulation(c.population)} people`,
        c.neighbors.length ? `borders ${c.neighbors.length > 4 ? `${c.neighbors.slice(0, 4).map((x) => x.name).join(', ')} +${c.neighbors.length - 4}` : c.neighbors.map((x) => x.name).join(', ')}` : 'no land borders',
      ].filter(Boolean).join(' · ');
      const resultsBtn = h('button.btn.btn-primary.btn-sm', { type: 'button', onclick: () => end() }, 'See results', icon('arrow-right', { size: 15 }));
      feedback.className = 'answer-feedback mystery-feedback is-reveal';
      feedback.replaceChildren(h(`div.reveal-card.mystery-reveal.${cls}`,
        h('img.flag-md', { src: flagUrl(c), alt: '' }),
        h('div.mystery-reveal-text', h('div.mystery-reveal-title', title), h('div.mystery-reveal-fact', facts), extra),
        resultsBtn));
      resultsBtn.focus({ preventScroll: true });
    }

    function win(c, n) {
      phase = 'won';
      const g = { c, km: 0, deg: 0, n };
      guesses.push(g);
      byId.set(c.id, g);
      input.value = '';
      input.disabled = true;
      closeSuggest();
      if (closest) for (const node of nodesOf(closest.c.id)) node.classList.remove('mystery-closest');
      closest = g;
      showTarget('correct');
      session.correct({ points: Math.max(10, 60 - 5 * (n - 1)), anchor: input });
      session.setScore(1);
      session.setStatus(`Solved in ${n} guess${n === 1 ? '' : 'es'}`);
      confetti({ count: 170 });
      factCard(h('span', n === 1 ? 'First guess! ' : 'You found it! ', h('b', c.name), ` in ${n} guess${n === 1 ? '' : 'es'}.`), 'is-good');
      renderList();
      renderHints();
      renderStats();
      later(end, WIN_FINISH_MS);
    }

    function reveal() {
      if (ended || phase !== 'play') return;
      phase = 'revealed';
      input.value = '';
      input.disabled = true;
      closeSuggest();
      sfx.reveal();
      showTarget('missed');
      session.setStatus('Revealed');
      const near = closest ? h('div.mystery-reveal-fact', `Your closest guess: ${closest.c.name} (${closest.km < 1 ? 'a neighbour' : roundKm(closest.km)}).`) : null;
      factCard(h('span', 'It was ', h('b', target.name), '.'), 'is-bad', near);
      renderHints();
      renderStats();
      later(end, REVEAL_FINISH_MS);
    }

    /* ---------- typing + autocomplete */
    function closeSuggest() {
      sugIds = [];
      active = -1;
      sugEl.hidden = true;
      sugEl.replaceChildren();
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }

    function renderActive() {
      [...sugEl.children].forEach((el, i) => {
        el.classList.toggle('active', i === active);
        el.setAttribute('aria-selected', String(i === active));
      });
      if (active >= 0) {
        input.setAttribute('aria-activedescendant', `mystery-opt-${active}`);
        sugEl.children[active]?.scrollIntoView({ block: 'nearest' });
      } else input.removeAttribute('aria-activedescendant');
    }

    function updateSuggest() {
      const text = input.value;
      if (!norm(text) || !canPlay()) {
        closeSuggest();
        return;
      }
      const exact = matcher.matchAll(text);
      sugIds = [...new Set([...exact, ...matcher.suggest(text, null, SUGGEST_LIMIT + 2)])].slice(0, SUGGEST_LIMIT);
      active = exact.length === 1 ? 0 : -1;
      if (!sugIds.length) {
        closeSuggest();
        return;
      }
      sugEl.replaceChildren(...sugIds.map((id, i) => {
        const c = geo.byId.get(id);
        const g = byId.get(id);
        return h('button.suggest-item', {
          type: 'button', role: 'option', id: `mystery-opt-${i}`, tabIndex: -1,
          onmousedown: (e) => e.preventDefault(),
          onclick: () => guess(id, 'exact'),
        },
        h('img.flag-xs', { src: flagUrl(c), alt: '' }),
        h('span.mystery-sug-name', c.name),
        g ? h('span.mystery-sug-note', `tried · ${g.km < 1 ? 'borders it' : roundKm(g.km)}`) : null);
      }));
      sugEl.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      renderActive();
    }

    function submit() {
      const text = input.value;
      if (!norm(text) || !canPlay()) return;
      if (active >= 0 && sugIds[active]) {
        guess(sugIds[active], 'exact');
        return;
      }
      const ids = matcher.matchAll(text);
      if (ids.length === 1) {
        guess(ids[0], 'exact');
        return;
      }
      if (ids.length > 1) {
        say(h('span', `“${text.trim()}” could be ${orList(ids)}. Pick one from the list.`), 'is-info');
        active = 0;
        renderActive();
        return;
      }
      const note = explainNonCountry(text);
      if (note) {
        input.value = '';
        closeSuggest();
        say(h('span', icon('info', { size: 16 }), ' ', note), 'is-warn');
        return;
      }
      const fz = matcher.fuzzy(text);
      if (fz) {
        guess(fz.id, 'fuzzy');
        return;
      }
      if (sugIds.length === 1) {
        guess(sugIds[0], 'exact');
        return;
      }
      const near = matcher.near(text);
      say(h('span', `“${text.trim()}” is not a country we know.`, near.length ? ` Did you mean ${orList(near)}?` : ' Check the spelling?'), 'is-bad');
      shake();
    }

    const onInput = () => updateSuggest();
    const onInputKey = (e) => {
      if (!canPlay()) return;
      const open = !sugEl.hidden && sugIds.length;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!open) {
          updateSuggest();
          return;
        }
        e.preventDefault();
        const d = e.key === 'ArrowDown' ? 1 : -1;
        active = active < 0 ? (d > 0 ? 0 : sugIds.length - 1) : (active + d + sugIds.length) % sugIds.length;
        renderActive();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      } else if (e.key === 'Escape' && open) {
        e.preventDefault();
        e.stopPropagation(); // close the list first; a second Esc pauses
        closeSuggest();
      }
    };
    const onBlur = () => later(() => {
      if (document.activeElement !== input) closeSuggest();
    }, 150);
    input.addEventListener('input', onInput);
    input.addEventListener('keydown', onInputKey);
    input.addEventListener('blur', onBlur);

    // Typing anywhere focuses the guess box; Enter on the reveal card goes to the results.
    const onKey = (e) => {
      if (ended || session.isPaused || document.querySelector('.modal-backdrop')) return;
      if (phase !== 'play') {
        // The Enter that submitted the winning guess bubbles here too: only a fresh Enter skips ahead.
        if (e.key === 'Enter' && !e.repeat && e.target !== input && !(e.target && e.target.closest && e.target.closest('button, a'))) {
          e.preventDefault();
          end();
        }
        return;
      }
      // Type anywhere to guess. Space is left to focused buttons/links (it presses them), and other fields keep their keys.
      if (e.key === ' ' || (e.target && e.target.closest && e.target.closest('input, select, textarea'))) return;
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) input.focus();
    };
    window.addEventListener('keydown', onKey);

    renderHints();
    renderStats();

    /* ---------- end */
    function end() {
      if (ended) return;
      if (phase === 'play') {
        reveal();
        return;
      }
      ended = true;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      const won = phase === 'won';
      const n = guesses.length;
      session.finish({
        score: won ? 1 : 0,
        total: 1,
        gaveUp: !won,
        missed: won ? [] : [target.id],
        metric: { label: 'Guesses', value: n, lowerIsBetter: true },
        mapStates: { [target.id]: won ? 'correct' : 'missed' },
        details: [{ id: target.id, correct: won, given: null, expected: target.name }],
      });
    }

    return {
      destroy() {
        ended = true;
        for (const t of timers) clearTimeout(t);
        timers.clear();
        input.removeEventListener('input', onInput);
        input.removeEventListener('keydown', onInputKey);
        input.removeEventListener('blur', onBlur);
        window.removeEventListener('keydown', onKey);
        map.destroy();
      },
    };
  },
};
