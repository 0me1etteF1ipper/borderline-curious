/**
 * Engine: Neighbours (neighbors). "Name every country that borders X."
 *
 * Rounds: config.ids → one round per id (e.g. #/play/neighbors?ids=DEU), otherwise `config.count` countries of the
 * region with at least 2 land neighbours (regions without any fall back to 1, e.g. Oceania → Papua New Guinea),
 * in seeded order. Neighbours are global: Russia's round includes China and North Korea whatever the region.
 *
 * Each round highlights the target (state 'selected') and frames it with all its neighbours. A neighbour you name
 * turns 'correct' and fills a slot in the side panel (+5 XP). Naming a real country that is not a neighbour is a
 * friendly slip: it flashes on the map, we say what lies in between, and the combo breaks. A complete round
 * celebrates with a learning fact and moves on by itself; "Reveal" shows the missed neighbours and waits for Next.
 *
 * Typing goes through the shared answer box (js/quiz/answer-input.js): no-space names, abbreviations (UK, DRC,
 * S Korea), shared names (Congo), the "UK vs Ukraine" wait, absorbed name endings and typo acceptance on Enter.
 */
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo, REGIONS, countriesIn, flagUrl, mapOptionsForRegion, regionOf, countryDistance, bearing, compassLong, fmtKm } from '../core/data.js';
import { WorldMap } from '../map/worldmap.js';
import { attachAnswerInput, orList } from '../quiz/answer-input.js';
import { mulberry32, shuffle } from '../core/rng.js';
import { confetti } from '../core/fx.js';

const POINTS = 5;
const AUTO_NEXT_MS = 1400;
const AUTO_RESULTS_MS = 2600; // the last round lingers a little longer so the fact can be read
const COMBO_DECAY_MS = 12000;
const CONFETTI_MIN = 4; // flawless rounds with at least this many neighbours get confetti

const nameOf = (id) => geo.byId.get(id)?.name || id;
const andList = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] || '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
function ordinal(n) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
  return `${n}${s}`;
}

/** One or two short sentences to learn after a round. */
function neighbourFact(c) {
  const n = c.borders.length;
  const more = geo.countries.filter((x) => x.borders.length > n).length;
  const tied = geo.countries.filter((x) => x.id !== c.id && x.borders.length === n);
  const rank = more + 1;
  let first;
  if (rank === 1) {
    first = tied.length
      ? `${c.name} and ${andList(tied.map((x) => x.name))} have ${n} land neighbours each, the most in the world.`
      : `${c.name} has ${n} land neighbours, the most in the world.`;
  } else if (rank <= 25) {
    const with_ = tied.length && tied.length <= 3 ? ` (with ${andList(tied.map((x) => x.name))})` : '';
    first = `${plural(n, 'land neighbour')} puts ${c.name} ${tied.length ? 'joint ' : ''}${ordinal(rank)} in the world${with_}.`;
  } else {
    first = n === 1 ? `${c.name} has just one land neighbour.` : `${c.name} shares land borders with ${n} countries.`;
  }
  if (n === 1 && c.landlocked) return `${c.name} is an enclave: it is completely surrounded by ${c.neighbors[0].name}.`;
  let second;
  if (c.landlocked && c.neighbors.length && c.neighbors.every((x) => x.landlocked)) {
    second = `It is doubly landlocked: even its neighbours have no coast.`;
  } else if (c.landlocked) {
    second = `It is landlocked, so its trade reaches the sea through these neighbours.`;
  } else {
    const big = [...c.neighbors].sort((a, b) => (b.area || 0) - (a.area || 0))[0];
    second = big ? `Its largest neighbour is ${big.name}.` : '';
  }
  return [first, second].filter(Boolean).join(' ');
}

/** Regions that have at least one country with a land neighbour (for the empty screen). */
function playableRegions(exclude) {
  return REGIONS.filter((r) => r.key !== exclude && countriesIn(r.key).some((c) => c.borders.length));
}

