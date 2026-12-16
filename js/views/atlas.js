/* global d3 */
/**
 * View: atlas, the study map. Full-height WorldMap + search toolbar + right-hand info panel.
 * Export shape: mount(root, params, query) → { destroy() }
 *
 * Panel modes: 'intro' (nothing selected), 'country', 'territory'. Selecting a country highlights it and its
 * neighbours, zooms in, drops a capital marker, marks it as seen and updates the URL without re-mounting.
 *
 * The country panel also shows the Atlas reading from data/atlas.json (loadAtlas(), fetched when the Atlas opens):
 * an About summary, the capital's own summary and facts, "Did you know?" fun facts, every language (official and
 * also spoken), quick facts (calling code, web domain, driving side, highest point, anthem) and
 * links to Wikipedia, Wikivoyage and OpenStreetMap. Until (or unless) it loads, the panel shows the basics.
 */
import { h, prefersReducedMotion } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo, REGIONS, regionOf, countriesIn, flagUrl, fmtArea, fmtPopulation, mapOptionsForRegion, loadAtlas } from '../core/data.js';
import { norm } from '../core/match.js';
import { WorldMap } from '../map/worldmap.js';
import * as store from '../core/store.js';
import { dailyRng, pick } from '../core/rng.js';

const OBSERVERS = new Set(['VAT', 'PSE']);
const TIPS = [
  ['search', 'Press ', '/', ' to search. Try "UK" or "S Korea".'],
  ['link', 'Tap a neighbour chip to hop across a border.'],
  ['eye', 'Press ', 'Esc', ' to clear and see the whole world again.'],
  ['info', 'Darker patches such as Greenland are territories, not countries. Click one to see who they belong to.'],
];

/* ------------------------------------------------------------------ small helpers */

const fmtDensity = (d) => `${d >= 100 ? Math.round(d).toLocaleString('en-US') : d >= 10 ? d.toFixed(1) : d.toFixed(2)} people / km²`;
const rotateFor = (regionKey) => mapOptionsForRegion(regionKey).rotate;
const isTyping = (t) => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);

const wikiUrl = (title, site = 'wikipedia') => `https://en.${site}.org/wiki/${encodeURIComponent(String(title).replace(/ /g, '_'))}`;
const fmtYear = (y) => (y < 0 ? `${-y} BC` : String(y));
const fmtMetres = (m) => `${Math.round(m).toLocaleString('en-US')} m`;
const LANGS_SHOWN = 10; // "also spoken" languages before "Show all"

/** An external link (opens in a new tab). */
const extLink = (href, ...children) => h('a.atlas-ext', { href, target: '_blank', rel: 'noopener noreferrer' }, ...children);

let densityRanks = null;
function densityOf(c) {
  return c.area > 0 && c.population != null ? c.population / c.area : null;
}
function densityRank(c) {
  if (!densityRanks) {
    densityRanks = new Map();
    geo.countries.filter((x) => densityOf(x) != null).sort((a, b) => densityOf(b) - densityOf(a)).forEach((x, i) => densityRanks.set(x.id, i + 1));
  }
  return densityRanks.get(c.id) || null;
}

/** Who a territory belongs to, as { sovereign: [countries], line, note }. */
function territoryInfo(f) {
  const raw = String(f.properties.of || '');
  const disputed = /^Disputed\s*\((.+)\)/i.exec(raw);
  const resolve = (name) => geo.byId.get(geo.countryMatcher.match(name.trim()));
  if (disputed) {
    const names = disputed[1].split('/').map((s) => s.trim());
    return {
      sovereign: names.map(resolve).filter(Boolean),
      relation: 'Claimed by',
      badge: 'Disputed territory',
      line: `Claimed by ${names.join(' and ')}`,
      note: 'The status of this area is contested, so it is not counted as part of any country here.',
    };
  }
  const m = /^(.+?)\s*\((.+)\)\s*$/.exec(raw);
  const base = (m ? m[1] : raw).trim();
  const sov = resolve(base);
  let note = 'Territories are shown on the map for context. They are not among the 197 countries you practise.';
  if (m && /free association/i.test(m[2])) note = `It governs itself in free association with ${base}. It is not counted as a country here.`;
  else if (m && /claimed by/i.test(m[2])) note = `${m[2].replace(/^claimed/i, 'Claimed')}. It is not counted as a country here.`;
  return { sovereign: sov ? [sov] : [], relation: 'Belongs to', badge: `Territory of ${base}`, line: 'Not counted as a country', note };
}

