/**
 * Top bar: brand, navigation, settings. (No XP/levels/daily goal or day streak: removed at the user's request.)
 */
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { onRoute } from '../core/router.js';
import { openSettings } from './settings.js';
import { FEATURES } from '../quiz/registry.js';

export function mountShell(el) {
  const brand = h('a.brand', { href: '#/', 'aria-label': 'Borderline Curious home' },
    h('span.brand-mark', icon('globe', { size: 22, stroke: 2.2 })),
    h('span.brand-name', 'Borderline ', h('span.grad-text', 'Curious')));
  const link = (href, ic, label, key, soon = false) => h('a.nav-link', { href, dataset: { nav: key } }, icon(ic, { size: 17 }), h('span', label), soon ? h('span.nav-soon', 'soon') : null);
  const nav = h('nav.nav', { 'aria-label': 'Main' },
    link('#/', 'compass', 'Play', 'home'),
    link('#/atlas', 'book-open', 'Atlas', 'atlas', !FEATURES.atlas),
    link('#/community', 'users', 'Community', 'community'),
    link('#/progress', 'bar-chart', 'Progress', 'progress'));
  const right = h('div.topbar-right');
  el.replaceChildren(h('div.topbar-inner', brand, nav, right));

  right.replaceChildren(
    h('button.btn.btn-icon.btn-ghost', { type: 'button', title: 'Settings', 'aria-label': 'Settings', onclick: openSettings }, icon('sliders')));

  onRoute((path) => {
    const key = path.startsWith('/atlas') ? 'atlas' : path.startsWith('/progress') ? 'progress'
      : /^\/(community|social|create|quiz)/.test(path) ? 'community' : path === '/' ? 'home' : '';
    nav.querySelectorAll('.nav-link').forEach((a) => a.classList.toggle('active', a.dataset.nav === key));
    document.body.classList.toggle('in-quiz', path.startsWith('/play'));
  });
}
