/**
 * Engine: "Name the Countries" (typeall) — REFERENCE IMPLEMENTATION for quiz engines.
 *
 * Contract every engine follows (see CLAUDE.md → "Quiz engine contract"):
 *   export default { start(stage, { quiz, config, session }) → { destroy() } }
 *   - render into `stage` only; never touch the HUD (the session owns it)
 *   - call session.begin({...}) once, then session.correct()/wrong()/setScore(), then session.finish({...})
 *   - set session.onGiveUp to finish with gaveUp: true and the right missed/mapStates
 *   - destroy() must clear every timer/listener and destroy any WorldMap
 *
 * Mechanics: type any country in the region. The shared answer box (js/quiz/answer-input.js) handles the typing
 * rules: forgiving names and abbreviations, waiting on "UK" (could be Ukraine) until Enter/space/a pause,
 * absorbing the rest of long names ("Czech" → "…Republic"), "which Congo?", and Enter on near-miss spellings.
 * Combo decays if you go 10 s without a new country. Hints reveal a remaining country's location + first letter.
 */
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo, countriesIn, flagUrl, mapOptionsForRegion, regionOf } from '../core/data.js';
import { WorldMap } from '../map/worldmap.js';
import { attachAnswerInput, orList } from '../quiz/answer-input.js';
import { shuffle } from '../core/rng.js';

const COMBO_DECAY_MS = 10000;
const POINTS = 4;