/** Rank meter row used for population, area and density. */
function statRow(ic, label, value, rank, total, sub) {
  const pct = rank && total > 1 ? Math.round((1 - (rank - 1) / (total - 1)) * 100) : 0;
  return h('div.atlas-stat',
    h('div.atlas-stat-ic', icon(ic, { size: 16 })),
    h('div.atlas-stat-body',
      h('div.atlas-stat-top',
        h('span.atlas-label', label),
        rank ? h('span.atlas-rank', `#${rank} of ${total}`) : null),
      h('div.atlas-value', value),
      sub ? h('div.atlas-sub', sub) : null,
      rank ? h('div.atlas-meter', { role: 'img', 'aria-label': `Ranked ${rank} of ${total} for ${label.toLowerCase()}` }, h('i', { style: { width: `${Math.max(3, pct)}%` } })) : null));
}

function factRow(ic, label, ...content) {
  return h('div.atlas-fact',
    h('div.atlas-stat-ic', icon(ic, { size: 16 })),
    h('div.atlas-fact-body', h('span.atlas-label', label), h('div.atlas-value', content)));
}

/** One group of divisions as a small line: "28 states: Andhra Pradesh, …" (long ones fold after 20 names). */
function divisionLine(g) {
  const n = g.names.length;
  const label = h('b', `${n} ${(n === 1 ? g.type : g.plural).toLowerCase()}: `);
  if (n <= 30) return h('p.atlas-divs-line', label, g.names.join(', '));
  return h('details.atlas-divs-line',
    h('summary', label, `${g.names.slice(0, 20).join(', ')} `, h('span.atlas-divs-more', `and ${n - 20} more`)),
    h('span', g.names.slice(20).join(', ')));
}

/** Quick facts from Wikidata as rows for "Good to know". */
function quickRows(q) {
  if (!q) return [];
  const rows = [];
  if (q.calling) rows.push(factRow('info', 'Calling code', q.calling));
  if (q.tld) rows.push(factRow('globe', 'Web domain', q.tld));
  if (q.drives) rows.push(factRow('arrow-right', 'Drives on the', q.drives === 'left' ? 'Left' : 'Right'));
  if (q.highest?.name) rows.push(factRow('mountain', 'Highest point', q.highest.name, q.highest.m ? h('div.atlas-sub', fmtMetres(q.highest.m)) : null));
  if (q.anthem) rows.push(factRow('volume', 'National anthem', q.anthem));
  return rows;
}

/* ------------------------------------------------------------------ mount */

