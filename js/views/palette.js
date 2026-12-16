/**
 * Command palette (Ctrl+K / ⌘K, or the Search button in the top bar): one box to jump anywhere, the pattern loved
 * in Linear, GitHub, Vercel and Raycast. Before typing it lists the pages and the quiz modes; typing searches quiz
 * modes, countries (opens them in the Atlas), community lists, pages and themes, grouped by kind.
 * ↑/↓ move, Enter opens, Esc closes. Built with plain DOM (no requestAnimationFrame needed).
 *
 *   openPalette()   (js/views/shell.js wires the shortcut and the button)
 */
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo, flagUrl } from '../core/data.js';
import { norm } from '../core/match.js';
import { navigate } from '../core/router.js';
import * as store from '../core/store.js';
import { QUIZZES, isPlayable } from '../quiz/registry.js';
import { LISTS } from '../quiz/lists-catalog.js';
import { THEMES, applyTheme, openSettings } from './settings.js';

const PAGES = [
  { label: 'Home', sub: 'Quiz modes and community favourites', ic: 'compass', hash: '#/' },
  { label: 'Atlas', sub: 'Every country: flags, capitals, neighbours', ic: 'book-open', hash: '#/atlas' },
  { label: 'Community', sub: 'Lists and quizzes made by players', ic: 'users', hash: '#/community' },
  { label: 'Progress', sub: 'Achievements and personal bests', ic: 'bar-chart', hash: '#/progress' },
  { label: 'Make a quiz', sub: 'Pick countries, share a link', ic: 'plus', hash: '#/create' },
  { label: 'Your profile', sub: 'Name, avatar and account', ic: 'sparkles', hash: '#/account' },
  { label: 'Settings', sub: 'Theme, sound and more', ic: 'sliders', run: () => openSettings() },
];

let open = null; // the open palette's close(), so the shortcut toggles it

