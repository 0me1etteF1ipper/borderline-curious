/**
 * View: community — browse page for the community-style list quizzes (catalogue: js/quiz/lists-catalog.js)
 * plus single-country border challenges (Neighbours mode).
 * Export shape: mount(root, params, query) → { destroy() }
 */
import { h, fmtTime } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo, flagUrl } from '../core/data.js';
import * as store from '../core/store.js';
import { norm } from '../core/match.js';
import { LISTS, CATEGORIES, defaultTimeLimit, landBorders } from '../quiz/lists-catalog.js';

/** Single-country border challenges: Neighbours mode, one country at a time. */
const BORDER_CHALLENGES = ['RUS', 'CHN', 'DEU', 'FRA', 'BRA', 'COD', 'TUR'];
const BORDERS_KEY = 'border-challenges';

export function mount(root) {
  const counts = new Map(LISTS.map((l) => [l.key, l.ids().length]));
  const names = new Map(LISTS.map((l) => [l.key, null])); // country names per list, built on first search
  const state = { cat: 'all', q: '' };

  /* ---------- controls */
  const search = h('input.community-search-input', {
    type: 'search', placeholder: 'Search lists or a country…', autocomplete: 'off', spellcheck: false,
    'aria-label': 'Search quiz lists',
    oninput: () => {
      state.q = search.value;
      render();
    },
  });
  const chips = h('div.community-chips', { role: 'group', 'aria-label': 'Category' });
  const featured = h('section.community-section.community-featured', { 'aria-labelledby': 'community-featured-h' });
  const sections = h('div.community-sections');
  const status = h('div.sr-only', { 'aria-live': 'polite' });

  const catList = [
    { key: 'all', label: 'All', icon: 'globe', n: LISTS.length + BORDER_CHALLENGES.length },
    ...CATEGORIES.map((c) => ({ ...c, n: LISTS.filter((l) => l.category === c.key).length })),
    { key: BORDERS_KEY, label: 'Border challenges', icon: 'crosshair', n: BORDER_CHALLENGES.length },
  ];

  function renderChips() {
    chips.replaceChildren(...catList.map((c) => h(`button.chip.community-chip${state.cat === c.key ? '.active' : ''}`, {
      type: 'button', 'aria-pressed': String(state.cat === c.key),
      onclick: () => {
        state.cat = c.key;
        renderChips();
        render();
      },
    }, icon(c.icon, { size: 14 }), c.label, h('span.chip-count', String(c.n)))));
  }

  const matches = (l, q) => {
    if (!q) return true;
    const cat = CATEGORIES.find((c) => c.key === l.category);
    if (norm(`${l.title} ${l.blurb} ${cat ? cat.label : ''}`).includes(q)) return true;
    if (q.length < 3) return false;
    if (!names.get(l.key)) names.set(l.key, l.ids().map((id) => norm(geo.byId.get(id).name)));
    return names.get(l.key).some((n) => n.startsWith(q));
  };

  function section(id, title, sub, nodes, cls = '') {
    return h(`section.community-section${cls}`, { 'aria-labelledby': id },
      h('div.community-section-head', h('h2', { id }, title), sub ? h('span.muted.small', sub) : null),
      h('div.community-grid', nodes));
  }

  function render() {
    const q = norm(state.q);
    const searching = !!q;
    const showFeatured = state.cat === 'all' && !searching;
    const blocks = [];

    for (const cat of CATEGORIES) {
      if (state.cat !== 'all' && state.cat !== cat.key) continue;
      const items = LISTS.filter((l) => l.category === cat.key && matches(l, q));
      if (!items.length) continue;
      blocks.push(section(`community-h-${cat.key}`, cat.label, `${items.length} ${items.length === 1 ? 'quiz' : 'quizzes'}`, items.map((l, i) => listCard(l, counts.get(l.key), i))));
    }
    if (state.cat === 'all' || state.cat === BORDERS_KEY) {
      const items = BORDER_CHALLENGES.filter((id) => geo.byId.has(id)).filter((id) => !q || norm(geo.byId.get(id).name).includes(q) || 'border challenge neighbours'.includes(q));
      if (items.length) {
        blocks.push(section('community-h-borders', 'Border challenges', 'Name every neighbour of one country',
          items.map((id, i) => borderCard(geo.byId.get(id), i)), '.community-borders'));
      }
    }
    sections.replaceChildren(...(blocks.length ? blocks : [h('div.empty-state',
      icon('search', { size: 34 }),
      h('h3', 'No quizzes match that'),
      h('p.muted', 'Try a country, a letter or a topic like “islands”.'),
      h('button.btn.btn-secondary', { type: 'button', onclick: () => { search.value = ''; state.q = ''; state.cat = 'all'; renderChips(); render(); } }, 'Clear search'))]));

    featured.hidden = !showFeatured;
    if (showFeatured) {
      featured.replaceChildren(
        h('div.community-section-head', h('h2', { id: 'community-featured-h' }, icon('sparkles', { size: 18 }), 'Featured'), h('span.muted.small', 'Great places to start')),
        h('div.community-featured-row', LISTS.filter((l) => l.featured).map((l, i) => listCard(l, counts.get(l.key), i, true))));
    }
    const shown = sections.querySelectorAll('.community-card').length;
    status.textContent = `${shown} ${shown === 1 ? 'quiz' : 'quizzes'} shown`;
  }

  const total = LISTS.length + BORDER_CHALLENGES.length;
  root.replaceChildren(h('div.page.community',
    h('header.community-head',
      h('div.community-head-text',
        h('div.card-kicker', icon('users', { size: 14 }), 'Community quizzes'),
        h('h1', 'Community favourites'),
        h('p.muted', 'Inspired by the most-played user-made quizzes on JetPunk. Name them all before the clock runs out, in any order.')),
      h('div.community-head-meta',
        h('span.chip', icon('book-open', { size: 14 }), `${total} quizzes`),
        h('span.chip', icon('keyboard', { size: 14 }), 'Type your answers'),
        h('div.community-actions',
          h('a.btn.btn-primary.btn-sm', { href: '#/create' }, icon('plus', { size: 15 }), 'Make a quiz'),
          h('a.btn.btn-secondary.btn-sm', { href: '#/social' }, icon('users', { size: 15 }), 'Groups & messages')))),
    h('div.community-controls',
      h('label.community-search', icon('search', { size: 18 }), search),
      chips),
    status,
    featured,
    sections));
  renderChips();
  render();

  return { destroy() {} };
}