export default {
  start(stage, { config, session }) {
    const pool = countriesIn(config.region);
    const poolIds = new Set(pool.map((c) => c.id));
    const remaining = new Set(poolIds);
    const hinted = new Set();
    const found = [];
    let lastCorrect = performance.now();
    let ended = false;

    /* ---------- layout */
    const input = h('input.answer-input', {
      type: 'text', placeholder: 'Type a country…', autocomplete: 'off', autocorrect: 'off',
      autocapitalize: 'off', spellcheck: false, 'aria-label': 'Country name',
    });
    const feedback = h('div.answer-feedback', { 'aria-live': 'polite' }, h('span.muted', 'Names count as soon as they are complete. Abbreviations like UK, USA or DRC work too.'));
    const hintBtn = h('button.btn.btn-ghost.btn-sm', { type: 'button', title: 'Reveal a country (breaks your combo)' }, icon('lightbulb', { size: 16 }), 'Hint');
    const mapBox = h('div.typeall-map');
    const side = h('aside.typeall-side', { 'aria-label': 'Progress by group' });
    stage.append(h('div.typeall',
      h('div.typeall-main',
        h('div.answer-bar', h('label.answer-field', icon('keyboard', { size: 18 }), input), hintBtn),
        feedback,
        mapBox),
      side));

    /* ---------- map */
    const map = new WorldMap(mapBox, {
      ...mapOptionsForRegion(config.region),
      tooltip: (c) => (remaining.has(c.id) ? null : c.name),
      onClick: () => input.focus(),
      onBackgroundClick: () => input.focus(),
    });
    if (config.region !== 'world') map.setInPlay([...poolIds]);
    map.focusRegion(config.region, { duration: 0 });

    /* ---------- side panel: groups (continents for World, subregions otherwise) */
    const groupOf = (c) => (config.region === 'world' ? c.continent : c.subregion);
    const groups = new Map();
    for (const c of pool) {
      const k = groupOf(c);
      if (!groups.has(k)) groups.set(k, { name: k, total: 0, found: 0 });
      groups.get(k).total++;
    }
    for (const g of groups.values()) {
      g.count = h('span.group-count', `0 / ${g.total}`);
      g.bar = h('i');
      g.list = h('div.group-list');
      g.el = h('section.group', h('div.group-head', h('span.group-name', g.name), g.count), h('div.group-bar', g.bar), g.list);
    }
    side.append(h('div.side-title', icon('layers', { size: 16 }), config.region === 'world' ? 'By continent' : 'By subregion'),
      ...[...groups.values()].sort((a, b) => b.total - a.total).map((g) => g.el));

    /* ---------- session */
    session.begin({ total: pool.length, timeLimit: config.timeLimit, onTimeUp: () => end(false) });
    session.onGiveUp = () => end(true);
    setTimeout(() => input.focus(), 50);

    const decay = setInterval(() => {
      if (!session.isPaused && session.combo > 0 && performance.now() - lastCorrect > COMBO_DECAY_MS) session.breakCombo();
    }, 500);

    /* ---------- answering */
    const say = (node, cls = '') => {
      feedback.className = 'answer-feedback ' + cls;
      feedback.replaceChildren(node);
    };

    function accept(id, how = 'exact') {
      remaining.delete(id);
      found.push(id);
      const c = geo.byId.get(id);
      map.setState(id, 'correct');
      map.pulse(id, { cls: 'pulse-good' });
      lastCorrect = performance.now();
      session.correct({ points: hinted.has(id) ? 1 : POINTS, anchor: input });
      session.setScore(found.length);
      const g = groups.get(groupOf(c));
      g.found++;
      g.count.textContent = `${g.found} / ${g.total}`;
      g.bar.style.width = `${(g.found / g.total) * 100}%`;
      g.el.classList.toggle('is-complete', g.found === g.total);
      g.list.prepend(h('span.found-chip', h('img.flag-xs', { src: flagUrl(c), alt: '' }), c.name));
      say(how === 'fuzzy'
        ? h('span', icon('check', { size: 16 }), ` ${c.name}. Close enough! It's spelled `, h('b', c.name), '.')
        : h('span', icon('check', { size: 16 }), ` ${c.name}`), 'is-good');
      if (!remaining.size) end(false);
    }

    const regionLabel = regionOf(config.region).label;
    const answer = attachAnswerInput(input, {
      pool: poolIds,
      isOpen: (id) => remaining.has(id),
      isActive: () => !ended && !session.isPaused,
      onAccept: (id, { how }) => accept(id, how),
      onAlready: (id) => say(h('span', `${geo.byId.get(id).name} is already on the map.`), 'is-warn'),
      onOutside: (id) => {
        const c = geo.byId.get(id);
        say(h('span', icon('info', { size: 16 }), ` ${c.name} is in ${c.continent}, not ${regionLabel}.`), 'is-warn');
      },
      onShared: (ids, text) => say(h('span', `“${text.trim()}” could be ${orList(ids)}. Add a little more.`), 'is-info'),
      onNote: (msg) => say(h('span', icon('info', { size: 16 }), ' ', msg), 'is-warn'),
      onUnknown: (text, near) => {
        say(h('span', `“${text.trim()}” is not a country we know.`, near.length ? ` Did you mean ${orList(near)}?` : ' Check the spelling?'), 'is-bad');
        input.classList.remove('shake');
        void input.offsetWidth;
        input.classList.add('shake');
        session.breakCombo();
      },
    });

    function hint() {
      if (ended || session.isPaused || !remaining.size) return;
      const options = shuffle([...remaining].filter((id) => !hinted.has(id)));
      const id = options[0] || [...remaining][0];
      const c = geo.byId.get(id);
      hinted.add(id);
      session.breakCombo();
      map.setState(id, 'hint');
      map.pulse(id);
      const letters = c.name.replace(/[^A-Za-z]/g, '').length;
      say(h('span', icon('lightbulb', { size: 16 }), ` This one starts with “${c.name[0]}” (${letters} letters).`), 'is-info');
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
      clearInterval(decay);
      const missed = pool.filter((c) => remaining.has(c.id)).map((c) => c.id);
      const mapStates = {};
      for (const id of found) mapStates[id] = 'correct';
      for (const id of missed) mapStates[id] = 'missed';
      session.finish({ score: found.length, total: pool.length, gaveUp, missed, mapStates });
    }

    return {
      destroy() {
        ended = true;
        answer.destroy();
        clearInterval(decay);
        window.removeEventListener('keydown', onKey);
        map.destroy();
      },
    };
  },
};
