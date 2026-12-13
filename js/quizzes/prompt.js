/**
 * Engine: prompt — one question at a time, answered by typing or by picking one of four choices.
 *
 * Variants (config.variant):
 *   flag     a big flag → name the country                      (skill 'flag')
 *   capital  "What is the capital of X?" → name the capital     (skill 'capital'); the reveal shows a mini map
 *   shape    the country's silhouette → name it                 (skill 'shape'); outlines from data/shapes.json
 *            (flat Mercator map); Vatican City, Monaco, San Marino and Nauru have none and are skipped
 *   mapid    a country glows on a persistent WorldMap → name it  (skill 'map')
 *   mixed    Daily Challenge: 10 world questions from dailyRng('daily'), cycling flag/capital/mapid/shape, choice mode
 *   review   Smart Review: due + weak items across skills (max 15); with config.ids each id's weakest skill;
 *            topped up with unseen countries of the region when there are fewer than 5
 *
 * Typing: Enter submits. A different real country is wrong and gets named; one small typo of the right answer is
 * forgiven (and the reveal says how it's spelled); well-known non-countries get a one-line note; unrecognised text
 * shakes the box and does not count. Skip counts as wrong.
 * Choice: 4 options (distractors from the same subregion, then continent, then anywhere), keys 1–4.
 * After each answer a reveal card shows the right answer and one learning fact. Correct answers auto-advance after
 * ~1.1 s (paused while the quiz is paused); wrong ones wait for Enter / Next so there is time to study.
 */
import { h, svg } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo, countriesIn, flagUrl, mapOptionsForRegion, loadShapes, fmtArea, fmtPopulation } from '../core/data.js';
import { WorldMap } from '../map/worldmap.js';
import { editDistance, norm } from '../core/match.js';
import { explainNonCountry } from '../quiz/answer-input.js';
import { mulberry32, dailyRng, shuffle } from '../core/rng.js';
import * as store from '../core/store.js';

const AUTO_NEXT_MS = 1100;
const TICK_MS = 50;
const MAP_MOVE_MS = 650;
const TINY_PULSE_MS = 2600;
const MAX_DOTS = 30;
const REVIEW_CAP = 15;
const DAILY_COUNT = 10;

const VARIANT_SKILL = { flag: 'flag', capital: 'capital', shape: 'shape', mapid: 'map' };
const SKILL_VARIANT = { flag: 'flag', capital: 'capital', shape: 'shape', map: 'mapid' };
const MIXED_CYCLE = ['flag', 'capital', 'mapid', 'shape'];
const TOPUP_SKILLS = ['flag', 'map', 'capital', 'shape'];
const KICKER = {
  flag: ['flag', 'Flag'],
  capital: ['landmark', 'Capital city'],
  shape: ['shapes', 'Silhouette'],
  mapid: ['map-pin', 'On the map'],
};

// Silhouettes come from data/shapes.json (tools/build_shapes.py: Natural Earth 1:10m outlines on the familiar flat
// Mercator map), fetched the first time a quiz needs them. Vatican City, Monaco, San Marino and Nauru are too small
// to have an outline worth drawing, so they never get a shape question.
const NEEDS_SHAPES = new Set(['shape', 'mixed', 'review']);
let SHAPES = null; // Map id → { w, h, d, dots?, sparse? } once loaded
const hasShape = (c) => !!(SHAPES && SHAPES.has(c.id));

/* ------------------------------------------------------------------ question building */

function standardQuestions(config, variant, rand) {
  const source = config.ids ? config.ids.map((id) => geo.byId.get(id)) : countriesIn(config.region);
  let pool = [...new Set(source.filter(Boolean))];
  if (variant === 'shape') pool = pool.filter(hasShape);
  const n = config.count === 'all' ? pool.length : Math.min(pool.length, Number(config.count) || 10);
  return shuffle(pool, rand).slice(0, n).map((c) => ({ c, variant, skill: VARIANT_SKILL[variant] }));
}

function dailyQuestions(rand) {
  const order = shuffle(geo.countries, rand);
  const used = new Set();
  const out = [];
  for (let i = 0; i < DAILY_COUNT; i++) {
    let variant = MIXED_CYCLE[i % MIXED_CYCLE.length];
    if (variant === 'shape' && !SHAPES) variant = 'mapid'; // outlines could not load (offline): ask it on the map
    const c = order.find((x) => !used.has(x.id) && (variant !== 'shape' || hasShape(x)));
    if (!c) break;
    used.add(c.id);
    out.push({ c, variant, skill: VARIANT_SKILL[variant] });
  }
  return out;
}

