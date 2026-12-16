/**
 * Engine: "Find on the Map" (findmap).
 *
 * We name a country (flag + big name in the prompt bar), the player clicks it on the map. Three tries per country:
 *  - a miss names what was clicked and teaches where the target is from there ("That's Peru. Bolivia is 610 km
 *    south-east", with an arrow rotated by the bearing). Ocean and territory clicks get the same guidance.
 *  - the first miss records the mastery answer (session.wrong with skill 'map'); later misses only break the combo.
 *  - found on try 1/2/3 → 10/5/3 points. Only a first-try find records mastery (tries 2–3 keep the first miss).
 *  - after three misses (or Skip) the country is revealed: state 'missed', pulse, label, zoom close enough to see
 *    even microstates, plus a learning fact. The player moves on with Next / Enter.
 * Pool: config.ids (a user-made quiz) or the region; `count` questions in seeded order.
 */
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';
import {
  geo, countriesIn, flagUrl, mapOptionsForRegion,
  countryDistance, pointToCountry, countryAt, bearing, compassLong, fmtKm, fmtPopulation,
} from '../core/data.js';
import { WorldMap } from '../map/worldmap.js';
import { mulberry32, shuffle } from '../core/rng.js';
import { sfx } from '../core/sound.js';

const TRIES = 3;
const POINTS = [10, 5, 3]; // by try
const NEXT_MS = 700; // auto-advance after a find
const ACTION_GUARD_MS = 400; // presses this soon after Skip/Next changes meaning are ignored (double / held Enter)
const PAUSE_POLL_MS = 250;

/** Friendly rounding for hint distances: 612 → 610 km, 2,437 → 2,450 km. */
function roundKm(km) {
  if (km < 10) return 'under 10 km';
  const step = km >= 1000 ? 50 : km >= 100 ? 10 : 5;
  return fmtKm(Math.round(km / step) * step);
}

/** A rotated arrow pointing along a compass bearing (0 = north / up). */
function arrow(deg, label) {
  return h('span.findmap-arrow', { role: 'img', 'aria-label': label, style: `--findmap-rot: ${Math.round(deg)}deg` },
    icon('arrow-up', { size: 18, stroke: 2.5 }));
}

/** "A, B and C" */
function andList(names) {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] || '';
}

/** One short learning fact for the reveal card. */
function factFor(c) {
  const bits = [`${c.subregion || c.continent}`];
  if (c.capital) bits.push(`capital ${c.capital}`);
  const nb = c.neighbors.map((n) => n.name);
  if (nb.length) bits.push(`borders ${nb.length > 4 ? `${nb.slice(0, 4).join(', ')} +${nb.length - 4} more` : andList(nb)}`);
  else bits.push(c.area < 1000 ? `${fmtPopulation(c.population)} people on ${Math.round(c.area).toLocaleString('en-US')} km²` : 'no land borders');
  return bits.join(' · ');
}

/** Dot-sized on the world map (WorldMap draws these as clickable dots). */
const isTiny = (c) => !c.feature || c.area < 3000;

/** Projected distance (map units) beyond which "fit with the nearest country" would zoom out too far. */
const NEAR_FIT_MAX = 220;