export function mount(root, params = {}, query = {}) {
  const timers = new Set();
  const later = (fn, ms) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
    return t;
  };

  let map = null;
  let mapRotate = 0;
  let selectedId = null;
  let selectedTerr = null; // territory feature
  let terrNode = null;
  let activeRegion = 'world';
  let items = []; // current suggestion items
  let activeIdx = -1;
  let destroyed = false;
  let reading = null; // data/atlas.json once loaded

  // The Atlas reading arrives a moment after the map: redraw the panel when it does.
  loadAtlas().then((d) => {
    reading = d;
    if (!destroyed && selectedId) renderPanel();
  }, (e) => console.warn('[atlas] extra reading unavailable', e));

  /* ------------------------------------------------------------ layout */

  const input = h('input.atlas-input', {
    type: 'text',
    id: 'atlas-search',
    placeholder: 'Search a country or territory',
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: false,
    role: 'combobox',
    'aria-label': 'Search the atlas',
    'aria-autocomplete': 'list',
    'aria-expanded': 'false',
    'aria-controls': 'atlas-suggest',
    enterkeyhint: 'go',
  });
  const suggest = h('ul.atlas-suggest#atlas-suggest', { role: 'listbox', 'aria-label': 'Matches', hidden: true });
  const search = h('div.atlas-search',
    icon('search', { size: 17, cls: 'atlas-search-ic' }),
    input,
    h('kbd.atlas-slash', { 'aria-hidden': 'true' }, '/'),
    suggest);

  const regionBtns = new Map();
  const regionBar = h('div.segmented.atlas-regions', { role: 'group', 'aria-label': 'Jump to a region' },
    REGIONS.map((r) => {
      const b = h('button.seg', { type: 'button', 'aria-pressed': 'false', onclick: () => focusRegion(r.key) }, r.short);
      regionBtns.set(r.key, b);
      return b;
    }));
  const randomBtn = h('button.btn.btn-secondary.atlas-random', { type: 'button', title: 'Open a random country, favouring ones you have not visited', onclick: randomCountry },
    icon('dice', { size: 17 }), h('span', 'Random'));

  const toolbar = h('div.atlas-toolbar', search, regionBar, randomBtn);
  const legend = h('div.atlas-legend', { hidden: true, 'aria-hidden': 'true' },
    h('span.atlas-legend-item', h('i.atlas-sw.is-selected'), 'Selected'),
    h('span.atlas-legend-item', h('i.atlas-sw.is-neighbor'), 'Neighbours'),
    h('span.atlas-legend-item', h('i.atlas-sw.is-capital'), 'Capital'));
  const mapBox = h('div.atlas-mapbox', legend);
  const panelBody = h('div.atlas-panel-body');
  const live = h('div.sr-only', { role: 'status', 'aria-live': 'polite' });
  const panel = h('aside.atlas-panel', { 'aria-label': 'Country details' }, panelBody);
  const view = h('div.atlas', h('div.atlas-main', toolbar, mapBox), panel, live);
  root.append(view);

  /* ------------------------------------------------------------ map */

  function buildMap(rotate) {
    if (map) map.destroy();
    mapRotate = rotate;
    map = new WorldMap(mapBox, {
      rotate,
      interactive: true,
      zoomable: true,
      controls: true,
      className: 'atlas-map',
      tooltip: (c) => c.name,
      territoryTooltip: (f) => (f ? `${f.properties.name} · ${territoryInfo(f).badge.replace(/^Territory of /, '')}` : null),
      onClick: (c) => select(c.id, { user: true }),
      onTerritoryClick: (f) => f && selectTerritory(f, { user: true }),
    });
    terrNode = null;
    legend.hidden = !selectedId;
    if (selectedId) paintSelection(geo.byId.get(selectedId), 0);
    else if (selectedTerr) paintTerritory(selectedTerr, 0);
  }

  function paintSelection(c, duration, zoom = true) {
    map.clearStates();
    map.clearOverlay();
    unpaintTerritory();
    map.setState(c.id, 'selected');
    for (const nid of c.borders || []) if (geo.byId.has(nid)) map.setState(nid, 'neighbor');
    map.paths.get(c.id)?.parentNode.appendChild(map.paths.get(c.id)); // paint the outline on top of neighbours
    if (c.capitalPos) map.addMarker(c.capitalPos, { cls: map.dots.has(c.id) ? 'capital is-micro' : 'capital', r: map.dots.has(c.id) ? 2.4 : 4.5, label: c.capital });
    if (map.dots.has(c.id)) map.pulse(c.id, { cls: 'pulse-good' });
    if (zoom && wideCountry(c)) {
      zoomWide(c, duration);
    } else if (zoom) {
      const a = map.base.byId.get(c.id)?.area || 0;
      const context = a > 4000 ? 1.35 : a > 800 ? 1.8 : a > 100 ? 2.6 : a > 10 ? 4 : 7;
      const narrow = mapBox.clientWidth > 0 && mapBox.clientWidth < 600;
      map.zoomToCountry(c.id, { context: narrow ? context * 0.72 : context, maxScale: 18, duration });
    }
  }

  /** Countries that wrap the map edge (Russia, Fiji) have absurd bounds; frame them from their border samples instead. */
  function wideCountry(c) {
    const b = map.base.byId.get(c.id)?.mainBounds;
    return !!b && b[1][0] - b[0][0] > map.W * 0.45;
  }

  function zoomWide(c, duration) {
    const all = c.samples.map((p) => map.project(p)).filter(Boolean);
    const xs = all.map((p) => p[0]).sort((a, b) => a - b);
    const mx = xs[Math.floor(xs.length / 2)];
    const pts = all.filter((p) => Math.abs(p[0] - mx) < map.W * 0.3); // drop the piece wrapped onto the far edge
    const ex = (i) => pts.map((p) => p[i]);
    map.zoomToRect([[Math.min(...ex(0)), Math.min(...ex(1))], [Math.max(...ex(0)), Math.max(...ex(1))]], { maxScale: 8, pad: 0.85, duration });
  }

  function unpaintTerritory() {
    if (terrNode) terrNode.classList.remove('atlas-terr-sel');
    terrNode = null;
  }

  function paintTerritory(f, duration) {
    map.clearStates();
    map.clearOverlay();
    unpaintTerritory();
    terrNode = map.root.querySelector(`[data-tid="${CSS.escape(f.id)}"]`);
    if (terrNode) {
      terrNode.classList.add('atlas-terr-sel');
      terrNode.parentNode.appendChild(terrNode);
    }
    const b = map.path.bounds(f);
    if (Number.isFinite(b[0][0])) {
      const small = Math.max(b[1][0] - b[0][0], b[1][1] - b[0][1]) < 12;
      map.zoomToRect(b, { maxScale: small ? 18 : 7, pad: small ? 0.2 : 0.45, duration });
      if (small) {
        const at = d3.geoCentroid(f);
        map.addMarker(at, { cls: 'terr', r: 7 });
        map.pulse(at, { cls: 'pulse-good' });
      }
    }
  }

  /* ------------------------------------------------------------ selection */

  function setActiveRegion(key) {
    activeRegion = key;
    for (const [k, b] of regionBtns) {
      b.classList.toggle('active', k === key);
      b.setAttribute('aria-pressed', String(k === key));
    }
  }

  function scrollToPanel(user) {
    if (!user || !window.matchMedia('(max-width: 900px)').matches) return;
    later(() => panel.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' }), 60);
  }

  function select(id, { user = false, initial = false } = {}) {
    const c = geo.byId.get(id);
    if (!c) return false;
    const rot = rotateFor(c.region);
    selectedId = id;
    selectedTerr = null;
    setActiveRegion(null);
    legend.hidden = false;
    const rebuilt = rot !== mapRotate;
    if (rebuilt) buildMap(rot);
    else paintSelection(c, initial ? 0 : 750);
    renderPanel();
    live.textContent = `${c.name} selected. Capital ${c.capital || 'none'}.`;
    store.markAtlasSeen(id);
    history.replaceState(null, '', `#/atlas/${id}`);
    scrollToPanel(user);
    return true;
  }

  function selectTerritory(f, { user = false } = {}) {
    selectedId = null;
    selectedTerr = f;
    setActiveRegion(null);
    legend.hidden = true;
    paintTerritory(f, 750);
    renderPanel();
    live.textContent = `${f.properties.name} selected. ${territoryInfo(f).badge}.`;
    history.replaceState(null, '', '#/atlas');
    scrollToPanel(user);
  }

  function clearSelection({ resetView = true } = {}) {
    if (!selectedId && !selectedTerr) return false;
    selectedId = null;
    selectedTerr = null;
    map.clearStates();
    map.clearOverlay();
    unpaintTerritory();
    legend.hidden = true;
    if (resetView) {
      if (mapRotate !== 0) buildMap(0);
      map.resetZoom();
      setActiveRegion('world');
    }
    renderPanel();
    live.textContent = 'Selection cleared.';
    history.replaceState(null, '', '#/atlas');
    return true;
  }

  function focusRegion(key) {
    const hadSelection = !!(selectedId || selectedTerr);
    selectedId = null;
    selectedTerr = null;
    legend.hidden = true;
    const rot = rotateFor(key);
    if (rot !== mapRotate) buildMap(rot);
    map.clearStates();
    map.clearOverlay();
    unpaintTerritory();
    if (key === 'world') map.resetZoom();
    else map.focusRegion(key);
    setActiveRegion(key);
    if (hadSelection) history.replaceState(null, '', '#/atlas');
    renderPanel();
  }

  function randomCountry() {
    const seen = store.getState().atlasSeen || {};
    const fresh = geo.countries.filter((c) => !seen[c.id] && c.id !== selectedId);
    const pool = fresh.length ? fresh : geo.countries.filter((c) => c.id !== selectedId);
    select(pick(pool).id, { user: true });
    input.blur();
  }

  /* ------------------------------------------------------------ search */

  function findItems(text) {
    const q = text.trim();
    if (!q) return [];
    const m = geo.countryMatcher;
    const ids = [];
    const add = (id) => id && !ids.includes(id) && ids.push(id);
    m.matchAll(q).forEach(add);
    m.suggest(q, null, 8).forEach(add);
    const nq = norm(q);
    const sq = nq.replace(/\s+/g, '');
    const startsWord = (t, k) => t.startsWith(k) || (' ' + t).includes(' ' + k);
    const strongCountry = (id) => (m.aliasesById.get(id) || []).some((a) => startsWord(a, nq));
    const terrStrong = [];
    const terrSquash = [];
    if (nq.length >= 2) {
      for (const f of geo.territories) {
        const tn = norm(f.properties.name);
        if (startsWord(tn, nq)) terrStrong.push(f);
        else if (sq.length >= 3 && tn.replace(/\s+/g, '').startsWith(sq)) terrSquash.push(f);
      }
    }
    const terr = [...terrStrong, ...terrSquash];
    if (!ids.length && !terr.length && q.length >= 4) {
      const f = m.fuzzy(q);
      if (f) add(f.id);
      m.near(q, null, 3).forEach(add);
    }
    const asC = (id) => ({ kind: 'country', id });
    const asT = (f) => ({ kind: 'territory', f });
    const exact = new Set(m.matchAll(q));
    const strong = ids.filter((id) => exact.has(id) || strongCountry(id));
    const lead = strong.filter((id) => exact.has(id));
    const out = [
      ...lead.map(asC),
      ...strong.filter((id) => !exact.has(id)).map(asC),
      ...terrStrong.map(asT),
      ...ids.filter((id) => !strong.includes(id) && !exact.has(id)).map(asC),
      ...terrSquash.map(asT),
    ];
    return out.slice(0, 9);
  }

  function renderSuggest() {
    const text = input.value;
    items = findItems(text);
    if (activeIdx >= items.length) activeIdx = items.length - 1;
    if (items.length && activeIdx < 0) activeIdx = 0;
    suggest.replaceChildren();
    if (!text.trim()) return closeSuggest();
    if (!items.length) {
      suggest.append(h('li.atlas-suggest-empty', { role: 'presentation' }, `No match for "${text.trim()}". Check the spelling or try another name.`));
    }
    items.forEach((it, i) => {
      const id = `atlas-opt-${i}`;
      let lead;
      let name;
      let sub;
      if (it.kind === 'country') {
        const c = geo.byId.get(it.id);
        lead = h('img.flag-xs', { src: flagUrl(c), alt: '', loading: 'lazy' });
        name = c.name;
        sub = `${c.capital || ''}${c.capital ? ' · ' : ''}${regionOf(c.region).short}`;
      } else {
        lead = h('span.atlas-suggest-terr', icon('map-pin', { size: 12 }));
        name = it.f.properties.name;
        sub = territoryInfo(it.f).badge;
      }
      suggest.append(h('li.atlas-opt', {
        id,
        role: 'option',
        'aria-selected': String(i === activeIdx),
        class: i === activeIdx ? 'is-active' : '',
        onmousedown: (e) => e.preventDefault(),
        onclick: () => choose(it),
        onmousemove: () => setActive(i),
      }, lead, h('span.atlas-opt-name', name), h('span.atlas-opt-sub', sub)));
    });
    suggest.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (activeIdx >= 0) input.setAttribute('aria-activedescendant', `atlas-opt-${activeIdx}`);
    else input.removeAttribute('aria-activedescendant');
  }

  function setActive(i) {
    if (i === activeIdx) return;
    activeIdx = i;
    [...suggest.querySelectorAll('.atlas-opt')].forEach((li, k) => {
      li.classList.toggle('is-active', k === i);
      li.setAttribute('aria-selected', String(k === i));
      if (k === i) li.scrollIntoView({ block: 'nearest' });
    });
    if (i >= 0) input.setAttribute('aria-activedescendant', `atlas-opt-${i}`);
  }

  function closeSuggest() {
    suggest.hidden = true;
    suggest.replaceChildren();
    items = [];
    activeIdx = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function choose(it) {
    input.value = '';
    closeSuggest();
    input.blur();
    if (it.kind === 'country') select(it.id, { user: true });
    else selectTerritory(it.f, { user: true });
  }

  const onInput = () => {
    activeIdx = -1;
    renderSuggest();
  };
  const onInputKey = (e) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter') && suggest.hidden && input.value.trim()) renderSuggest();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!items.length) return;
      e.preventDefault();
      const n = items.length;
      setActive(e.key === 'ArrowDown' ? (activeIdx + 1) % n : (activeIdx - 1 + n) % n);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const it = items[activeIdx] || items[0];
      if (it) choose(it);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!suggest.hidden) closeSuggest();
      else if (input.value) input.value = '';
      else input.blur();
    }
  };
  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onInputKey);
  input.addEventListener('focus', () => input.value && renderSuggest());
  const onBlur = () => later(closeSuggest, 120);
  input.addEventListener('blur', onBlur);

  const onWindowKey = (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector('.modal-backdrop')) return;
    if (e.key === '/' && !isTyping(e.target)) {
      e.preventDefault();
      input.focus();
      input.select();
    } else if (e.key === 'Escape' && !isTyping(e.target)) {
      clearSelection();
    }
  };
  window.addEventListener('keydown', onWindowKey);

  /* ------------------------------------------------------------ panel */

  function renderPanel() {
    let pane;
    if (selectedId) pane = countryPane(geo.byId.get(selectedId));
    else if (selectedTerr) pane = territoryPane(selectedTerr);
    else pane = introPane();
    const hadFocus = panel.contains(document.activeElement);
    panelBody.replaceChildren(pane);
    panelBody.scrollTop = 0;
    if (hadFocus) pane.querySelector('.atlas-title')?.focus({ preventScroll: true });
    panel.classList.toggle('has-selection', !!selectedId);
  }

  function introPane() {
    const seen = Object.keys(store.getState().atlasSeen || {}).length;
    const total = geo.countries.length;
    const rng = dailyRng('atlas-spotlight');
    const spot = pick(geo.countries, rng);

    const continents = REGIONS.filter((r) => r.key !== 'world').map((r) => {
      const list = countriesIn(r.key);
      const done = list.filter((c) => store.getState().atlasSeen?.[c.id]).length;
      return h('button.atlas-continent', { type: 'button', onclick: () => focusRegion(r.key) },
        h('i.atlas-dot', { style: { background: r.color } }),
        h('span.atlas-continent-name', r.label),
        h('span.atlas-continent-count', h('b', String(done)), ` / ${list.length} visited`),
        icon('chevron-right', { size: 16, cls: 'atlas-chev' }));
    });

    return h('div.atlas-pane.atlas-intro',
      h('div.atlas-intro-head',
        h('div.hud-icon.hue-blue', icon('compass', { size: 22 })),
        h('div',
          h('div.eyebrow', 'The Atlas'),
          h('h2.atlas-title', { tabindex: -1 }, 'Explore the world'))),
      h('p.atlas-lead', 'Pick any country on the map to see its flag, capital, neighbours and how well you know it. Every visit builds your atlas.'),
      h('div.atlas-seen',
        h('div.atlas-seen-top', h('span', h('b', String(seen)), ` of ${total} countries visited`), h('span.muted', `${Math.round((seen / total) * 100)}%`)),
        h('div.progress', { role: 'img', 'aria-label': `${seen} of ${total} countries visited` }, h('i', { style: { width: `${Math.max(seen ? 2 : 0, (seen / total) * 100)}%` } }))),
      h('section.atlas-section',
        h('h3.card-kicker', icon('globe', { size: 14 }), 'Continents'),
        h('div.atlas-continents', continents)),
      h('section.atlas-section',
        h('h3.card-kicker', icon('sparkles', { size: 14 }), 'Today’s spotlight'),
        h('button.atlas-spot', { type: 'button', onclick: () => select(spot.id, { user: true }) },
          h('img.flag-md', { src: flagUrl(spot), alt: '' }),
          h('span.atlas-spot-body',
            h('b.atlas-spot-name', spot.name),
            h('span.atlas-sub', `${spot.capital} · ${regionOf(spot.region).label}`),
            h('span.atlas-sub', `${fmtPopulation(spot.population)} people`)),
          icon('arrow-right', { size: 18, cls: 'atlas-chev' }))),
      h('section.atlas-section',
        h('h3.card-kicker', icon('lightbulb', { size: 14 }), 'Tips'),
        h('ul.atlas-tips', TIPS.map(([ic, a, k, b]) => h('li', icon(ic, { size: 15 }), h('span', a, k ? h('kbd', k) : null, b))))));
  }

  function countryPane(c) {
    const total = geo.countries.length;
    const dens = densityOf(c);
    const reg = regionOf(c.region);
    const un = c.un ? 'UN member' : OBSERVERS.has(c.id) ? 'UN observer state' : 'Not a UN member';
    const disputed = c.id === 'UNK' || c.id === 'TWN';

    const head = h('header.atlas-head',
      h('div.atlas-head-bg', { style: { backgroundImage: `url("${flagUrl(c)}")` }, 'aria-hidden': 'true' }),
      h('div.atlas-head-row',
        h('img.flag-lg.atlas-flag', { src: flagUrl(c), alt: `Flag of ${c.name}` }),
        h('div.atlas-names',
          h('h2.atlas-title', { tabindex: -1 }, c.name),
          c.official && c.official !== c.name ? h('div.atlas-official', c.official) : null)),
      h('div.atlas-chips',
        h('span.chip.chip-strong', icon('globe', { size: 14 }), c.continent),
        c.subregion && c.subregion !== c.continent ? h('span.chip', c.subregion) : null,
        h(`span.badge${c.un ? '.badge-good' : ''}`, c.un ? icon('check', { size: 12 }) : icon('info', { size: 12 }), un)),
      h('button.btn.btn-ghost.btn-icon.btn-sm.atlas-close', { type: 'button', title: 'Clear selection (Esc)', 'aria-label': 'Clear selection', onclick: () => clearSelection() }, icon('x', { size: 16 })));

    const more = reading?.countries?.[c.id] || null;
    const cap = more?.capital || null;
    const capMeta = cap ? [
      cap.population ? h('span.atlas-tag', icon('users', { size: 13 }), `${fmtPopulation(cap.population)} people${cap.popYear ? ` (${cap.popYear})` : ''}`) : null,
      cap.elevation != null && Math.abs(cap.elevation) >= 1 ? h('span.atlas-tag', icon('mountain', { size: 13 }), cap.elevation < 0 ? `${fmtMetres(-cap.elevation)} below sea level` : `${fmtMetres(cap.elevation)} above sea level`) : null,
      cap.founded ? h('span.atlas-tag', icon('calendar', { size: 13 }), `Founded ${fmtYear(cap.founded)}`) : null,
    ].filter(Boolean) : [];
    const capital = h('section.atlas-capital',
      h('div.atlas-stat-ic.is-capital', icon('map-pin', { size: 17 })),
      h('div.atlas-capital-body',
        h('span.atlas-label', /\bcapitals\b|\b(?:two|three) capital/i.test(c.capitalNote || '') ? 'Capitals' : 'Capital'),
        h('div.atlas-capital-name', c.capital || 'None'),
        c.capitalNote ? h('p.atlas-note', c.capitalNote) : null,
        capMeta.length ? h('div.atlas-tags.atlas-cap-meta', capMeta) : null,
        cap?.about ? h('p.atlas-cap-about', cap.about) : null,
        cap?.facts?.length ? h('ul.atlas-dyk.is-capital', cap.facts.map((f) => h('li', f))) : null,
        cap?.wikipedia ? extLink(wikiUrl(cap.wikipedia), `More about ${c.capital}`, icon('arrow-right', { size: 14 })) : null));

    // States, provinces, regions…: a small list under the overview ("28 states: …").
    const dv = more?.divisions;
    const divisions = dv?.groups?.length ? h('div.atlas-divs', { 'aria-label': 'Administrative divisions' },
      dv.groups.map(divisionLine), dv.note ? h('p.atlas-divs-note', dv.note) : null) : null;
    const about = more?.about || divisions ? h('section.atlas-section.atlas-about',
      more?.about ? h('p.atlas-about-text', more.about) : null,
      divisions,
      more?.links?.wikipedia ? extLink(wikiUrl(more.links.wikipedia), 'Read more on Wikipedia', icon('arrow-right', { size: 14 })) : null) : null;

    const dyk = more?.facts?.length ? h('section.atlas-section',
      h('h3.card-kicker', icon('lightbulb', { size: 14 }), 'Did you know?'),
      h('ul.atlas-dyk', more.facts.map((f) => h('li', f)))) : null;

    // Languages: every official one, then the others spoken there (most speakers first where known).
    const official = more?.languages?.official?.length ? more.languages.official : c.languages || [];
    const others = more?.languages?.other || [];
    const restTotal = more?.languages?.otherTotal || others.length;
    const langTags = (list) => h('div.atlas-tags', list.map((l) => h('span.atlas-tag', l)));
    const languages = h('section.atlas-section',
      h('h3.card-kicker', icon('languages', { size: 14 }), 'Languages'),
      h('div.atlas-lang-group', h('span.atlas-label', official.length > 1 ? 'Official languages' : 'Official language'), official.length ? langTags(official) : h('p.atlas-note', 'No official language is set by law.')),
      others.length ? h('div.atlas-lang-group',
        h('span.atlas-label', 'Also spoken'),
        langTags(others.slice(0, LANGS_SHOWN)),
        others.length > LANGS_SHOWN ? h('details.atlas-more', h('summary', `Show ${others.length - LANGS_SHOWN} more`), langTags(others.slice(LANGS_SHOWN))) : null,
        restTotal > others.length ? h('p.atlas-sub', `Wikidata lists ${restTotal} other languages spoken here; these are the biggest.`) : null) : null);

    const numbers = h('section.atlas-section',
      h('h3.card-kicker', icon('bar-chart', { size: 14 }), 'By the numbers'),
      h('div.atlas-stats',
        statRow('users', 'Population', fmtPopulation(c.population), c.population != null ? c.popRank : null, total),
        statRow('ruler', 'Area', fmtArea(c.area), c.area != null ? c.areaRank : null, total),
        statRow('layers', 'Density', dens == null ? '—' : fmtDensity(dens), dens == null ? null : densityRank(c), total,
          dens != null && c.population < 1000 ? 'Tiny population, tiny area.' : null)));

    const people = h('section.atlas-section',
      h('h3.card-kicker', icon('info', { size: 14 }), 'Good to know'),
      h('div.atlas-facts',
        factRow('coins', c.currencies && c.currencies.length > 1 ? 'Currencies' : 'Currency',
          c.currencies && c.currencies.length
          ? h('div.atlas-tags', c.currencies.map((cu) => h('span.atlas-tag', `${cu.name}`, cu.symbol ? h('span.atlas-code', ` ${cu.symbol}`) : null)))
          : '—'),
        factRow('users', 'Demonym', c.demonym || '—'),
        factRow(c.landlocked ? 'mountain' : 'anchor', 'Coast', c.landlocked ? 'Landlocked' : 'Has a coastline'),
        factRow('landmark', 'Status', un, disputed ? h('div.atlas-sub', 'Recognition of its status varies between countries.') : null),
        ...quickRows(more?.quick)));

    const nbrs = (c.neighbors || []).slice().sort((a, b) => a.name.localeCompare(b.name));
    const neighbours = h('section.atlas-section',
      h('h3.card-kicker', icon('link', { size: 14 }), `Neighbours${nbrs.length ? ` · ${nbrs.length}` : ''}`),
      nbrs.length
        ? h('div.atlas-nbrs', nbrs.map((n) => h('button.chip.atlas-nbr', { type: 'button', onclick: () => select(n.id, { user: true }) },
          h('img.flag-xs', { src: flagUrl(n), alt: '' }), n.name)))
        : h('p.atlas-note', c.landlocked ? 'No land neighbours listed.' : `${c.name} has no land borders. It is surrounded by sea.`));

    const cta = h('div.atlas-cta',
      h('a.btn.btn-primary', { href: `#/play/find?region=${c.region}`, title: `Find-on-the-map quiz for ${reg.label}` }, icon('map', { size: 16 }), 'Quiz this region'),
      nbrs.length ? h('a.btn.btn-secondary', { href: `#/play/neighbors?ids=${c.id}` }, icon('users', { size: 16 }), 'Name its neighbours') : null);

    const links = more?.links || {};
    const learn = links.wikipedia || links.wikivoyage || links.osm ? h('section.atlas-section.atlas-learn',
      h('h3.card-kicker', icon('book-open', { size: 14 }), 'Learn more'),
      h('div.atlas-links',
        links.wikipedia ? extLink(wikiUrl(links.wikipedia), icon('book-open', { size: 15 }), 'Wikipedia') : null,
        links.wikivoyage ? extLink(wikiUrl(links.wikivoyage, 'wikivoyage'), icon('compass', { size: 15 }), 'Travel guide') : null,
        links.osm ? extLink(`https://www.openstreetmap.org/relation/${encodeURIComponent(links.osm)}`, icon('map', { size: 15 }), 'OpenStreetMap') : null),
      h('p.atlas-credit', 'Summaries from Wikipedia (CC BY-SA 4.0). Languages, quick facts and division names from Wikidata; states and provinces from ISO 3166-2.')) : null;

    return h('div.atlas-pane.atlas-country', head,
      h('div.atlas-scroll', ...[about, capital, dyk, numbers, languages, people, neighbours, learn].filter(Boolean)), cta);
  }

  function territoryPane(f) {
    const info = territoryInfo(f);
    return h('div.atlas-pane.atlas-territory',
      h('header.atlas-head.is-plain',
        h('div.atlas-head-row',
          h('div.hud-icon.hue-violet', icon('map-pin', { size: 22 })),
          h('div.atlas-names', h('h2.atlas-title', { tabindex: -1 }, f.properties.name))),
        h('div.atlas-chips',
          h('span.badge.badge-accent', icon('info', { size: 12 }), info.badge),
          h('span.chip', info.line)),
        h('button.btn.btn-ghost.btn-icon.btn-sm.atlas-close', { type: 'button', title: 'Clear selection (Esc)', 'aria-label': 'Clear selection', onclick: () => clearSelection() }, icon('x', { size: 16 }))),
      h('div.atlas-scroll',
        h('p.atlas-lead', info.note),
        info.sovereign.length ? h('section.atlas-section',
          h('h3.card-kicker', icon('link', { size: 14 }), info.relation),
          h('div.atlas-nbrs', info.sovereign.map((s) => h('button.chip.atlas-nbr', { type: 'button', onclick: () => select(s.id, { user: true }) },
            h('img.flag-xs', { src: flagUrl(s), alt: '' }), s.name, icon('chevron-right', { size: 14 }))))) : null));
  }

  /* ------------------------------------------------------------ boot */

  const wantId = params.id ? String(params.id).toUpperCase() : null;
  const startId = wantId && geo.byId.has(wantId) ? wantId : null;
  const startRotate = startId ? rotateFor(geo.byId.get(startId).region) : 0;
  buildMap(startRotate);
  if (startId) select(startId, { initial: true });
  else {
    setActiveRegion('world');
    renderPanel();
  }
  if (params.id && !startId) history.replaceState(null, '', '#/atlas');

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      window.removeEventListener('keydown', onWindowKey);
      input.removeEventListener('input', onInput);
      input.removeEventListener('keydown', onInputKey);
      input.removeEventListener('blur', onBlur);
      if (map) map.destroy();
      map = null;
    },
  };
}