/** Skill to practise for one country: the one with the most trouble, then an unseen one, then the least boxed. */
function weakestSkill(id) {
  const c = geo.byId.get(id);
  let best = null;
  let bestRank = Infinity;
  for (const skill of store.SKILLS) {
    if (skill === 'shape' && !hasShape(c)) continue;
    const e = store.masteryEntry(skill, id);
    const rank = !e || !e.s ? 5 : e.w > 0 ? e.b + e.c / e.s : 10 + e.b;
    if (rank < bestRank) {
      bestRank = rank;
      best = skill;
    }
  }
  return best || 'map';
}

function reviewQuestions(config, rand) {
  const regionIds = countriesIn(config.region).map((c) => c.id);
  const cap = config.count === 'all' || !config.count ? REVIEW_CAP : Math.min(REVIEW_CAP, Number(config.count) || REVIEW_CAP);
  const items = [];
  const keys = new Set();
  const add = (id, skill) => {
    const c = geo.byId.get(id);
    if (!c) return;
    if (skill === 'shape' && !hasShape(c)) skill = 'map';
    const key = `${id}|${skill}`;
    if (keys.has(key)) return;
    keys.add(key);
    items.push({ c, skill, variant: SKILL_VARIANT[skill] });
  };

  if (config.ids) {
    for (const id of new Set(config.ids)) add(id, weakestSkill(id));
  } else {
    const due = [];
    for (const skill of store.SKILLS) for (const id of store.dueItems(skill, regionIds)) due.push({ id, skill, d: store.masteryEntry(skill, id).d });
    due.sort((a, b) => a.d - b.d).forEach((x) => add(x.id, x.skill));
    const weak = [];
    for (const skill of store.SKILLS) {
      for (const id of store.weakItems(skill, REVIEW_CAP, regionIds)) {
        const e = store.masteryEntry(skill, id);
        weak.push({ id, skill, acc: e.c / e.s });
      }
    }
    weak.sort((a, b) => a.acc - b.acc).forEach((x) => add(x.id, x.skill));
  }

  if (items.length < 5) {
    // Practice runs (config.ids) get a light top-up to 5; an empty or nearly empty history gets a fresh set of 10.
    const target = Math.min(cap, config.ids ? 5 : 10);
    const usedIds = new Set(items.map((q) => q.c.id));
    const unseen = (id) => store.SKILLS.every((s) => !store.masteryEntry(s, id));
    const rest = shuffle(regionIds.filter((id) => !usedIds.has(id)), rand);
    const fill = [...rest.filter(unseen), ...rest.filter((id) => !unseen(id))];
    for (let k = 0; items.length < target && k < fill.length; k++) add(fill[k], TOPUP_SKILLS[k % TOPUP_SKILLS.length]);
  }
  return spreadOut(shuffle(items.slice(0, cap), rand));
}

