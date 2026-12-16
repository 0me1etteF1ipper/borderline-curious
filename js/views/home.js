/**
 * Home (#/): hero + spotlight map, the quiz modes (region chips + grid + setup sheet), then a Community preview
 * (4 favourite lists + "Explore all"). No Daily Challenge, Smart Review or Atlas cards: removed at the user's request
 * (2026-12-16); the Atlas is in the top bar.
 */
import { h, fmtTime, pct } from '../core/dom.js';
import { icon } from '../core/icons.js';
import * as store from '../core/store.js';
import { geo, REGIONS, regionOf, countriesIn, flagUrl, fmtPopulation } from '../core/data.js';
import { QUIZZES, MODE_LABELS, isPlayable, FEATURES, getQuiz } from '../quiz/registry.js';
import { getList } from '../quiz/lists-catalog.js';
import { toast } from '../core/fx.js';
import { navigate } from '../core/router.js';
import { modal } from '../core/fx.js';
import { WorldMap } from '../map/worldmap.js';
import { segmented } from './settings.js';
import { todayKey } from '../core/rng.js';
import { ACHIEVEMENTS } from '../core/achievements.js';
import { canInstall, promptInstall, onInstallChange } from '../core/install.js';
import { featuredCards, communityCount } from './community.js';

const greeting = () => {
  const hr = new Date().getHours();
  return hr < 5 ? 'Up late' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
};