/* ------------------------------------------------------------------ cards */

/** How many community quizzes the browse page has (lists + border challenges). */
export const communityCount = () => LISTS.length + BORDER_CHALLENGES.length;

/** A few favourite lists as cards, for the Community preview on the home page (at most 4: the user's choice). */
const HOME_PICKS = ['landlocked', 'islands', 'eu', 'two-letters'];
export function featuredCards() {
  return HOME_PICKS.map((key) => LISTS.find((l) => l.key === key)).filter(Boolean).slice(0, 4)
    .map((l, i) => listCard(l, l.ids().length, i));
}

function bestLine(key) {
  const best = store.bestFor('list', `list:${key}`);
  if (!best) return null;
  return `Best ${best.score}/${best.total}${best.timeMs ? ' · ' + fmtTime(best.timeMs) : ''}`;
}

function listCard(l, n, i, big = false) {
  const best = bestLine(l.key);
  const secs = l.timeLimit || defaultTimeLimit(n);
  return h(`a.community-card.hue-${l.hue}${big ? '.is-big' : ''}${l.glyph ? '.is-compact' : ''}`, {
    href: `#/play/list?list=${l.key}`, style: { animationDelay: `${Math.min(i, 12) * 30}ms` },
    'aria-label': `${l.title}: ${n} countries${best ? '. ' + best : ''}`,
  },
    h('div.community-card-top',
      h('div.community-tile', l.glyph ? h('span.community-glyph', l.glyph) : icon(l.icon, { size: 22 })),
      h('div.community-card-title', h('h3', l.title), h('p', l.blurb))),
    h('div.community-card-meta',
      h('span.community-meta', icon('globe', { size: 13 }), `${n} ${n === 1 ? 'country' : 'countries'}`),
      h('span.community-meta', icon('clock', { size: 13 }), fmtTime(secs * 1000)),
      l.ordered ? h('span.community-meta', icon('bar-chart', { size: 13 }), 'Ranked') : null),
    h('div.community-card-foot',
      h(`span.community-best${best ? '.has-best' : ''}`, best ? [icon('trophy', { size: 14 }), best] : 'Not played yet'),
      h('span.community-play', icon('play', { size: 14 }), 'Play')));
}

function borderCard(c, i) {
  const n = landBorders(c).length;
  return h('a.community-card.community-border.hue-orange', {
    href: `#/play/neighbors?ids=${c.id}`, style: { animationDelay: `${i * 30}ms` },
    'aria-label': `Name the neighbours of ${c.name}: ${n} countries`,
  },
    h('div.community-card-top',
      h('img.flag-md', { src: flagUrl(c), alt: '' }),
      h('div.community-card-title', h('h3', c.name), h('p', `Name its ${n} neighbours.`))),
    h('div.community-card-foot',
      h('span.community-meta', icon('link', { size: 13 }), `${n} neighbours`),
      h('span.community-play', icon('play', { size: 14 }), 'Play')));
}