export default {
  start(stage, { quiz, config, session }) {
    const rand = mulberry32(config.seed);

    /* ---------- rounds */
    let targets;
    if (config.ids) {
      targets = [...new Set(config.ids)].map((id) => geo.byId.get(id)).filter((c) => c && c.borders.length);
    } else {
      const base = countriesIn(config.region);
      let eligible = base.filter((c) => c.borders.length >= 2);
      if (!eligible.length) eligible = base.filter((c) => c.borders.length >= 1);
      const n = config.count === 'all' || !(Number(config.count) > 0) ? eligible.length : Math.min(Number(config.count), eligible.length);
      targets = shuffle(eligible, rand).slice(0, n);
    }

    if (!targets.length) {
      const islands = (config.ids || []).map(nameOf);
      const regionLabel = regionOf(config.region).label;
      stage.append(h('div.nb-empty',
        h('div.empty-state',
          h(`div.hud-icon.hue-${quiz.hue}`, icon(quiz.icon, { size: 22 })),
          h('h2', 'No land neighbours here'),
          h('p.muted', islands.length
            ? `${andList(islands)} ${islands.length === 1 ? 'has' : 'have'} no land borders, so there are no neighbours to name. Try a region instead:`
            : `No country in ${regionLabel} shares a land border. Try another region:`),
          h('div.nb-empty-regions', playableRegions(config.ids ? null : config.region).map((r) => h('a.btn.btn-secondary.btn-sm',
            { href: `#/play/neighbors?region=${r.key}` }, r.label))),
          h('a.btn.btn-ghost', { href: '#/' }, icon('home', { size: 16 }), 'Back home'))));
      return { destroy() {} };
    }

    const rounds = targets.map((c) => ({
      c,
      nbs: [...c.borders].sort((a, b) => nameOf(a).localeCompare(nameOf(b))),
      named: [],
      revealed: false,
      slips: 0,
    }));
    const total = rounds.reduce((n, r) => n + r.nbs.length, 0);
    const roundPool = new Set(); // neighbours of the current round (mutated in place: the answer box reads it live)
    const timers = new Set();
    let ri = -1;
    let phase = 'play'; // 'play' → 'done' (all named) | 'revealed' (gave up on the round)
    let score = 0;
    let lastCorrect = performance.now();
    let ended = false;

    /* ---------- layout */
    const input = h('input.answer-input', {
      type: 'text', placeholder: 'Name a neighbour…', autocomplete: 'off', autocorrect: 'off',
      autocapitalize: 'off', spellcheck: false, 'aria-label': 'Neighbouring country',
    });
    const feedback = h('div.answer-feedback', { 'aria-live': 'polite' },
      h('span.muted', 'Names count as soon as they are complete. UK, USA, DRC or "southafrica" work too.'));
    const actionBtn = h('button.btn.btn-ghost.btn-sm.nb-action', { type: 'button' });
    const promptFlag = h('img.nb-flag', { alt: '' });
    const promptKicker = h('div.nb-kicker');
    const promptText = h('h2.nb-question');
    const prompt = h('div.nb-prompt', promptFlag, h('div.nb-prompt-text', promptKicker, promptText));
    const mapBox = h('div.nb-map');
    const reveal = h('div.nb-reveal', { 'aria-live': 'polite', hidden: true });
    const mapWrap = h('div.nb-mapwrap', mapBox, reveal);

    const sideFlag = h('img.flag-sm', { alt: '' });
    const sideName = h('div.nb-side-name');
    const sideCount = h('div.nb-side-count');
    const sideBarFill = h('i');
    const sideBar = h('div.nb-bar', { role: 'progressbar', 'aria-label': 'Neighbours named this round', 'aria-valuemin': '0' }, sideBarFill);
    const slots = h('ul.nb-slots', { 'aria-label': 'Neighbours of this country' });
    const dots = h('div.nb-dots');
    const roundsCount = h('span.nb-title-extra');
    const totalEl = h('b');
    const side = h('aside.nb-side', { 'aria-label': 'Round progress' },
      h('section.nb-round',
        h('div.nb-round-head', sideFlag, h('div.nb-round-text', sideName, sideCount)),
        sideBar),
      h('section.nb-slots-wrap', h('div.nb-title', icon('users', { size: 15 }), 'Neighbours'), slots),
      rounds.length > 1
        ? h('section.nb-rounds',
          h('div.nb-title', icon('flag', { size: 15 }), 'Countries', roundsCount),
          dots,
          h('div.nb-total', 'Named so far: ', totalEl, ` / ${total}`))
        : null);

    stage.append(h('div.nb',
      h('div.nb-main',
        prompt,
        h('div.answer-bar', h('label.answer-field', icon('keyboard', { size: 18 }), input), actionBtn),
        feedback,
        mapWrap),
      side));

    /* ---------- map */
    const round = () => rounds[ri];
    const map = new WorldMap(mapBox, {
      ...mapOptionsForRegion(config.region),
      tooltip: (c) => {
        const r = round();
        if (!r) return null;
        if (c.id === r.c.id) return `${c.name} · name its neighbours`;
        if (r.named.includes(c.id)) return `${c.name} · neighbour`;
        if (phase !== 'play' && roundPool.has(c.id)) return `${c.name} · neighbour`;
        return null;
      },
      onClick: () => input.focus(),
      onBackgroundClick: () => input.focus(),
    });

    /* ---------- session */
    session.begin({ total, timeLimit: config.timeLimit, onTimeUp: () => end(false), scoreLabel: 'Neighbours named' });
    session.onGiveUp = () => end(true);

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
    const clearTimers = () => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
    };
    const say = (node, cls = '') => {
      feedback.className = 'answer-feedback ' + cls;
      feedback.replaceChildren(node);
    };
    const shake = () => {
      input.classList.remove('shake');
      void input.offsetWidth;
      input.classList.add('shake');
    };
    const isLast = () => ri === rounds.length - 1;

    function setAction(kind) {
      actionBtn.replaceChildren();
      if (kind === 'reveal') {
        actionBtn.className = 'btn btn-ghost btn-sm nb-action';
        actionBtn.title = 'Show the neighbours you have not named and move on';
        actionBtn.append(icon('eye', { size: 16 }), h('span', 'Reveal'));
      } else {
        actionBtn.className = 'btn btn-primary btn-sm nb-action';
        actionBtn.title = isLast() ? 'See your results (Enter)' : 'Next country (Enter)';
        actionBtn.append(h('span', isLast() ? 'Results' : 'Next'), icon('arrow-right', { size: 16 }));
      }
    }

    function renderSide() {
      const r = round();
      sideFlag.src = flagUrl(r.c);
      sideName.textContent = r.c.name;
      sideCount.textContent = `${r.named.length} / ${plural(r.nbs.length, 'neighbour')}`;
      sideBarFill.style.width = `${(r.named.length / r.nbs.length) * 100}%`;
      sideBar.setAttribute('aria-valuemax', String(r.nbs.length));
      sideBar.setAttribute('aria-valuenow', String(r.named.length));
      totalEl.textContent = String(score);
      roundsCount.textContent = `${ri + 1} / ${rounds.length}`;
      dots.replaceChildren(...rounds.map((x, i) => {
        let cls = '';
        let state = 'to come';
        if (i === ri) {
          cls = '.is-current';
          state = 'now';
        } else if (i < ri) {
          const all = x.named.length === x.nbs.length;
          cls = all ? '.is-perfect' : '.is-partial';
          state = `${x.named.length} / ${x.nbs.length}`;
        }
        return h(`span.nb-dot${cls}`, { title: i <= ri ? `${x.c.name} · ${state}` : `Country ${i + 1} · ${state}` });
      }));
    }

    function renderSlots() {
      const r = round();
      const rest = r.nbs.filter((id) => !r.named.includes(id));
      slots.replaceChildren(
        ...r.named.map((id) => h('li.nb-slot.is-named', h('img.flag-xs', { src: flagUrl(id), alt: '' }), h('span', nameOf(id)))),
        ...rest.map((id, i) => (r.revealed
          ? h('li.nb-slot.is-missed', h('img.flag-xs', { src: flagUrl(id), alt: '' }), h('span', nameOf(id)))
          : h('li.nb-slot.is-empty', { 'aria-label': 'Not named yet' }, h('span.nb-slot-q', '?'), h('span', `Neighbour ${r.named.length + i + 1}`)))));
    }

    /* ---------- rounds */
    function startRound(i) {
      clearTimers();
      ri = i;
      const r = round();
      phase = 'play';
      roundPool.clear();
      for (const id of r.nbs) roundPool.add(id);
      input.value = '';
      input.readOnly = false;
      input.placeholder = 'Name a neighbour…';
      reveal.hidden = true;
      reveal.replaceChildren();
      setAction('reveal');

      map.clearStates();
      map.clearOverlay();
      map.setState(r.c.id, 'selected');
      map.fitIds([r.c.id, ...r.nbs], { duration: i === 0 ? 0 : 900 });
      map.pulse(r.c.id);

      promptFlag.src = flagUrl(r.c);
      promptKicker.textContent = rounds.length > 1 ? `Country ${i + 1} of ${rounds.length}` : 'Neighbours';
      promptText.replaceChildren(
        r.nbs.length === 1 ? 'Name the country that borders ' : `Name the ${r.nbs.length} countries that border `,
        h('b', r.c.name));
      prompt.classList.remove('is-in', 'is-done');
      void prompt.offsetWidth;
      prompt.classList.add('is-in');
      if (i > 0) say(h('span.muted', `${r.c.name} has ${plural(r.nbs.length, 'land neighbour')}. Go!`));
      renderSide();
      renderSlots();
      if (document.activeElement !== input && !session.isPaused) input.focus();
    }

    function showReveal(kind) {
      const r = round();
      const good = kind === 'done';
      const head = good
        ? h('div.nb-reveal-head', icon('check', { size: 18 }), r.slips ? `All ${r.nbs.length} found!` : r.nbs.length === 1 ? 'Got it!' : `All ${r.nbs.length}, flawless!`)
        : h('div.nb-reveal-head', icon('eye', { size: 18 }), `You named ${r.named.length} of ${r.nbs.length}`);
      const missedIds = r.nbs.filter((id) => !r.named.includes(id));
      reveal.className = `nb-reveal reveal-card ${good ? 'is-good' : 'is-bad'}`;
      reveal.replaceChildren(
        h('img.flag-md', { src: flagUrl(r.c), alt: '' }),
        h('div.nb-reveal-body',
          head,
          !good && missedIds.length ? h('div.nb-reveal-missed', 'Missed: ', h('b', andList(missedIds.map(nameOf)))) : null,
          h('p.nb-reveal-fact', icon('lightbulb', { size: 14 }), h('span', neighbourFact(r.c))),
          h('div.nb-reveal-next', good
            ? h('span', isLast() ? 'Results in a moment, or press ' : 'Next country in a moment, or press ', h('kbd', 'Enter'))
            : h('span', 'Study the map, then press ', h('kbd', 'Enter'), isLast() ? ' for your results' : ' for the next country')),
          good ? h('i.nb-reveal-timer', { style: { animationDuration: `${isLast() ? AUTO_RESULTS_MS : AUTO_NEXT_MS}ms` } }) : null));
      reveal.hidden = false;
    }

    function completeRound() {
      const r = round();
      phase = 'done';
      input.readOnly = true;
      input.placeholder = isLast() ? 'Press Enter for your results' : 'Press Enter for the next country';
      setAction('next');
      map.setState(r.c.id, 'found');
      map.pulse(r.c.id, { cls: 'pulse-good' });
      prompt.classList.add('is-done');
      say(h('span', icon('check', { size: 16 }), ` ${r.c.name} is surrounded!`), 'is-good');
      showReveal('done');
      if (!r.slips && r.nbs.length >= CONFETTI_MIN) {
        const b = mapWrap.getBoundingClientRect();
        confetti({ count: 70, origin: [b.left + b.width / 2, b.top + b.height / 2] });
      }
      later(() => advance(), isLast() ? AUTO_RESULTS_MS : AUTO_NEXT_MS);
    }

    function revealRound() {
      if (ended || phase !== 'play' || session.isPaused) return;
      const r = round();
      phase = 'revealed';
      r.revealed = true;
      session.breakCombo();
      input.value = '';
      input.readOnly = true;
      input.placeholder = isLast() ? 'Press Enter for your results' : 'Press Enter for the next country';
      for (const id of r.nbs) {
        if (r.named.includes(id)) continue;
        map.setState(id, 'missed');
        map.addLabel(id, nameOf(id), { cls: 'nb-label-missed' });
      }
      say(h('span', icon('info', { size: 16 }), ` Here are ${r.c.name}'s other neighbours. They're in red.`), 'is-warn');
      setAction('next');
      renderSlots();
      showReveal('revealed');
      input.focus();
    }

    /** Next round or results. During a pause the move waits until the player is back. */
    function advance() {
      if (ended || phase === 'play') return;
      if (session.isPaused) {
        later(() => advance(), 300);
        return;
      }
      if (isLast()) end(false);
      else startRound(ri + 1);
    }

    /* ---------- answering */
    function accept(id, how) {
      const r = round();
      r.named.push(id);
      score++;
      lastCorrect = performance.now();
      map.setState(id, 'correct');
      map.pulse(id, { cls: 'pulse-good' });
      map.addLabel(id, nameOf(id), { cls: 'nb-label' });
      session.correct({ points: POINTS, anchor: input });
      session.setScore(score);
      renderSide();
      renderSlots();
      const left = r.nbs.length - r.named.length;
      if (!left) {
        completeRound();
        return;
      }
      say(h('span', icon('check', { size: 16 }), ` ${nameOf(id)}`,
        how === 'fuzzy' ? h('span', `. Close enough! It's spelled `, h('b', nameOf(id))) : null,
        h('span.muted', ` · ${left} to go`)), 'is-good');
    }

    /** A real country that is not one of this round's neighbours. */
    function notNeighbour(id) {
      const r = round();
      const c = geo.byId.get(id);
      if (id === r.c.id) {
        say(h('span', icon('info', { size: 16 }), ` That's ${c.name} itself! Name the countries around it.`), 'is-info');
        return;
      }
      r.slips++;
      session.breakCombo();
      map.flash(id, 'wrong', 1400);
      map.pulse(id, { cls: 'pulse-bad' });
      const between = r.nbs.filter((nb) => c.borders.includes(nb));
      let tail;
      if (between.length) {
        const names = between.map(nameOf);
        const shown = names.length > 3 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
        tail = between.length === 1 ? ` ${names[0]} is in between.` : ` ${andList(shown)} are in between.`;
      } else {
        const km = countryDistance(id, r.c.id);
        const dir = compassLong(bearing(r.c.center, c.center));
        tail = Number.isFinite(km) && km >= 1 ? ` It's ${fmtKm(km)} away, to the ${dir}.` : ` It lies to the ${dir}.`;
      }
      say(h('span', icon('x', { size: 16 }), ` ${c.name} doesn't border ${r.c.name}.${tail}`), 'is-bad');
      shake();
    }

    const answer = attachAnswerInput(input, {
      pool: roundPool,
      isOpen: (id) => phase === 'play' && !round().named.includes(id),
      isActive: () => !ended && phase === 'play' && !session.isPaused,
      onAccept: (id, { how }) => accept(id, how),
      onAlready: (id) => say(h('span', `${nameOf(id)} is already named. ${plural(round().nbs.length - round().named.length, 'neighbour')} to go.`), 'is-warn'),
      onOutside: (id) => notNeighbour(id),
      onShared: (ids, text) => say(h('span', `“${text.trim()}” could be ${orList(ids)}. Add a little more.`), 'is-info'),
      onNote: (msg) => say(h('span', icon('info', { size: 16 }), ' ', msg), 'is-warn'),
      onUnknown: (text, near) => {
        say(h('span', `“${text.trim()}” is not a country we know.`, near.length ? ` Did you mean ${orList(near)}?` : ' Check the spelling?'), 'is-bad');
        shake();
        session.breakCombo();
      },
    });

    actionBtn.addEventListener('click', () => {
      if (ended || session.isPaused) return;
      if (phase === 'play') revealRound();
      else {
        clearTimers();
        advance();
      }
      if (!ended) input.focus();
    });

    // Capture phase: runs before the answer box, so the Enter that names the last neighbour can't also skip the
    // celebration (the phase only changes after the answer box handled it).
    const onKeyCapture = (e) => {
      if (ended || session.isPaused || document.querySelector('.modal-backdrop')) return;
      if (e.key === 'Enter' && phase !== 'play' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        clearTimers();
        advance();
      }
    };
    // Typing anywhere focuses the answer box.
    const onKey = (e) => {
      if (ended || session.isPaused || document.querySelector('.modal-backdrop')) return;
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && document.activeElement !== input) input.focus();
    };
    window.addEventListener('keydown', onKeyCapture, true);
    window.addEventListener('keydown', onKey);

    startRound(0);
    later(() => input.focus(), 50);

    /* ---------- end */
    function end(gaveUp) {
      if (ended) return;
      ended = true;
      answer.destroy();
      clearInterval(decay);
      clearTimers();
      const missedBy = new Map(); // neighbour id → names of the countries it borders that you missed it for
      const mapStates = {};
      for (const r of rounds) {
        for (const id of r.named) if (!mapStates[id]) mapStates[id] = 'correct';
        for (const id of r.nbs) {
          if (r.named.includes(id)) continue;
          if (!missedBy.has(id)) missedBy.set(id, []);
          missedBy.get(id).push(r.c.name);
        }
      }
      for (const id of missedBy.keys()) mapStates[id] = 'missed';
      const missed = [...missedBy.keys()];
      session.finish({
        score,
        total,
        gaveUp,
        missed,
        mapStates,
        details: missed.map((id) => ({ id, correct: false, given: null, expected: `borders ${andList(missedBy.get(id))}` })),
      });
    }

    return {
      destroy() {
        ended = true;
        answer.destroy();
        clearInterval(decay);
        clearTimers();
        window.removeEventListener('keydown', onKeyCapture, true);
        window.removeEventListener('keydown', onKey);
        map.destroy();
      },
    };
  },
};