export function mountHome(root) {
  const state = store.getState();
  const unlocked = ACHIEVEMENTS.filter((a) => state.achievements[a.id]).length;
  const acc = state.stats.answered ? pct(state.stats.correct, state.stats.answered) : null;
  let map = null;
  let spotlightTimer = null;

  // ---------- hero
  const statTile = (ic, value, label, cls = '') => h(`div.stat-tile${cls}`, h('div.stat-icon', icon(ic, { size: 18 })), h('div', h('div.stat-value', value), h('div.stat-label', label)));
  const spotlight = FEATURES.atlas ? h('a.spotlight', { href: '#/atlas' }) : h('div.spotlight');
  const readyModes = QUIZZES.filter((q) => isPlayable(q.id)).length;
  const mapBox = h('div.hero-map');
  const hero = h('section.hero',
    h('div.hero-text',
      h('div.eyebrow', `${greeting()}${store.setting('name') ? ', ' + store.setting('name') : ''}`),
      h('h1.hero-title', 'Learn the world, ', h('span.grad-text', 'one country at a time.')),
      h('p.hero-sub', `${geo.countries.length} countries · ${readyModes} quiz modes${readyModes < QUIZZES.length ? `, ${QUIZZES.length - readyModes} more on the way` : ''} · achievements for every continent · ${communityCount()} community quizzes`),
      h('div.hero-stats',
        statTile('trophy', `${unlocked} / ${ACHIEVEMENTS.length}`, 'Achievements', unlocked ? '.is-hot' : ''),
        statTile('play', String(state.stats.quizzes), state.stats.quizzes === 1 ? 'Quiz played' : 'Quizzes played'),
        statTile('book-open', `${Object.keys(state.atlasSeen).length} / ${geo.countries.length}`, 'Explored in the Atlas'),
        statTile('target', acc == null ? '—' : `${acc}%`, 'Accuracy'))),
    h('div.hero-visual', mapBox, spotlight));

  // ---------- jump back in: one click to replay the last quizzes (only once there are some)
  const recent = recentTiles(state.recent || []);
  const jumpBack = recent.length ? h('section.home-recent', { 'aria-labelledby': 'home-recent-h' },
    h('h2.home-recent-title#home-recent-h', 'Jump back in'),
    h('div.home-recent-row', recent)) : null;

  // ---------- community preview (below the quiz modes)
  const community = h('section.home-community', { 'aria-labelledby': 'home-community-h' },
    h('div.section-head',
      h('div', h('h2#home-community-h', 'Community'), h('p.muted.small', 'Fan-favourite lists and quizzes made by players. Name them all before the clock runs out.')),
      h('a.btn.btn-ghost.btn-sm', { href: '#/create' }, icon('plus', { size: 15 }), 'Make a quiz')),
    h('div.home-community-grid', featuredCards()),
    h('a.btn.btn-secondary.home-community-more', { href: '#/community' }, `Explore all ${communityCount()} community quizzes`, icon('arrow-right', { size: 16 })));

  // ---------- region chips + quiz grid
  const grid = h('div.quiz-grid');
  const chips = h('div.region-chips', { role: 'tablist', 'aria-label': 'Region' });
  const renderChips = () => {
    const cur = store.setting('region');
    chips.replaceChildren(...REGIONS.map((r) => h(`button.chip.region-chip${r.key === cur ? '.active' : ''}`, {
      type: 'button', role: 'tab', 'aria-selected': String(r.key === cur), style: { '--chip': r.color },
      onclick: () => {
        store.setSetting('region', r.key);
        renderChips();
        renderGrid();
      },
    }, h('i.dot'), r.short, h('span.chip-count', String(countriesIn(r.key).length)))));
  };
  const renderGrid = () => {
    const region = store.setting('region');
    grid.replaceChildren(...QUIZZES.map((q, i) => quizCard(q, region, i)));
  };
  renderChips();
  renderGrid();

  // ---------- install the app (offered by Chrome on Android, Chrome/Edge on computers)
  const installSlot = h('div.install-slot');
  const DISMISS = 'orbis.installDismissed'; // storage key keeps the old name so earlier dismissals still count
  const dismissed = () => {
    try {
      return localStorage.getItem(DISMISS) === '1';
    } catch {
      return false;
    }
  };
  const renderInstall = () => {
    installSlot.replaceChildren(...(canInstall() && !dismissed() ? [h('section.install-banner', { 'aria-label': 'Install the Borderline Curious app' },
      h('img.install-icon', { src: 'assets/icons/icon-192.png', alt: '' }),
      h('div.install-text', h('b', 'Get the Borderline Curious app'), h('span', 'Its own icon, full screen, and it works offline.')),
      h('div.install-actions',
        h('button.btn.btn-primary.btn-sm', {
          type: 'button',
          onclick: async () => {
            if ((await promptInstall()) === 'accepted') toast({ msg: 'Borderline Curious is installed. Find it with your other apps.', icon: 'check', kind: 'good' });
          },
        }, icon('plus', { size: 15 }), 'Install'),
        h('button.btn.btn-ghost.btn-sm', {
          type: 'button',
          onclick: () => {
            try {
              localStorage.setItem(DISMISS, '1');
            } catch {
              /* private mode: just hide it for now */
            }
            installSlot.replaceChildren();
          },
        }, 'Not now')))] : []));
  };
  renderInstall();
  const offInstall = onInstallChange(renderInstall);

  root.replaceChildren(h('div.page.home',
    hero,
    installSlot,
    jumpBack,
    h('section.quiz-section',
      h('div.section-head', h('div', h('h2', 'Quiz modes'), h('p.muted.small', 'Pick a region, then a challenge. Your best score for each region is saved.')), chips),
      grid),
    community));

  // ---------- spotlight map (ambient learning) — built synchronously (no rAF dependency)
  {
    map = new WorldMap(mapBox, { interactive: true, zoomable: false, controls: false, tooltip: (c) => c.name, onClick: FEATURES.atlas ? (c) => navigate(`#/atlas/${c.id}`) : null });
    const candidates = geo.countries.filter((c) => c.area > 60000);
    let last = null;
    const spot = () => {
      if (!spotlight.isConnected) return;
      const c = candidates[Math.floor(Math.random() * candidates.length)];
      if (last) map.setState(last.id, null);
      map.setState(c.id, 'target');
      map.pulse(c.id);
      last = c;
      if (FEATURES.atlas) spotlight.href = `#/atlas/${c.id}`;
      // replaceChildren() would render a null argument as the text "null", so filter.
      spotlight.replaceChildren(...[
        h('img.flag-sm', { src: flagUrl(c), alt: '' }),
        h('div.spot-text',
          h('div.spot-name', c.name),
          h('div.spot-meta', `Capital ${c.capital} · ${fmtPopulation(c.population)} people`)),
        FEATURES.atlas ? icon('chevron-right', { size: 16 }) : null,
      ].filter(Boolean));
      spotlight.classList.remove('in');
      void spotlight.offsetWidth;
      spotlight.classList.add('in');
    };
    spot();
    spotlightTimer = setInterval(spot, 4500);
  }

  return {
    destroy() {
      clearInterval(spotlightTimer);
      offInstall();
      map && map.destroy();
    },
  };
}

