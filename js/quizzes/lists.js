/**
 * Engine: lists — community "name them all" quizzes (catalogue: js/quiz/lists-catalog.js, browse page #/community).
 *
 * Two flavours share this module:
 *   - name-all (default): type every country on the list, in any order. Typing rules come from the shared answer box
 *     (js/quiz/answer-input.js). A real country that is NOT on the list gets a reason when one can be computed.
 *     Ranked lists show rank slots with the stat ("#1 ____ 1.46 billion") that fill in as you name them.
 *   - 'twoletters': type exactly two letters; every country whose name starts with them appears at once.
 *
 * Contract: start(stage, { quiz, config, session }) → { destroy() } — clears every timer/listener and the WorldMap.
 */
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo, flagUrl, mapOptionsForRegion, regionKeyOf } from '../core/data.js';
import { WorldMap } from '../map/worldmap.js';
import { attachAnswerInput, orList } from '../quiz/answer-input.js';
import { getList, defaultTimeLimit, ranksOf, strip } from '../quiz/lists-catalog.js';
import { shuffle } from '../core/rng.js';

export default {
  start(stage, ctx) {
    const list = ctx.config.list ? getList(ctx.config.list) : null;
    if (!list) return startUnknown(stage, ctx);
    ctx.session.setTitle(list.title, subtitle(list));
    return list.variant === 'twoletters' ? startTwoLetters(stage, ctx, list) : startNameAll(stage, ctx, list);
  },
};

const subtitle = (list) => `${list.ids().length} countries${list.ordered ? ' · ranked' : ''}`;