export function openPalette() {
  if (open) return open();
  const prevFocus = document.activeElement;
  let items = [];
  let active = 0;

  const input = h('input.pal-input', {
    type: 'text', placeholder: 'Search quizzes, countries, lists…', autocomplete: 'off', spellcheck: false,
    role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'pal-list', 'aria-autocomplete': 'list', 'aria-label': 'Search',
  });
  const list = h('ul.pal-list#pal-list', { role: 'listbox', 'aria-label': 'Results' });
  const card = h('div.pal', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Search' },
    h('label.pal-field', icon('search', { size: 18 }), input, h('kbd.pal-esc', 'Esc')),
    list,
    h('div.pal-foot', h('span', h('kbd', '↑'), h('kbd', '↓'), ' to move'), h('span', h('kbd', 'Enter'), ' to open'), h('span', h('kbd', 'Esc'), ' to close')));
  const backdrop = h('div.pal-backdrop', { onmousedown: (e) => e.target === backdrop && close() }, card);

  /* ---------- results */
  const quizItem = (q) => ({
    group: 'Quiz modes', label: q.title, sub: q.tagline,
    lead: h(`span.pal-tile.hue-${q.hue}`, icon(q.icon, { size: 16 })),
    run: () => navigate(`#/play/${q.id}?region=${store.setting('region') || 'world'}`),
  });
  const pageItem = (p) => ({
    group: 'Go to', label: p.label, sub: p.sub, lead: h('span.pal-tile.is-plain', icon(p.ic, { size: 16 })),
    run: p.run || (() => navigate(p.hash)),
  });
  const countryItem = (c) => ({
    group: 'Countries', label: c.name, sub: `${c.capital ? `Capital ${c.capital} · ` : ''}${c.subregion || c.continent}`,
    lead: h('img.flag-sm.pal-flag', { src: flagUrl(c), alt: '' }),
    run: () => navigate(`#/atlas/${c.id}`), hint: 'Atlas',
  });
  const listItem = (l) => ({
    group: 'Community lists', label: l.title, sub: l.blurb,
    lead: h(`span.pal-tile.hue-${l.hue}`, l.glyph ? h('span.pal-glyph', l.glyph) : icon(l.icon, { size: 16 })),
    run: () => navigate(`#/play/list?list=${l.key}`),
  });
  const themeItem = (t) => ({
    group: 'Themes', label: `${t.label} theme`, sub: store.setting('theme') === t.value ? 'In use' : 'Switch the look',
    lead: h('span.theme-swatch.pal-swatch', { style: `--sw-bg:${t.bg};--sw-ink:${t.ink}` }),
    run: () => {
      store.setSetting('theme', t.value);
      applyTheme(t.value);
    },
  });

  const quizzes = QUIZZES.filter((q) => isPlayable(q.id));
  const score = (text, q) => {
    const n = norm(text);
    if (!q) return 1;
    if (n.startsWith(q)) return 3;
    if (n.split(' ').some((w) => w.startsWith(q))) return 2;
    return n.includes(q) ? 1 : 0;
  };
  const best = (arr, key, q, limit) => arr.map((x) => [x, Math.max(...key(x).map((t) => score(t, q)))])
    .filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([x]) => x);

  function search() {
    const q = norm(input.value);
    if (!q) {
      items = [...PAGES.map(pageItem), ...quizzes.map(quizItem)];
    } else {
      items = [
        ...best(quizzes, (x) => [x.title, x.short, ...(x.tags || [])], q, 5).map(quizItem),
        ...best(geo.countries, (c) => [c.name, ...(c.aliases || []), c.capital || ''], q, 6).map(countryItem),
        ...best(LISTS, (l) => [l.title, l.blurb], q, 5).map(listItem),
        ...best(PAGES, (p) => [p.label, p.sub], q, 4).map(pageItem),
        ...best(THEMES, (t) => [t.label, `${t.label} theme`, 'theme'], q, 5).map(themeItem),
      ];
    }
    active = 0;
    paint();
  }

  function paint() {
    if (!items.length) {
      list.replaceChildren(h('li.pal-empty', { role: 'presentation' }, 'Nothing found. Try a country, a quiz or a list.'));
      input.removeAttribute('aria-activedescendant');
      return;
    }
    const out = [];
    let group = null;
    items.forEach((it, i) => {
      if (it.group !== group) {
        group = it.group;
        out.push(h('li.pal-group', { role: 'presentation' }, group));
      }
      out.push(h(`li.pal-item${i === active ? '.is-active' : ''}`, {
        id: `pal-opt-${i}`, role: 'option', 'aria-selected': String(i === active),
        onmousemove: () => i !== active && select(i, false),
        onclick: () => choose(i),
      }, it.lead, h('span.pal-text', h('b', it.label), it.sub ? h('span', it.sub) : null), it.hint ? h('span.pal-hint', it.hint) : null));
    });
    list.replaceChildren(...out);
    input.setAttribute('aria-activedescendant', `pal-opt-${active}`);
  }

  function select(i, scroll = true) {
    const prev = list.querySelector('.pal-item.is-active');
    if (prev) {
      prev.classList.remove('is-active');
      prev.setAttribute('aria-selected', 'false');
    }
    active = i;
    const el = list.querySelector(`#pal-opt-${i}`);
    if (el) {
      el.classList.add('is-active');
      el.setAttribute('aria-selected', 'true');
      if (scroll) el.scrollIntoView({ block: 'nearest' });
    }
    input.setAttribute('aria-activedescendant', `pal-opt-${i}`);
  }

  function choose(i) {
    const it = items[i];
    if (!it) return;
    close(false);
    it.run();
  }

  /* ---------- keys + lifecycle */
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (items.length) select((active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      choose(active);
    } else if (e.key === 'Tab') {
      e.preventDefault(); // focus stays in the box
    }
  };

  function close(restoreFocus = true) {
    if (!open) return;
    open = null;
    document.removeEventListener('keydown', onKey, true);
    backdrop.remove();
    if (restoreFocus && prevFocus && prevFocus.focus) prevFocus.focus();
  }

  input.addEventListener('input', search);
  document.addEventListener('keydown', onKey, true);
  (document.getElementById('modal-root') || document.body).append(backdrop);
  open = close;
  search();
  input.focus();
  return close;
}