/** Avoid the same country twice in a row (review can ask one country under two skills). */
function spreadOut(list) {
  const a = list.slice();
  for (let i = 1; i < a.length; i++) {
    if (a[i].c.id !== a[i - 1].c.id) continue;
    const j = a.findIndex((q, k) => k > i && q.c.id !== a[i - 1].c.id);
    if (j > 0) [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Four options: the answer + distractors from the same subregion, then continent, then anywhere. */
function optionsFor(q, rand) {
  const c = q.c;
  const others = geo.countries.filter((o) => o.id !== c.id && (q.variant !== 'capital' || norm(o.capital) !== norm(c.capital)));
  const tiers = [
    others.filter((o) => o.subregion === c.subregion),
    others.filter((o) => o.continent === c.continent && o.subregion !== c.subregion),
    others.filter((o) => o.continent !== c.continent),
  ];
  const picked = [];
  for (const tier of tiers) {
    for (const o of shuffle(tier, rand)) {
      if (picked.length >= 3) break;
      picked.push(o.id);
    }
  }
  return shuffle([c.id, ...picked], rand);
}

/* ------------------------------------------------------------------ text helpers */

function listJoin(names) {
  if (names.length <= 1) return names[0] || '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function neighbourFact(c) {
  const names = c.neighbors.map((x) => x.name);
  if (!names.length) return `${c.name} has no land borders. Its capital is ${c.capital}.`;
  const list = names.length > 5 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : listJoin(names);
  return c.landlocked ? `${c.name} is landlocked, bordered by ${list}.` : `${c.name} borders ${list}.`;
}

function areaFact(c) {
  const rank = c.areaRank === 1 ? 'the largest country' : `the ${ordinal(c.areaRank)} largest country`;
  return `${c.name} is ${rank} by area (${fmtArea(c.area)}), home to ${fmtPopulation(c.population)} people.`;
}

function factFor(q) {
  const c = q.c;
  if (q.variant === 'flag') return `${c.name} is in ${c.subregion}. Its capital is ${c.capital}.`;
  if (q.variant === 'capital') return c.capitalNote || neighbourFact(c);
  if (q.variant === 'shape') return areaFact(c);
  return neighbourFact(c);
}

const answerLabel = (q, id = q.c.id) => (q.variant === 'capital' ? geo.byId.get(id).capital : geo.byId.get(id).name);

/** Does the text spell one of the target's accepted names with a single slip (names of 6+ letters)? */
function isTypo(text, names) {
  const t = norm(text);
  if (t.length < 5) return false;
  return names.some((n) => n.replace(/\s/g, '').length >= 6 && editDistance(t, n) <= 1);
}

/** "A or B", "A, B or C". */
function orNames(names) {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names[0] || '';
}

/**
 * Judge a typed answer → { kind: 'correct'|'wrong'|'note'|'unknown', how, givenId, msg }.
 * Notes and unknowns don't count as an answer: the player can retype or Skip.
 */
function judge(text, q) {
  const isCapital = q.variant === 'capital';
  const m = isCapital ? geo.capitalMatcher : geo.countryMatcher;
  const label = (id) => (isCapital ? geo.byId.get(id).capital : geo.byId.get(id).name);
  const what = isCapital ? 'capital' : 'country';
  const target = q.c.id;
  const typed = text.trim();

  const ids = m.matchAll(text);
  // One name for several answers ("Congo", "Korea"): learn to tell them apart instead of getting a free pass.
  if (ids.length > 1) return { kind: 'note', msg: `“${typed}” could be ${orNames(ids.map(label))}. Which one do you mean?` };
  if (ids.length) return ids[0] === target ? { kind: 'correct', how: 'exact' } : { kind: 'wrong', givenId: ids[0] };

  if (!isCapital) {
    const note = explainNonCountry(text);
    if (note) return { kind: 'note', msg: note };
  }
  const f = m.fuzzy(text);
  if (isTypo(text, m.aliasesById.get(target) || []) || (f && f.id === target)) {
    // "Dominican" is one slip from Dominica but also the start of Dominican Republic: ask for the full name.
    const starts = m.extensions(text, null, target);
    if (starts.length) return { kind: 'note', msg: `“${typed}” is the start of ${orNames(starts.map(label))}. Type the full name you mean.` };
    return { kind: 'correct', how: 'fuzzy' };
  }
  if (f) return { kind: 'wrong', givenId: f.id };

  if (isCapital) {
    const cid = geo.countryMatcher.match(text);
    if (cid) {
      const name = geo.byId.get(cid).name;
      return { kind: 'note', msg: cid === target ? `${name} is the country. What is its capital city?` : `${name} is a country. Type a capital city.` };
    }
    const note = explainNonCountry(text);
    if (note) return { kind: 'note', msg: `${note} Type a capital city.` };
  } else if (geo.capitalMatcher.match(text)) {
    return { kind: 'note', msg: `${typed} is a capital city. Type the country's name.` };
  }
  const near = m.near(text).map(label);
  return {
    kind: 'unknown',
    msg: `“${typed}” isn't a ${what} we know. ${near.length ? `Did you mean ${orNames(near)}?` : 'Check the spelling, or press Skip.'}`,
  };
}

/* ------------------------------------------------------------------ silhouette */

/**
 * The country's outline as it looks on a flat map (Mercator, centred on the country): islands that belong with it
 * are kept, far-flung ones (Alaska, the Canaries, French Guiana) left out. Atoll nations add dots for islands too
 * small to see. The path sits in a box whose longest side is 1000; the frame around it is 4:3.
 */
function silhouette(c) {
  const s = SHAPES.get(c.id);
  const pad = Math.max(s.w, (s.h * 4) / 3) * 0.045;
  const vw = s.w + 2 * pad;
  const vh = s.h + 2 * pad;
  const r = Math.max(vw / 320, vh / 240) * (s.sparse ? 4.5 : 3.5); // dot radius ≈ 4 px at quiz size
  return svg('svg', { class: 'prompt-shape-svg', viewBox: `${-pad} ${-pad} ${vw} ${vh}`, role: 'img', 'aria-label': 'Country silhouette' },
    s.d ? svg('path', { class: s.sparse ? 'prompt-shape-path is-sparse' : 'prompt-shape-path', d: s.d, 'fill-rule': 'evenodd' }) : null,
    (s.dots || []).map(([x, y]) => svg('circle', { class: 'prompt-shape-dot', cx: x, cy: y, r: r.toFixed(1) })));
}

/** Shape quizzes wait for data/shapes.json; if it can't load, shape questions are skipped (or explained). */
function whenShapesReady(stage, ctx) {
  let destroyed = false;
  let game = null;
  const holder = h('div.prompt.prompt-empty');
  stage.append(holder);
  const boot = () => {
    holder.replaceChildren(h('div.empty-state', h('p.muted', { role: 'status' }, 'Loading country shapes…')));
    loadShapes().then((shapes) => {
      SHAPES = shapes;
      if (destroyed) return;
      holder.remove();
      game = engine.start(stage, ctx);
    }, () => {
      if (destroyed) return;
      if (ctx.config.variant !== 'shape') {
        // Daily Challenge / Smart Review still work without outlines: those questions use the other skills.
        holder.remove();
        game = engine.start(stage, { ...ctx, noShapes: true });
        return;
      }
      holder.replaceChildren(h('div.empty-state',
        h(`div.hud-icon.hue-${ctx.quiz.hue}`, icon(ctx.quiz.icon, { size: 22 })),
        h('h2', 'The country shapes could not load'),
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
}

/* ------------------------------------------------------------------ engine */

const engine = {
  start(stage, ctx) {
    const { quiz, config, session } = ctx;
    const variant = config.variant || 'flag';
    if (NEEDS_SHAPES.has(variant) && !SHAPES && !ctx.noShapes) return whenShapesReady(stage, ctx);
    const isDaily = variant === 'mixed';
    const rand = isDaily ? dailyRng('daily') : mulberry32(config.seed);
    const mode = isDaily ? 'choice' : config.mode === 'type' ? 'type' : 'choice';
    const questions = isDaily ? dailyQuestions(rand)
      : variant === 'review' ? reviewQuestions(config, rand)
      : standardQuestions(config, variant, rand);
    if (mode === 'choice') for (const q of questions) q.options = optionsFor(q, rand);

    /* ---------- empty pool */
    if (!questions.length) {
      session.begin({ total: 0, showCombo: false });
      stage.append(h('div.prompt.prompt-empty',
        h('div.empty-state',
          h(`div.hud-icon.hue-${quiz.hue}`, icon(quiz.icon, { size: 22 })),
          h('h2', 'No questions to ask here'),
          h('p.muted', variant === 'shape'
            ? 'None of these countries has an outline we can draw (Vatican City, Monaco, San Marino and Nauru are too tiny). Try another region.'
            : 'This selection has no countries in it. Pick a region and try again.'),
          h('a.btn.btn-primary', { href: '#/' }, icon('home', { size: 16 }), 'Back to quizzes'))));
      return { destroy() {} };
    }

    const total = questions.length;
    const results = new Array(total).fill(null);
    const usesMap = questions.some((q) => q.variant === 'mapid');
    const mapRegion = isDaily ? 'world' : config.region;
    let index = -1;
    let phase = 'ask'; // 'ask' | 'reveal' | 'done'
    let score = 0;
    let ended = false;
    let autoTimer = null;
    let autoElapsed = 0;
    let pulseTimer = null;
    let snapTimer = null;
    let miniMap = null;
    let lastOk = false;

    /* ---------- layout */
    const root = h(`div.prompt.prompt-v-${variant}`);
    const mapBox = usesMap ? h('div.prompt-map') : null;
    const cardSlot = h('div.prompt-card-slot');
    const answerBox = h('div.prompt-answers');
    const revealSlot = h('div.prompt-reveal-slot', { 'aria-live': 'polite' });
    const panel = h('div.prompt-panel', h('div.prompt-inner', cardSlot, answerBox, revealSlot));
    root.append(...[mapBox, panel].filter(Boolean));
    stage.append(root);

    /* ---------- persistent map (mapid questions) */
    let map = null;
    if (usesMap) {
      map = new WorldMap(mapBox, { ...mapOptionsForRegion(mapRegion), interactive: false });
      if (!isDaily && !config.ids && mapRegion !== 'world') map.setInPlay(countriesIn(mapRegion).map((c) => c.id));
      map.focusRegion(mapRegion, { duration: 0 });
    }
    let mapFramed = false;
    /** Move the camera; d3 transitions run on requestAnimationFrame, so snap to the end state in case rAF is throttled. */
    const moveCamera = (go) => {
      clearTimeout(snapTimer);
      if (!mapFramed) {
        mapFramed = true;
        go(0);
        return;
      }
      go(MAP_MOVE_MS);
      snapTimer = setTimeout(() => go(0), MAP_MOVE_MS + 150);
    };
    const frameTarget = (id) => moveCamera((duration) => map.zoomToCountry(id, { context: 3, duration }));
    let picked = null; // { id, prev } — the wrong country picked in a map question, highlighted during the reveal
    const clearPicked = () => {
      if (picked && map) map.setState(picked.id, picked.prev);
      picked = null;
    };

    /* ---------- type mode controls (persistent) */
    let input = null;
    let feedback = null;
    let submitBtn = null;
    let skipBtn = null;
    if (mode === 'type') {
      input = h('input.answer-input', {
        type: 'text', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: false,
        enterkeyhint: 'go',
      });
      submitBtn = h('button.btn.btn-primary.prompt-submit', { type: 'button', onclick: () => submit() }, icon('check', { size: 16 }), h('span', 'Answer'));
      skipBtn = h('button.btn.btn-ghost.prompt-skip', { type: 'button', title: 'Skip (counts as a miss)', onclick: () => skip() }, icon('skip-forward', { size: 16 }), h('span', 'Skip'));
      feedback = h('div.answer-feedback.prompt-feedback', { 'aria-live': 'polite' });
      answerBox.append(
        h('div.answer-bar.prompt-answer-bar', h('label.answer-field', icon('keyboard', { size: 18 }), input), submitBtn, skipBtn),
        feedback);
      input.addEventListener('input', () => {
        if (phase === 'ask' && feedback.classList.contains('is-bad')) idleHint();
      });
    }
    const say = (node, cls = '') => {
      if (!feedback) return;
      feedback.className = `answer-feedback prompt-feedback ${cls}`.trim();
      feedback.replaceChildren(node);
    };
    const idleHint = () => say(h('span.muted', 'Press ', h('kbd', 'Enter'), ' to answer. One small typo is forgiven.'));

    /* ---------- progress */
    const progressEl = () => {
      if (total <= MAX_DOTS) {
        return h('div.prompt-dots', { 'aria-hidden': 'true' }, questions.map((_, i) => {
          const r = results[i];
          const cls = i === index && !r ? '.is-current' : r ? (r.correct ? '.is-good' : '.is-bad') : '';
          return h(`i.prompt-dot${cls}`);
        }));
      }
      const done = results.filter(Boolean).length;
      return h('div.prompt-progress', { 'aria-hidden': 'true' },
        h('div.prompt-progress-bar', h('i', { style: { width: `${(done / total) * 100}%` } })),
        h('span.prompt-progress-text', `${Math.min(index + 1, total)} / ${total}`));
    };
    let dotsEl = null;
    const refreshProgress = () => {
      const next = progressEl();
      if (dotsEl) dotsEl.replaceWith(next);
      dotsEl = next;
    };

    /* ---------- prompt card */
    function renderCard(q) {
      const c = q.c;
      const [kIcon, kText] = KICKER[q.variant];
      const kicker = h('div.prompt-kicker.prompt-kicker-row', icon(kIcon, { size: 14 }), h('span', kText));
      let visual = null;
      let question;
      if (q.variant === 'flag') {
        visual = h('div.prompt-flag-wrap', h('img.flag-lg.prompt-flag', { src: flagUrl(c), alt: 'Flag to identify', draggable: 'false' }));
        question = 'Which country flies this flag?';
      } else if (q.variant === 'capital') {
        question = h('span.prompt-capital-q', 'What is the capital of ',
          h('span.prompt-capital-name', h('img.flag-sm', { src: flagUrl(c), alt: '' }), c.name), '?');
      } else if (q.variant === 'shape') {
        visual = h(`div.prompt-shape.hue-${quiz.hue}`, silhouette(c));
        question = 'Which country has this shape?';
      } else {
        question = 'Which country is highlighted?';
      }
      dotsEl = null;
      refreshProgress();
      const card = h(`div.prompt-card.prompt-card-${q.variant}`, kicker, visual, h('h2.prompt-question', question), dotsEl);
      cardSlot.replaceChildren(card);
    }

    /* ---------- choices */
    let choiceBtns = [];
    function renderChoices(q) {
      choiceBtns = q.options.map((id, i) => h('button.choice.prompt-choice', {
        type: 'button', dataset: { id }, 'aria-keyshortcuts': String(i + 1),
        onclick: () => choose(i),
      }, h('span.choice-key', String(i + 1)), h('span.prompt-choice-label', answerLabel(q, id))));
      answerBox.replaceChildren(h('div.choices.prompt-choices', { role: 'group', 'aria-label': 'Answer options' }, choiceBtns));
    }

    /* ---------- flow */
    function ask(i) {
      index = i;
      phase = 'ask';
      lastOk = false;
      const q = questions[i];
      stopAuto();
      clearInterval(pulseTimer);
      pulseTimer = null;
      miniMap && miniMap.destroy();
      miniMap = null;
      clearPicked();
      revealSlot.replaceChildren();
      session.setStatus(`Question ${i + 1} of ${total}`);
      root.classList.toggle('is-map', q.variant === 'mapid');
      root.classList.remove('is-revealed');
      renderCard(q);
      if (mode === 'choice') renderChoices(q);
      else {
        input.readOnly = false;
        input.value = '';
        input.placeholder = q.variant === 'capital' ? 'Type the capital city…' : 'Type the country…';
        input.setAttribute('aria-label', q.variant === 'capital' ? `Capital of ${q.c.name}` : 'Country name');
        submitBtn.disabled = false;
        skipBtn.disabled = false;
        idleHint();
        setTimeout(() => {
          if (!ended && !session.isPaused && phase === 'ask') input.focus();
        }, 30);
      }
      if (q.variant === 'mapid') {
        map.setState(q.c.id, 'target');
        frameTarget(q.c.id);
        if (map.base.byId.get(q.c.id)?.tiny) {
          map.pulse(q.c.id);
          pulseTimer = setInterval(() => {
            if (!session.isPaused) map.pulse(q.c.id);
          }, TINY_PULSE_MS);
        }
      }
    }

    function choose(i) {
      if (ended || phase !== 'ask' || session.isPaused || mode !== 'choice') return;
      const q = questions[index];
      const id = q.options[i];
      if (!id) return;
      const ok = id === q.c.id;
      choiceBtns.forEach((b, k) => {
        b.disabled = true;
        if (q.options[k] === q.c.id) b.classList.add('is-correct');
      });
      if (!ok) choiceBtns[i].classList.add('is-wrong');
      resolve(ok, { givenId: ok ? null : id, given: answerLabel(q, id), anchor: choiceBtns[i] });
    }

    function submit() {
      if (ended || phase !== 'ask' || session.isPaused || mode !== 'type') return;
      const q = questions[index];
      const text = input.value;
      if (!norm(text)) {
        shake();
        say(h('span', 'Type an answer first, or press Skip.'), 'is-info');
        return;
      }
      const r = judge(text, q);
      if (r.kind === 'note') {
        input.value = '';
        say(h('span', icon('info', { size: 16 }), ' ', r.msg), 'is-warn');
        return;
      }
      if (r.kind === 'unknown') {
        shake();
        say(h('span', r.msg), 'is-bad');
        return;
      }
      resolve(r.kind === 'correct', { how: r.how, givenId: r.kind === 'wrong' ? r.givenId : null, given: text.trim(), anchor: input.parentElement });
    }

    function skip() {
      if (ended || phase !== 'ask' || session.isPaused || mode !== 'type') return;
      resolve(false, { skipped: true, anchor: input.parentElement });
    }

    function shake() {
      input.classList.remove('shake');
      void input.offsetWidth;
      input.classList.add('shake');
    }

    function resolve(ok, { how = 'exact', givenId = null, given = null, skipped = false, anchor = null } = {}) {
      const q = questions[index];
      const id = q.c.id;
      phase = 'reveal';
      lastOk = ok;
      root.classList.add('is-revealed');
      results[index] = { correct: ok, given: ok ? null : given, skipped };
      if (ok) {
        score++;
        session.correct({ id, skill: q.skill, anchor });
        session.setScore(score);
      } else {
        session.wrong({ id, skill: q.skill, anchor });
      }
      if (mode === 'type') {
        input.readOnly = true;
        submitBtn.disabled = true;
        skipBtn.disabled = true;
        say(ok
          ? h('span.muted', 'Next one coming up. Start typing to jump straight to it.')
          : h('span', 'Take a look, then press ', h('kbd', 'Enter'), ' for the next one.'));
      }
      if (q.variant === 'mapid') {
        map.setState(id, ok ? 'correct' : 'missed');
        map.pulse(id, { cls: ok ? 'pulse-good' : 'pulse-bad' });
        if (givenId && givenId !== id) {
          picked = { id: givenId, prev: map.getState(givenId) };
          map.setState(givenId, 'selected');
          moveCamera((duration) => map.fitIds([id, givenId], { duration, maxScale: 10 }));
        }
      }
      const card = cardSlot.firstChild;
      card.classList.add(ok ? 'is-good' : 'is-bad');
      refreshProgress();
      renderReveal(q, { ok, how, givenId, skipped });
      if (ok) startAuto();
    }

    function renderReveal(q, { ok, how, givenId, skipped }) {
      const c = q.c;
      const last = index === total - 1;
      const title = ok ? (how === 'fuzzy' ? 'Close enough!' : 'Correct!') : skipped ? 'Skipped' : 'Not quite';
      const answerLine = q.variant === 'capital'
        ? h('div.prompt-reveal-answer', h('img.flag-sm', { src: flagUrl(c), alt: '' }), h('span', 'The capital of ', c.name, ' is ', h('b', c.capital), '.'))
        : h('div.prompt-reveal-answer', h('img.flag-sm', { src: flagUrl(c), alt: '' }), h('span', ok ? 'It is ' : 'It was ', h('b', c.name), '.'));
      let note = null;
      if (ok && how === 'fuzzy') {
        note = h('div.prompt-reveal-note', icon('sparkles', { size: 14 }), h('span', 'It’s spelled ', h('b', answerLabel(q)), '.'));
      } else if (!ok && givenId) {
        const g = geo.byId.get(givenId);
        if (q.variant === 'capital') note = h('div.prompt-reveal-note.is-bad', h('span', h('b', g.capital), ` is the capital of ${g.name}.`));
        else if (q.variant === 'flag') note = h('div.prompt-reveal-note.is-bad', h('span', 'You said ', h('b', g.name), '. Its flag looks like this:'), h('img.flag-sm', { src: flagUrl(g), alt: `Flag of ${g.name}` }));
        else if (q.variant === 'mapid') note = h('div.prompt-reveal-note.is-bad', h('span', 'You said ', h('b', g.name), ', shown in blue on the map.'));
        else note = h('div.prompt-reveal-note.is-bad', h('span', 'You said ', h('b', g.name), '.'));
      }
      const nextBtn = h(`button.btn.btn-sm.prompt-next${ok ? '.btn-ghost' : '.btn-primary'}`, { type: 'button', onclick: () => next() },
        h('span', last ? 'See results' : 'Next'), icon('arrow-right', { size: 16 }));
      let miniBox = null;
      if (q.variant === 'capital') miniBox = h('div.prompt-minimap');
      const cardEl = h(`div.reveal-card.prompt-reveal${ok ? '.is-good' : '.is-bad'}`,
        h('div.prompt-reveal-icon', icon(ok ? 'check' : 'x', { size: 22, stroke: 3 })),
        h('div.prompt-reveal-body',
          h('div.prompt-reveal-title', title),
          answerLine,
          note,
          h('div.prompt-reveal-fact', icon('lightbulb', { size: 14 }), h('span', factFor(q)))),
        h('div.prompt-reveal-side', nextBtn, ok ? null : h('span.prompt-reveal-key', h('kbd', 'Enter'))),
        miniBox,
        ok ? h('div.prompt-autobar', h('i', { style: { animationDuration: `${AUTO_NEXT_MS}ms` } })) : null);
      revealSlot.replaceChildren(cardEl);
      if (miniBox) {
        miniMap = new WorldMap(miniBox, { ...mapOptionsForRegion(c.region), interactive: false, zoomable: false, controls: false });
        miniMap.setState(c.id, 'active');
        miniMap.zoomToCountry(c.id, { context: 3, duration: 0 });
        // The small box shrinks the 1000-unit map a lot: scale the marker and its label back up to a readable size.
        const fit = Math.min(miniBox.clientWidth / miniMap.W, miniBox.clientHeight / miniMap.H);
        const k = fit > 0 ? Math.min(4, Math.max(1, 1 / fit)) : 2.5;
        miniBox.style.setProperty('--prompt-mini-k', k.toFixed(2));
        if (c.capitalPos) miniMap.addMarker(c.capitalPos, { cls: 'capital', r: 4.5 * k, label: c.capital });
      }
      if (!ok && mode === 'choice') nextBtn.focus({ preventScroll: true });
      if (typeof cardEl.scrollIntoView === 'function' && root.scrollHeight > root.clientHeight) {
        cardEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }

    /* ---------- auto-advance after a correct answer (pause-aware) */
    function startAuto() {
      stopAuto();
      autoElapsed = 0;
      autoTimer = setInterval(() => {
        if (session.isPaused) return;
        autoElapsed += TICK_MS;
        if (autoElapsed >= AUTO_NEXT_MS) next();
      }, TICK_MS);
    }
    function stopAuto() {
      clearInterval(autoTimer);
      autoTimer = null;
    }

    function next() {
      if (ended || phase !== 'reveal' || session.isPaused) return;
      stopAuto();
      if (index + 1 >= total) finish(false);
      else ask(index + 1);
    }

    /* ---------- keyboard */
    const onKey = (e) => {
      if (ended || session.isPaused || document.querySelector('.modal-backdrop')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target instanceof Element ? e.target : null;
      const onOtherButton = t && t.closest('button, a, select, [role="button"]') && !t.closest('.prompt-next');
      if (e.key === 'Enter') {
        if (onOtherButton) return;
        if (phase === 'reveal') {
          e.preventDefault();
          next();
        } else if (phase === 'ask' && mode === 'type') {
          e.preventDefault();
          submit();
        }
        return;
      }
      if (mode === 'choice') {
        if (phase === 'ask' && /^[1-4]$/.test(e.key) && !(t && t.matches('input, textarea'))) {
          e.preventDefault();
          choose(Number(e.key) - 1);
        }
        return;
      }
      if (e.key.length === 1) {
        if (onOtherButton && e.key === ' ') return;
        // Typing straight on after a correct answer moves on and lands the letter in the fresh box.
        if (phase === 'reveal' && lastOk) next();
        if (phase === 'ask' && document.activeElement !== input) input.focus();
      }
    };
    window.addEventListener('keydown', onKey);

    /* ---------- end */
    function finish(gaveUp) {
      if (ended) return;
      ended = true;
      phase = 'done';
      stopAuto();
      clearInterval(pulseTimer);
      clearTimeout(snapTimer);
      const missed = [];
      const details = [];
      const mapStates = variant === 'mapid' ? {} : null;
      questions.forEach((q, i) => {
        const r = results[i];
        const ok = !!(r && r.correct);
        if (!ok && !missed.includes(q.c.id)) missed.push(q.c.id);
        details.push({ id: q.c.id, correct: ok, given: r && !r.correct ? r.given : null, expected: answerLabel(q), prompt: KICKER[q.variant][1] });
        if (mapStates) mapStates[q.c.id] = ok ? 'correct' : 'missed';
      });
      session.finish({ score, total, gaveUp, missed, mapStates, details });
    }

    session.begin({ total, timeLimit: config.timeLimit, onTimeUp: () => finish(false) });
    session.onGiveUp = () => finish(true);
    ask(0);

    return {
      destroy() {
        ended = true;
        stopAuto();
        clearInterval(pulseTimer);
        clearTimeout(snapTimer);
        window.removeEventListener('keydown', onKey);
        miniMap && miniMap.destroy();
        miniMap = null;
        map && map.destroy();
        map = null;
      },
    };
  },
};

export default engine;