/** Re-run a CSS animation class (shake, pop). */
function replay(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

/** Frame the list on the map: the whole world when it's spread out, otherwise zoom in on it. */
function frame(map, ids) {
  const continents = new Set(ids.map((id) => geo.byId.get(id).continent));
  if (continents.size >= 3 || ids.length > 60) map.focusRegion('world', { duration: 0 });
  else if (continents.size === 1 && ids.length >= 8) map.focusRegion(regionKeyOf([...continents][0]), { duration: 0 });
  else map.fitIds(ids, { duration: 0 });
}

/**
 * Lists only cover some countries, but after "uk" is accepted on the NATO list, typing on to "Ukraine" must still
 * be read as Ukraine (and told it isn't on the list), and a lone "niger" that isn't on a list must wait in case it
 * becomes "Nigeria". So longer names and ambiguity are judged against every country.
 */
function allCountriesMatcher() {
  const m = geo.countryMatcher;
  return new Proxy(m, {
    get(target, key) {
      if (key === 'isAmbiguous') return (text, id) => target.isAmbiguous(text, id, null);
      if (key === 'extensions') return (text, _pool, exclude) => target.extensions(text, null, exclude);
      const v = target[key];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

function makeFeedback(feedback) {
  return (node, cls = '') => {
    feedback.className = 'answer-feedback ' + cls;
    feedback.replaceChildren(node);
  };
}

/* ------------------------------------------------------------------ unknown list */

function startUnknown(stage, { session }) {
  session.setTitle('List not found');
  session.begin({ total: 0, showCombo: false, showScore: false });
  session.onGiveUp = () => { window.location.hash = '#/community'; };
  stage.append(h('div.empty-state.lists-empty',
    icon('search', { size: 36 }),
    h('h2', 'We couldn’t find that list'),
    h('p.muted', 'It may have been renamed. Browse the community favourites to pick another one.'),
    h('div.lists-empty-actions',
      h('a.btn.btn-primary', { href: '#/community' }, icon('book-open', { size: 16 }), 'Browse lists'),
      h('a.btn.btn-ghost', { href: '#/' }, icon('home', { size: 16 }), 'Back home'))));
  return { destroy() {} };
}

/* ------------------------------------------------------------------ name-all */

function startNameAll(stage, { config, session }, list) {
  const ids = list.ids();
  const pool = new Set(ids);
  const remaining = new Set(ids);
  const found = [];
  const hinted = new Set();
  const ranks = list.ordered ? ranksOf(list) : null;
  let ended = false;

  /* ---------- layout */
  const input = h('input.answer-input', {
    type: 'text', placeholder: 'Type a country…', autocomplete: 'off', autocorrect: 'off',
    autocapitalize: 'off', spellcheck: false, 'aria-label': 'Country name',
  });
  const intro = list.ordered
    ? 'Name them in any order. Each one fills its place in the ranking.'
    : 'Names count as soon as they are complete. Abbreviations like UK, USA or DRC work too.';
  const feedback = h('div.answer-feedback', { 'aria-live': 'polite' }, h('span.muted', intro));
  const say = makeFeedback(feedback);
  const hintBtn = h('button.btn.btn-ghost.btn-sm', { type: 'button', title: 'Point to one you are missing' }, icon('lightbulb', { size: 16 }), 'Hint');
  const mapBox = h('div.lists-map');
  const count = h('span.lists-count', `0 / ${ids.length}`);
  const bar = h('i');
  const body = list.ordered ? h('ol.lists-slots') : h('div.lists-chips');
  const side = h('aside.lists-side', { 'aria-label': 'Your answers' },
    h('div.lists-side-head', h('div.side-title', icon(list.ordered ? 'bar-chart' : 'check', { size: 16 }), list.ordered ? 'The ranking' : 'Found'), count),
    h('div.lists-bar', bar),
    body);
  stage.append(h('div.lists',
    h('div.lists-main',
      h('div.answer-bar', h('label.answer-field', icon('keyboard', { size: 18 }), input), hintBtn),
      feedback,
      mapBox),
    side));

  /* ---------- side panel content */
  const slotEls = new Map();
  if (list.ordered) {
    for (const id of ids) {
      const c = geo.byId.get(id);
      const name = h('span.lists-slot-name', h('i.lists-slot-blank'));
      const el = h('li.lists-slot', { dataset: { id } },
        h('span.lists-slot-rank', { title: 'Rank' }, `#${ranks[id]}`),
        name,
        h('span.lists-slot-stat', list.stat(c)));
      slotEls.set(id, { el, name });
      body.append(el);
    }
  }

  /* ---------- map */
  const map = new WorldMap(mapBox, {
    ...mapOptionsForRegion('world'),
    tooltip: (c) => (remaining.has(c.id) ? null : c.name),
    onClick: () => input.focus(),
    onBackgroundClick: () => input.focus(),
  });
  map.setInPlay(ids);
  frame(map, ids);

  /* ---------- session */
  const timeLimit = list.timeLimit || defaultTimeLimit(ids.length);
  session.begin({ total: ids.length, timeLimit, onTimeUp: () => end(false), showCombo: false });
  session.onGiveUp = () => end(true);
  setTimeout(() => input.focus(), 50);

  /* ---------- answering */
  function accept(id, how) {
    remaining.delete(id);
    found.push(id);
    const c = geo.byId.get(id);
    map.setState(id, 'correct');
    map.pulse(id, { cls: 'pulse-good' });
    session.correct({ anchor: input });
    session.setScore(found.length);
    count.textContent = `${found.length} / ${ids.length}`;
    bar.style.width = `${(found.length / ids.length) * 100}%`;
    side.classList.toggle('is-complete', !remaining.size);
    const fill = [h('img.flag-xs', { src: flagUrl(c), alt: '' }), c.name];
    if (list.ordered) {
      const slot = slotEls.get(id);
      slot.el.classList.add('is-filled');
      slot.name.replaceChildren(...fill);
      slot.el.scrollIntoView?.({ block: 'nearest' });
    } else {
      body.prepend(h('span.found-chip', ...fill));
    }
    const extra = list.ordered ? ` · ${list.stat(c)}` : '';
    say(how === 'fuzzy'
      ? h('span', icon('check', { size: 16 }), ` ${c.name}. Close enough! It's spelled `, h('b', c.name), '.')
      : h('span', icon('check', { size: 16 }), ` ${c.name}${extra}`), 'is-good');
    if (!remaining.size) end(false);
  }

  const answer = attachAnswerInput(input, {
    pool,
    matcher: allCountriesMatcher(),
    isOpen: (id) => remaining.has(id),
    isActive: () => !ended && !session.isPaused,
    onAccept: (id, { how }) => accept(id, how),
    onAlready: (id) => say(h('span', `${geo.byId.get(id).name} is already ${list.ordered ? 'in the ranking' : 'on your list'}.`), 'is-warn'),
    onOutside: (id) => {
      const c = geo.byId.get(id);
      const why = (list.why && list.why(c)) || `${c.name} isn't on this list.`;
      say(h('span', icon('info', { size: 16 }), ` ${why}`), 'is-warn');
      replay(input, 'shake');
    },
    onShared: (sharedIds, text) => say(h('span', `“${text.trim()}” could be ${orList(sharedIds)}. Add a little more.`), 'is-info'),
    onNote: (msg) => say(h('span', icon('info', { size: 16 }), ' ', msg), 'is-warn'),
    onUnknown: (text, near) => {
      say(h('span', `“${text.trim()}” is not a country we know.`, near.length ? ` Did you mean ${orList(near)}?` : ' Check the spelling?'), 'is-bad');
      replay(input, 'shake');
    },
  });

  function hint() {
    if (ended || session.isPaused || !remaining.size) return;
    const options = shuffle([...remaining].filter((id) => !hinted.has(id)));
    const id = options[0] || [...remaining][0];
    const c = geo.byId.get(id);
    hinted.add(id);
    map.setState(id, 'hint');
    map.pulse(id);
    const letters = strip(c.name).replace(/[^A-Za-z]/g, '').length;
    say(h('span', icon('lightbulb', { size: 16 }), ` One is highlighted on the map. It starts with “${strip(c.name)[0]}” (${letters} letters).`), 'is-info');
    input.focus();
  }
  hintBtn.addEventListener('click', hint);

  // Typing anywhere focuses the answer box.
  const onKey = (e) => {
    if (ended || session.isPaused || document.querySelector('.modal-backdrop')) return;
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && document.activeElement !== input) input.focus();
  };
  window.addEventListener('keydown', onKey);

  /* ---------- end */
  function end(gaveUp) {
    if (ended) return;
    ended = true;
    answer.destroy();
    const missed = ids.filter((id) => remaining.has(id));
    const mapStates = {};
    for (const id of found) mapStates[id] = 'correct';
    for (const id of missed) mapStates[id] = 'missed';
    const details = ids.map((id) => {
      const c = geo.byId.get(id);
      return {
        id, correct: !remaining.has(id), given: null,
        expected: list.ordered ? `#${ranks[id]} · ${list.stat(c)}` : c.name,
      };
    });
    session.finish({ score: found.length, total: ids.length, gaveUp, missed, mapStates, details });
  }

  return {
    destroy() {
      ended = true;
      answer.destroy();
      window.removeEventListener('keydown', onKey);
      map.destroy();
    },
  };
}

/* ------------------------------------------------------------------ first two letters */

const lettersKey = (c) => strip(c.name).toLowerCase().replace(/[^a-z]/g, '');

function startTwoLetters(stage, { session }, list) {
  const all = geo.countries.map((c) => ({ c, key: lettersKey(c) }));
  const ids = all.map((x) => x.c.id);
  const shown = new Set();
  const tried = new Map(); // pair → ids revealed (empty array when nothing matched)
  const timers = new Set();
  let ended = false;

  /* ---------- layout */
  const input = h('input.answer-input.lists-pair-input', {
    type: 'text', placeholder: 'Two letters…', autocomplete: 'off', autocorrect: 'off',
    autocapitalize: 'off', spellcheck: false, inputMode: 'text', 'aria-label': 'First two letters of a country',
  });
  const feedback = h('div.answer-feedback', { 'aria-live': 'polite' },
    h('span.muted', 'Type two letters, like “ma”. No Enter needed: every country starting with them appears.'));
  const say = makeFeedback(feedback);
  const mapBox = h('div.lists-map');
  const count = h('span.lists-count', `0 / ${ids.length}`);
  const bar = h('i');
  const triedCount = h('span.lists-tried', '0 pairs');
  const body = h('div.lists-pairs');
  const side = h('aside.lists-side', { 'aria-label': 'Pairs you have tried' },
    h('div.lists-side-head', h('div.side-title', icon('zap', { size: 16 }), 'Revealed'), count),
    h('div.lists-bar', bar),
    h('div.lists-pairs-meta', triedCount, h('span.muted.small', 'Newest first')),
    body);
  stage.append(h('div.lists',
    h('div.lists-main',
      h('div.answer-bar', h('label.answer-field', icon('keyboard', { size: 18 }), input)),
      feedback,
      mapBox),
    side));

  const map = new WorldMap(mapBox, {
    ...mapOptionsForRegion('world'),
    tooltip: (c) => (shown.has(c.id) ? c.name : null),
    onClick: () => input.focus(),
    onBackgroundClick: () => input.focus(),
  });
  map.focusRegion('world', { duration: 0 });

  session.begin({ total: ids.length, timeLimit: list.timeLimit || 90, onTimeUp: () => end(false), showCombo: false });
  session.onGiveUp = () => end(true);
  setTimeout(() => input.focus(), 50);

  /* ---------- guessing */
  const later = (fn, ms) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
  };

  function addPair(pair, matches) {
    const chips = matches.map(({ c }) => h('span.found-chip', h('img.flag-xs', { src: flagUrl(c), alt: '' }), c.name));
    body.prepend(h(`div.lists-pair${matches.length ? '' : '.is-empty'}`,
      h('span.lists-pair-key', pair.toUpperCase()),
      matches.length ? h('div.lists-pair-chips', chips) : h('span.muted.small', 'nothing starts with these')));
    triedCount.textContent = `${tried.size} ${tried.size === 1 ? 'pair' : 'pairs'}`;
  }

  function submit(pair) {
    if (ended || session.isPaused) return;
    const upper = pair.toUpperCase();
    if (tried.has(pair)) {
      say(h('span', icon('info', { size: 16 }), ` You already tried “${upper}”.`), 'is-warn');
      replay(input, 'shake');
      return;
    }
    const matches = all.filter((x) => x.key.startsWith(pair));
    tried.set(pair, matches.map((x) => x.c.id));
    addPair(pair, matches);
    if (!matches.length) {
      say(h('span', icon('x', { size: 16 }), ` No country starts with “${upper}”.`), 'is-bad');
      replay(input, 'shake');
      return;
    }
    matches.forEach(({ c }, i) => {
      shown.add(c.id);
      // Stagger the reveal on the map only; the score and states are already in place.
      later(() => {
        if (ended) return;
        map.setState(c.id, 'correct');
        map.pulse(c.id, { cls: 'pulse-good' });
      }, i * 70);
    });
    session.correct({ anchor: input });
    session.setScore(shown.size);
    count.textContent = `${shown.size} / ${ids.length}`;
    bar.style.width = `${(shown.size / ids.length) * 100}%`;
    const names = matches.map((x) => x.c.name);
    say(h('span', icon('check', { size: 16 }),
      ` “${upper}” reveals ${names.length === 1 ? names[0] : `${names.length} countries: ${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}`}`), 'is-good');
    if (shown.size === ids.length) end(false);
  }

  const onInput = () => {
    if (ended || session.isPaused) return;
    const letters = strip(input.value).toLowerCase().replace(/[^a-z]/g, '');
    if (letters.length < 2) {
      // Keep a single typed letter in the box; drop stray spaces or symbols.
      if (input.value && !letters) input.value = '';
      return;
    }
    input.value = '';
    submit(letters.slice(0, 2));
  };
  const onKeydown = (e) => {
    if (e.key === 'Enter') e.preventDefault();
  };
  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onKeydown);

  const onKey = (e) => {
    if (ended || session.isPaused || document.querySelector('.modal-backdrop')) return;
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && document.activeElement !== input) input.focus();
  };
  window.addEventListener('keydown', onKey);

  /* ---------- end */
  function end(gaveUp) {
    if (ended) return;
    ended = true;
    timers.forEach(clearTimeout);
    timers.clear();
    const missed = ids.filter((id) => !shown.has(id));
    const mapStates = {};
    for (const id of ids) mapStates[id] = shown.has(id) ? 'correct' : 'missed';
    const details = missed.map((id) => ({ id, correct: false, given: null, expected: geo.byId.get(id).name }));
    const n = shown.size;
    session.finish({
      score: n, total: ids.length, gaveUp, missed, mapStates, details,
      metric: { label: 'Countries', value: n, lowerIsBetter: false },
    });
  }

  return {
    destroy() {
      ended = true;
      timers.forEach(clearTimeout);
      timers.clear();
      input.removeEventListener('input', onInput);
      input.removeEventListener('keydown', onKeydown);
      window.removeEventListener('keydown', onKey);
      map.destroy();
    },
  };
}
