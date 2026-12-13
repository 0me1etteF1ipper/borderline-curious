/**
 * Boot: theme → data → shell → routes → global celebrations.
 */
import { h } from './core/dom.js';
import { icon } from './core/icons.js';
import { loadData } from './core/data.js';
import * as store from './core/store.js';
import { route, startRouter } from './core/router.js';
import { toast } from './core/fx.js';
import { sfx } from './core/sound.js';
import { mountShell } from './views/shell.js';
import { mountHome } from './views/home.js';
import { mountPlay } from './views/play.js';
import { applyTheme, applyMotion } from './views/settings.js';
import { QUIZZES, SPECIAL_QUIZZES, loadEngine } from './quiz/registry.js';
import { initApp } from './core/install.js';

applyTheme();
applyMotion();

/** Screens loaded on demand (also fetched in the background so the installed app works offline). */
const VIEWS = {
  atlas: () => import('./views/atlas.js'),
  progress: () => import('./views/progress.js'),
  community: () => import('./views/community.js'),
  create: () => import('./views/create.js'),
  userquiz: () => import('./views/userquiz.js'),
  social: () => import('./views/social.js'),
};

const lazy = (load) => async (root, params, query) => {
  const mod = await load();
  return mod.mount(root, params, query);
};

function fatal(view, title, detail) {
  view.replaceChildren(h('div.page', h('div.empty-state',
    icon('info', { size: 36 }),
    h('h2', title),
    h('p.muted', detail))));
}

async function boot() {
  const view = document.getElementById('view');
  if (location.protocol === 'file:') {
    fatal(view, 'Open Borderline Curious from its website', 'Borderline Curious runs from https://0me1ettef1ipper.github.io/borderline-curious/ (or a local server: python3 tools/serve.py).');
    return;
  }
  if (!window.d3 || !window.topojson) {
    fatal(view, 'Map libraries did not load', 'The files in the vendor/ folder (d3 and topojson) are missing. Reload the page to try again.');
    return;
  }
  try {
    await loadData();
  } catch (e) {
    console.error(e);
    fatal(view, 'Could not load geography data', String(e.message || e));
    return;
  }

  mountShell(document.getElementById('topbar'));
  route('/', mountHome);
  route('/play/:id', mountPlay);
  route('/atlas', lazy(VIEWS.atlas));
  route('/atlas/:id', lazy(VIEWS.atlas));
  route('/progress', lazy(VIEWS.progress));
  route('/community', lazy(VIEWS.community));
  route('/create', lazy(VIEWS.create));
  route('/create/:id', lazy(VIEWS.create));
  route('/quiz/:id', lazy(VIEWS.userquiz));
  route('/social', lazy(VIEWS.social));
  route('/social/:tab', lazy(VIEWS.social));
  route('/social/:tab/:id', lazy(VIEWS.social));

  // Perfect whole-continent runs from before the continent achievements existed count too (once).
  const credited = store.backfillClears();
  if (credited.length) {
    setTimeout(() => toast({
      title: credited.length === 1 ? 'Achievement unlocked' : `${credited.length} achievements unlocked`,
      msg: credited.length === 1 ? `${credited[0].title}: ${credited[0].desc}` : 'Your past runs already finished some continents. See Progress.',
      icon: 'trophy', kind: 'gold', timeout: 5200,
    }), 900);
  }

  store.on('achievement', (a) => {
    toast({ title: 'Achievement unlocked', msg: `${a.title}: ${a.desc}`, icon: a.icon, kind: 'gold', timeout: 4800 });
    sfx.achievement();
  });

  startRouter(view);

  // Installable app + offline: register the service worker, then fetch every screen and quiz mode once.
  const engines = [...new Set([...QUIZZES, ...SPECIAL_QUIZZES].map((q) => q.engine))];
  initApp({ warm: () => [...Object.values(VIEWS).map((load) => load()), ...engines.map((e) => loadEngine(e))] });
}

boot();