/** "Jump back in" tiles: up to 4 recent quizzes that can still be played, each a link that starts it again. */
function recentTiles(recent) {
  const tiles = [];
  for (const r of recent) {
    if (tiles.length >= 4) break;
    const q = getQuiz(r.quizId);
    if (!q || !isPlayable(q.id)) continue;
    let href;
    let title = q.title;
    let where;
    let hue = q.hue;
    let ic = q.icon;
    if (String(r.region).startsWith('list:custom:')) {
      href = `#/quiz/${r.region.slice('list:custom:'.length)}`;
      title = r.title || 'Your quiz';
      where = 'Community quiz';
    } else if (String(r.region).startsWith('list:')) {
      const l = getList(r.region.slice(5));
      if (!l) continue;
      href = `#/play/list?list=${l.key}`;
      title = l.title;
      where = 'Community list';
      hue = l.hue;
      ic = l.icon;
    } else {
      const params = new URLSearchParams({ region: r.region });
      if (r.mode) params.set('mode', r.mode);
      if (q.lengths && r.count != null) params.set('n', String(r.count));
      href = `#/play/${q.id}?${params}`;
      where = q.regions ? regionOf(r.region).label : 'World';
    }
    const last = r.total ? `${r.score}/${r.total}` : '';
    tiles.push(h('a.home-recent-tile', { href, 'aria-label': `Play ${title} again (${where}${last ? `, last time ${last}` : ''})` },
      h(`span.hud-icon.home-recent-icon.hue-${hue}`, icon(ic, { size: 18 })),
      h('span.home-recent-text', h('b', title), h('span', [where, last ? `last ${last}` : ''].filter(Boolean).join(' · '))),
      h('span.home-recent-go', { 'aria-hidden': 'true' }, icon('play', { size: 14 }))));
  }
  return tiles;
}

function quizCard(q, region, i) {
  if (q.status === 'soon') {
    const card = h(`article.quiz-card.is-soon.hue-${q.hue}`, { tabIndex: 0, role: 'button', 'aria-disabled': 'true', 'aria-label': `${q.title}: coming soon`, style: { animationDelay: `${i * 40}ms` } },
      h('div.qc-top', h('div.qc-icon', icon(q.icon, { size: 22 })), h('span.badge.badge-soon', icon('sparkles', { size: 13 }), 'Coming soon')),
      h('h3.qc-title', q.title),
      h('p.qc-tagline', q.tagline),
      h('div.qc-tags', (q.tags || []).map((t) => h('span.tag', t))),
      h('div.qc-foot', h('span.qc-best', 'In the works'), h('span.qc-play.is-muted', icon('lock', { size: 14 }), 'Soon')));
    const tell = () => toast({ title: `${q.title} is coming soon`, msg: 'This mode is still being built. Try Name the Countries or Borders Blitz meanwhile!', icon: 'sparkles' });
    card.addEventListener('click', tell);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        tell();
      }
    });
    return card;
  }
  // Calm cards (Linear's "don't compete for attention you haven't earned"): no tag chips, and a best score only
  // once there is one for this region.
  const best = store.bestFor(q.id, region);
  const bestText = best
    ? best.metric ? `Best: ${best.metric.value} ${best.metric.label.toLowerCase()}` : `Best: ${best.score}/${best.total}${best.timeMs ? ' · ' + fmtTime(best.timeMs) : ''}`
    : '';
  const card = h(`article.quiz-card.hue-${q.hue}`, { tabIndex: 0, role: 'button', 'aria-label': `${q.title}: ${q.tagline}${bestText ? `. ${bestText}` : ''}`, style: { animationDelay: `${i * 40}ms` } },
    h('div.qc-top', h('div.qc-icon', icon(q.icon, { size: 22 }))),
    h('h3.qc-title', q.title),
    h('p.qc-tagline', q.tagline),
    h('div.qc-foot', h('span.qc-best', bestText), h('span.qc-play', icon('play', { size: 14 }), 'Play')));
  const open = () => openSetup(q);
  card.addEventListener('click', open);
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  });
  return card;
}

