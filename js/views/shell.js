/**
 * Top bar: brand, navigation, search (opens the command palette, also Ctrl+K / ⌘K; js/views/palette.js), account
 * (when accounts are switched on: your avatar, or "Sign in"), settings.
 * A dot on Community means unread group or direct messages (checked every minute while signed in).
 * (No XP/levels/daily goal or day streak: removed at the user's request.)
 */
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { onRoute } from '../core/router.js';
import { openSettings } from './settings.js';
import { FEATURES } from '../quiz/registry.js';
import { account } from '../core/account.js';
import { backend } from '../community/backend.js';
import { avatarEl } from './userquiz.js';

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

  const settingsBtn = h('button.btn.btn-icon.btn-ghost', { type: 'button', title: 'Settings', 'aria-label': 'Settings', onclick: openSettings }, icon('sliders'));
  // Search / command palette: the button, and Ctrl+K (⌘K on a Mac) from anywhere.
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const palette = () => import('./palette.js').then((m) => m.openPalette());
  const searchBtn = h('button.btn.btn-ghost.btn-sm.topbar-search', { type: 'button', 'aria-label': 'Search', title: `Search (${mac ? '⌘' : 'Ctrl+'}K)`, onclick: palette },
    icon('search', { size: 16 }), h('span.topbar-search-label', 'Search'), h('kbd.topbar-kbd', mac ? '⌘K' : 'Ctrl K'));
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      palette();
    }
  });
  right.replaceChildren(searchBtn, settingsBtn);

  if (account.available) {
    const slot = h('span.topbar-account');
    right.prepend(slot);
    const paintAccount = async () => {
      if (!account.signedIn) {
        slot.replaceChildren(h('a.btn.btn-ghost.btn-sm.topbar-signin', { href: '#/account' }, 'Sign in'));
        return;
      }
      const me = await backend.getMe().catch(() => null);
      slot.replaceChildren(h('a.topbar-me', { href: '#/account', title: me ? `${me.name}: your account` : 'Your account', 'aria-label': me ? `Your account (${me.name})` : 'Your account' },
        avatarEl(me || { avatar: '🧭', color: 'teal' }, { size: 'sm' })));
    };
    // Unread messages → a dot on Community.
    const paintUnread = async () => {
      const dotHost = nav.querySelector('[data-nav="community"]');
      let n = 0;
      if (account.signedIn && document.visibilityState === 'visible') {
        const u = await backend.unreadSummary().catch(() => null);
        n = u ? u.messages + u.groups : 0;
      }
      dotHost.querySelector('.nav-dot')?.remove();
      if (n) dotHost.append(h('span.nav-dot', { 'aria-label': `${n} unread` }));
    };
    paintAccount();
    paintUnread();
    account.on('change', () => {
      paintAccount();
      paintUnread();
    });
    let pendingPaint = null;
    backend.on('change', () => {
      clearTimeout(pendingPaint);
      pendingPaint = setTimeout(() => {
        paintAccount();
        paintUnread();
      }, 400);
    });
    setInterval(paintUnread, 60000);
  }

  onRoute((path) => {
    const key = path.startsWith('/atlas') ? 'atlas' : path.startsWith('/progress') ? 'progress'
      : /^\/(community|social|create|quiz)/.test(path) ? 'community' : path === '/' ? 'home' : '';
    nav.querySelectorAll('.nav-link').forEach((a) => a.classList.toggle('active', a.dataset.nav === key));
    document.body.classList.toggle('in-quiz', path.startsWith('/play'));
  });
}