/**
 * The country drawn closest to c on this map (context for isolated island microstates). Uses projected distance,
 * not great-circle: Tonga's great-circle neighbour Fiji sits across the antimeridian, at the other edge of the map.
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

export default {
  start(stage, { quiz, config, session }) {
    const explicit = config.ids && config.ids.length ? [...new Set(config.ids)] : null;
    const base = explicit ? explicit.map((id) => geo.byId.get(id)).filter(Boolean) : countriesIn(config.region);

    if (!base.length) {
      session.begin({ total: 0, showCombo: false });
      stage.append(h('div.empty-state',
        h(`div.hud-icon.hue-${quiz.hue}`, icon(quiz.icon, { size: 22 })),
        h('h2', 'No countries to find'),
        h('p.muted', 'This quiz has no countries in it. Pick a region and start a fresh round.'),
        h('a.btn.btn-primary', { href: '#/' }, icon('home', { size: 16 }), 'Back to quizzes')));
      return { destroy() {} };
    }

    const rand = mulberry32(config.seed);
    const want = config.count === 'all' || !(Number(config.count) > 0) ? base.length : Math.floor(Number(config.count));
    const questions = shuffle(base, rand).slice(0, Math.min(base.length, want));
    const total = questions.length;
    const inPlay = config.region === 'world' ? null : new Set([...countriesIn(config.region).map((c) => c.id), ...questions.map((c) => c.id)]);

    const results = new Map(); // id → { tries: 1..3 | null (missed), given: name of the first wrong click | null }
    const known = new Set(); // countries whose names may show in the tooltip (answered or clicked)
    const timers = new Set();
    let idx = -1;
    let q = null; // { c, misses, wrongRecorded, given }
    let phase = 'ask'; // 'ask' | 'found' | 'reveal'
    let phaseAt = 0; // when the phase last changed (guards the Skip/Next button against double presses)
    let zoomedIn = false;
    let foundCount = 0;
    let ended = false;

    /* ---------- layout */
    const flagImg = h('img.flag-sm.findmap-flag', { alt: '' });
    const kicker = h('div.findmap-kicker');
    const nameEl = h('h2.findmap-name');
    const promptText = h('div.findmap-text', kicker, nameEl);
    const pips = Array.from({ length: TRIES }, () => h('i.findmap-pip'));
    const pipsEl = h('div.findmap-pips', { role: 'img' }, pips);
    const actionBtn = h('button.btn.btn-sm.findmap-action', { type: 'button' });
    const feedback = h('div.findmap-feedback', { 'aria-live': 'polite' });
    const mapBox = h('div.findmap-map');
    const root = h('div.findmap', { tabIndex: -1 },
      h('div.findmap-bar',
        h('div.findmap-prompt', flagImg, promptText),
        h('div.findmap-side', pipsEl, actionBtn)),
      feedback,
      mapBox);
    stage.append(root);

    /* ---------- map */
    const map = new WorldMap(mapBox, {
      ...mapOptionsForRegion(config.region),
      tooltip: (c) => (known.has(c.id) ? c.name : null),
      territoryTooltip: (f) => (f ? `${f.properties.name} · ${f.properties.of}` : null),
      onClick: (c, e) => clickCountry(c, e),
      onTerritoryClick: (f, e) => clickTerritory(f, e),
      onBackgroundClick: (lonlat, e) => clickBackground(lonlat, e),
    });
    if (inPlay) map.setInPlay([...inPlay]);
    const focusHome = (duration) => map.focusRegion(config.region, { duration });
    focusHome(0);

    /* ---------- session */
    session.begin({ total, timeLimit: config.timeLimit, onTimeUp: () => end(false), scoreLabel: 'Countries found' });
    session.onGiveUp = () => end(true);

    /* ---------- helpers */
    const later = (fn, ms) => {
      const t = setTimeout(() => {
        timers.delete(t);
        if (ended) return;
        if (session.isPaused) later(fn, PAUSE_POLL_MS);
        else fn();
      }, ms);
      timers.add(t);
    };
    const canAnswer = () => !ended && !session.isPaused && phase === 'ask';
    const say = (cls, ...children) => {
      feedback.className = `findmap-feedback ${cls}`.trim();
      feedback.replaceChildren(h('div.findmap-msg', children));
    };
    const anchorOf = (e) => (e && Number.isFinite(e.clientX) && (e.clientX || e.clientY) ? [e.clientX, e.clientY] : nameEl);
    const validLonLat = (p) => Array.isArray(p) && p.every(Number.isFinite) && Math.abs(p[1]) <= 90;

    function setAction(kind) {
      actionBtn.className = `btn btn-sm findmap-action ${kind === 'next' ? 'btn-primary' : 'btn-ghost'}`;
      actionBtn.dataset.kind = kind;
      actionBtn.disabled = kind === 'wait';
      if (kind === 'next') actionBtn.replaceChildren(idx + 1 >= total ? 'See results' : 'Next', icon('arrow-right', { size: 16 }));
      else actionBtn.replaceChildren(icon('skip-forward', { size: 16 }), 'Skip');
      actionBtn.title = kind === 'next' ? 'Next country (Enter)' : 'Show me where it is (counts as a miss)';
    }

    function updatePips() {
      const left = phase === 'reveal' ? 0 : TRIES - q.misses;
      pips.forEach((p, i) => {
        p.classList.toggle('is-used', i >= left);
        p.classList.toggle('is-live', i === left - 1 && phase === 'ask');
      });
      pipsEl.setAttribute('aria-label', `${left} ${left === 1 ? 'try' : 'tries'} left`);
      pipsEl.title = pipsEl.getAttribute('aria-label');
    }

    /* ---------- flow */
    function ask() {
      idx++;
      if (idx >= total) {
        end(false);
        return;
      }
      const c = questions[idx];
      q = { c, misses: 0, wrongRecorded: false, given: null, clicked: new Set() };
      phase = 'ask';
      phaseAt = performance.now();
      // The button now means Skip: take focus off it so a second Enter can't skip an untried country.
      if (document.activeElement === actionBtn) root.focus({ preventScroll: true });
      map.clearOverlay();
      if (zoomedIn) {
        zoomedIn = false;
        focusHome(650);
      }
      flagImg.src = flagUrl(c);
      kicker.textContent = `Find · ${idx + 1} of ${total}`;
      nameEl.textContent = c.name;
      for (const el of [nameEl, flagImg]) {
        el.classList.remove('is-in');
        void el.offsetWidth;
        el.classList.add('is-in');
      }
      setAction('skip');
      updatePips();
      session.setStatus(`${total - idx} to go`);
      if (idx === 0) {
        say('is-intro', icon('crosshair', { size: 16 }),
          h('span', 'Click ', h('b', c.name), ' on the map. Scroll or use + to zoom; tiny countries are dots.'));
      } else {
        say('is-intro', icon('crosshair', { size: 16 }), h('span', 'Where is ', h('b', c.name), '?'));
      }
    }

    function found(e) {
      const c = q.c;
      const tries = q.misses + 1;
      phase = 'found';
      phaseAt = performance.now();
      if (q.misses === 0) session.correct({ id: c.id, skill: 'map', points: POINTS[0], anchor: anchorOf(e) });
      else session.correct({ points: POINTS[q.misses], anchor: anchorOf(e) });
      foundCount++;
      session.setScore(foundCount);
      results.set(c.id, { tries, given: q.given });
      known.add(c.id);
      map.setState(c.id, tries === 1 ? 'correct' : 'found');
      map.pulse(c.id, { cls: 'pulse-good' });
      updatePips();
      setAction('wait');
      const how = tries === 1 ? 'First try!' : tries === 2 ? 'Got it on the second try.' : 'Found on the last try. Nice save!';
      say('is-good', icon('check', { size: 18 }), h('span', h('b', c.name), ` · ${how}`));
      later(ask, NEXT_MS);
    }

    /** A wrong click. `other` = a country, `terr` = a territory feature, `point` = [lon, lat] of the click. */
    function miss({ other = null, terr = null, point = null }, e) {
      const t = q.c;
      // Clicking a country already tried for this question just repeats the guidance; it costs no try.
      const repeat = !!other && q.clicked.has(other.id);
      if (other) q.clicked.add(other.id);
      if (!repeat) {
        q.misses++;
        if (!q.wrongRecorded) {
          q.wrongRecorded = true;
          session.wrong({ id: t.id, skill: 'map', anchor: anchorOf(e) });
        } else {
          session.breakCombo();
          sfx.wrong();
        }
      }

      let what;
      let km;
      let deg;
      if (other) {
        if (!q.given) q.given = other.name;
        known.add(other.id);
        map.flash(other.id, 'wrong', 1000);
        km = countryDistance(other.id, t.id);
        deg = bearing(other.center, t.center);
        what = h('b', other.name);
      } else {
        const name = terr ? terr.properties.name : 'ocean';
        if (!q.given) q.given = terr ? name : 'the ocean';
        if (point) map.pulse(point, { cls: 'pulse-bad', duration: 1300 });
        km = point ? pointToCountry(point, t.id) : null;
        deg = point ? bearing(point, t.center) : null;
        what = terr ? h('span', h('b', name), ` (${String(terr.properties.of || '').replace(/\s*\(.*\)\s*$/, '')})`) : h('b', 'ocean');
      }

      const left = TRIES - q.misses;
      if (km == null || deg == null) {
        say('is-bad', icon('x', { size: 18 }), h('span', 'Not there. ', left ? `${left} ${left === 1 ? 'try' : 'tries'} left.` : ''));
      } else {
        const dir = compassLong(deg);
        const where = other
          ? km < 1 ? `${t.name} borders it, to the ${dir}.` : `${t.name} is ${roundKm(km)} ${dir}.`
          : km < 1 ? `${t.name} is right there. Look closely!` : `${t.name} is ${roundKm(km)} ${dir} of there.`;
        say('is-bad', arrow(deg, `Direction: ${dir}`),
          h('span', 'That’s ', what, '. ', where),
          left ? h('span.findmap-left', `${left} ${left === 1 ? 'try' : 'tries'} left`) : null);
      }
      updatePips();
      if (!left && !repeat) reveal(false);
    }

    /** Show where the country is (after three misses, or Skip). */
    function reveal(skipped) {
      const c = q.c;
      if (skipped) {
        if (!q.wrongRecorded) {
          q.wrongRecorded = true;
          session.wrong({ id: c.id, skill: 'map', anchor: actionBtn });
        } else session.breakCombo();
      } else sfx.reveal();
      phase = 'reveal';
      phaseAt = performance.now();
      results.set(c.id, { tries: null, given: q.given });
      known.add(c.id);
      map.setState(c.id, 'missed');
      map.pulse(c.id, { cls: 'pulse-bad', duration: 3600 });
      showWhere(c);
      zoomedIn = true;
      updatePips();
      setAction('next');
      feedback.className = 'findmap-feedback is-reveal';
      feedback.replaceChildren(h('div.reveal-card.is-bad.findmap-reveal',
        h('img.flag-md', { src: flagUrl(c), alt: '' }),
        h('div.findmap-reveal-text',
          h('div.findmap-reveal-title', skipped ? 'Here it is: ' : 'This is ', h('b', c.name)),
          h('div.findmap-reveal-fact', factFor(c))),
        h('span.findmap-enter', h('kbd', 'Enter'), ' next')));
      actionBtn.focus({ preventScroll: true });
    }

    /** Label the revealed country and zoom in close enough to see it, microstates included. */
    function showWhere(c) {
      if (!isTiny(c)) {
        map.addLabel(c.id, c.name);
        map.zoomToCountry(c.id, { context: 3, maxScale: c.area < 40000 ? 12 : 8 });
        return;
      }
      map.addMarker(c.center, { cls: 'findmap-ring', r: 10, label: c.name });
      if (c.borders.length) {
        map.zoomToCountry(c.id, { context: 3, maxScale: 40 });
        return;
      }
      const near = nearestOnMap(map, c);
      if (near.id && near.dist <= NEAR_FIT_MAX) map.fitIds([c.id, near.id], { maxScale: 24 });
      else map.zoomToCountry(c.id, { context: 3, maxScale: 24 });
    }

    /* ---------- clicks */
    /** The second click of a double-click is not a new guess. */
    const isRepeatClick = (e) => !!e && e.detail > 1;

    function clickCountry(c, e) {
      if (!canAnswer() || !c || isRepeatClick(e)) return;
      if (c.id === q.c.id) found(e);
      else miss({ other: c }, e);
    }

    function clickTerritory(f, e) {
      if (!canAnswer() || !f || isRepeatClick(e)) return;
      const point = map.pointerLonLat(e);
      miss({ terr: f, point: validLonLat(point) ? point : null }, e);
    }

    function clickBackground(lonlat, e) {
      if (!canAnswer() || isRepeatClick(e)) return;
      const t = e && e.target;
      if (t && t.classList && t.classList.contains('worldmap')) return; // outside the globe outline
      const hitId = t && t.closest ? t.closest('[data-id]')?.getAttribute('data-id') : null;
      const other = hitId ? geo.byId.get(hitId) : validLonLat(lonlat) ? countryAt(lonlat) : null;
      if (other && other.id === q.c.id) found(e);
      else if (other) miss({ other }, e);
      else if (validLonLat(lonlat)) miss({ point: lonlat }, e);
    }

    function onAction(e) {
      if (ended || session.isPaused) return;
      if ((e && e.detail > 1) || performance.now() - phaseAt < ACTION_GUARD_MS) return;
      if (phase === 'ask') reveal(true);
      else if (phase === 'reveal') ask();
    }
    actionBtn.addEventListener('click', onAction);

    const onKey = (e) => {
      if (ended || session.isPaused || document.querySelector('.modal-backdrop')) return;
      if (e.key !== 'Enter' || e.repeat || phase !== 'reveal' || performance.now() - phaseAt < ACTION_GUARD_MS) return;
      if (e.target && e.target.closest && e.target.closest('button, a, input')) return; // the focused control handles it
      e.preventDefault();
      ask();
    };
    window.addEventListener('keydown', onKey);

    /* ---------- end */
    function end(gaveUp) {
      if (ended) return;
      ended = true;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      const missed = [];
      const mapStates = {};
      const details = [];
      for (const c of questions) {
        const r = results.get(c.id);
        const ok = !!(r && r.tries);
        if (ok) mapStates[c.id] = r.tries === 1 ? 'correct' : 'found';
        else {
          mapStates[c.id] = 'missed';
          missed.push(c.id);
        }
        details.push({ id: c.id, correct: ok, given: r && r.given && !ok ? r.given : null, expected: c.name });
      }
      session.finish({ score: foundCount, total, gaveUp, missed, mapStates, details });
    }

    ask();

    return {
      destroy() {
        ended = true;
        for (const t of timers) clearTimeout(t);
        timers.clear();
        actionBtn.removeEventListener('click', onAction);
        window.removeEventListener('keydown', onKey);
        map.destroy();
      },
    };
  },
};