/** Setup sheet → navigates to #/play/<id>?… */
export function openSetup(q) {
  const opts = {
    region: store.setting('region') || 'world',
    mode: q.modes.includes(store.setting('answerMode')) ? store.setting('answerMode') : q.modes[0],
    n: q.lengths ? q.lengths[0] : 'all',
    timed: q.timer ? q.timer.default : false,
  };
  const timeLabel = () => {
    if (!q.timer) return '';
    const s = q.timer.seconds(countriesIn(opts.region).length, opts.region);
    return fmtTime(s * 1000);
  };
  const info = h('div.setup-info');
  const renderInfo = () => {
    const n = countriesIn(opts.region).length;
    const len = opts.n === 'all' || !q.lengths ? n : Math.min(n, opts.n);
    info.replaceChildren(...[
      h('span.chip', icon('globe', { size: 14 }), `${len} ${len === 1 ? 'country' : 'countries'}`),
      q.timer && opts.timed ? h('span.chip', icon('clock', { size: 14 }), timeLabel()) : h('span.chip', icon('clock', { size: 14 }), 'Untimed'),
      q.skill ? h('span.chip', icon('graduation-cap', { size: 14 }), 'Feeds Smart Review') : null,
    ].filter(Boolean));
  };
  const section = (label, control) => h('div.setup-section', h('div.setup-label', label), control);
  const timerSeg = q.timer
    ? segmented([{ value: true, label: 'Timed', icon: 'clock' }, { value: false, label: 'Relaxed', icon: 'sparkles' }], opts.timed, (v) => {
        opts.timed = v;
        renderInfo();
      })
    : null;
  const body = h('div.setup',
    h('p.muted', q.tagline),
    q.regions ? section('Region', segmented(REGIONS.map((r) => ({ value: r.key, label: r.short })), opts.region, (v) => {
      opts.region = v;
      renderInfo();
    })) : null,
    q.modes.length > 1 ? section('Answer style', segmented(q.modes.map((m) => ({ value: m, label: MODE_LABELS[m], icon: m === 'type' ? 'keyboard' : 'crosshair' })), opts.mode, (v) => (opts.mode = v))) : null,
    q.lengths ? section('Length', segmented(q.lengths.map((n) => ({ value: n, label: n === 'all' ? 'All' : `${n} questions` })), opts.n, (v) => {
      opts.n = v;
      renderInfo();
    })) : null,
    timerSeg ? section('Timer', timerSeg) : null,
    info);
  renderInfo();
  const start = () => {
    if (q.regions) store.setSetting('region', opts.region);
    if (q.modes.length > 1) store.setSetting('answerMode', opts.mode);
    const params = new URLSearchParams();
    if (q.regions) params.set('region', opts.region);
    params.set('mode', opts.mode);
    if (q.lengths) params.set('n', String(opts.n));
    if (q.timer) params.set('timed', opts.timed ? '1' : '0');
    navigate(`#/play/${q.id}?${params}`);
  };
  modal({
    title: q.title,
    body,
    className: `setup-modal hue-${q.hue}`,
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      { label: 'Start quiz', kind: 'primary', icon: 'play', autofocus: true, onClick: start },
    ],
  });
}

export { todayKey };
