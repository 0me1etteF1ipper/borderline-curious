/** Settings modal: theme, sound, motion, install, reset. */
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';
import * as store from '../core/store.js';
import { modal, confirmDialog, toast } from '../core/fx.js';
import { sfx } from '../core/sound.js';
import { canInstall, isInstalled, promptInstall } from '../core/install.js';
import { account } from '../core/account.js';
import { sync } from '../core/sync.js';

/**
 * Themes (tokens in css/base.css, map palettes in css/map.css). Dark is the default. `bg` / `ink` only draw the
 * little preview swatch and colour the phone's status bar.
 */
export const THEMES = [
  { value: 'dark', label: 'Dark', scheme: 'dark', bg: '#1f2021', ink: '#a8c7fa' },
  { value: 'light', label: 'Light', scheme: 'light', bg: '#f8f9fa', ink: '#0b57d0' },
  { value: 'black', label: 'Black', scheme: 'dark', bg: '#000000', ink: '#a8c7fa' },
  { value: 'dusk', label: 'Dusk', scheme: 'dark', bg: '#1d1b20', ink: '#d0bcff' },
  { value: 'sepia', label: 'Sepia', scheme: 'light', bg: '#f4ede1', ink: '#8c5a2b' },
];

export function applyTheme(theme = store.setting('theme')) {
  const t = THEMES.find((x) => x.value === theme) || THEMES[0];
  const root = document.documentElement;
  root.dataset.theme = t.value;
  root.dataset.scheme = t.scheme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t.bg);
}
export function applyMotion(motion = store.setting('motion')) {
  document.documentElement.dataset.motion = motion === 'reduced' ? 'reduced' : 'full';
}

function segmented(options, value, onChange) {
  const wrap = h('div.segmented', { role: 'radiogroup' });
  const render = (v) => {
    wrap.replaceChildren(...options.map((o) => h(`button.seg${o.value === v ? '.active' : ''}`, {
      type: 'button', role: 'radio', 'aria-checked': String(o.value === v),
      onclick: () => {
        render(o.value);
        onChange(o.value);
      },
    }, o.swatch ? h('span.theme-swatch', { style: o.swatch, 'aria-hidden': 'true' }) : null, o.icon ? icon(o.icon, { size: 15 }) : null, o.label)));
  };
  render(value);
  return wrap;
}

export { segmented };

/** "Install the app": a button when the browser offers it, otherwise how to do it from the browser menu. */
function installRow(row) {
  if (isInstalled()) return row('The Borderline Curious app', "You're using the installed app. It works offline.", h('span.chip', icon('check', { size: 14 }), 'Installed'));
  const hint = 'Android: Chrome menu ⋮ → Install app. Computer: the install icon in Chrome or Edge\'s address bar.';
  if (!canInstall()) return row('Install the app', hint, null);
  const btn = h('button.btn.btn-primary.btn-sm', {
    type: 'button',
    onclick: async () => {
      const r = await promptInstall();
      if (r === 'accepted') toast({ msg: 'Borderline Curious is installed. Find it with your other apps.', icon: 'check', kind: 'good' });
      btn.disabled = true;
    },
  }, icon('plus', { size: 15 }), 'Install');
  return row('Install the app', 'Its own icon, full screen, and it works offline.', btn);
}

export function openSettings() {
  const row = (label, hint, control) => h('div.setting-row', h('div', h('div.setting-label', label), hint ? h('div.small.muted', hint) : null), control);
  const body = h('div.settings',
    h('div.setting-row.is-stacked',
      h('div', h('div.setting-label', 'Theme'), h('div.small.muted', 'Each theme has its own map colours too.')),
      segmented(THEMES.map((t) => ({ value: t.value, label: t.label, swatch: `--sw-bg:${t.bg};--sw-ink:${t.ink}` })),
        THEMES.some((t) => t.value === store.setting('theme')) ? store.setting('theme') : 'dark', (v) => {
          store.setSetting('theme', v);
          applyTheme(v);
        })),
    row('Sound effects', 'Subtle chimes for answers and achievements', segmented([{ value: true, label: 'On', icon: 'volume' }, { value: false, label: 'Off', icon: 'volume-x' }], store.setting('sound'), (v) => {
      store.setSetting('sound', v);
      if (v) sfx.correct();
    })),
    row('Animations', null, segmented([{ value: 'full', label: 'Full' }, { value: 'reduced', label: 'Reduced' }], store.setting('motion'), (v) => {
      store.setSetting('motion', v);
      applyMotion(v);
    })),
    installRow(row),
    h('div.setting-row.danger-zone',
      h('div', h('div.setting-label', 'Reset progress'), h('div.small.muted', account.signedIn ? 'Clears personal bests, review history and achievements, on this device and in your account.' : 'Clears personal bests, review history and achievements on this device.')),
      h('button.btn.btn-danger.btn-sm', {
        type: 'button',
        onclick: async () => {
          const ok = await confirmDialog({ title: 'Reset all progress?', message: `This permanently deletes your personal bests, review history and achievements${account.signedIn ? ', also in your account' : ''}. Settings are kept.`, confirmLabel: 'Reset everything', danger: true });
          if (ok) {
            store.resetAll();
            if (account.signedIn) sync.pushNow({ replace: true });
            toast({ msg: 'Progress reset. Fresh start!', icon: 'refresh' });
          }
        },
      }, icon('refresh', { size: 15 }), 'Reset')),
    h('p.small.muted.settings-foot', 'Data: Natural Earth, mledoze/countries, World Bank, Wikidata, Wikipedia (CC BY-SA), flag-icons. Progress is stored only on this device.'));
  modal({ title: 'Settings', body, actions: [{ label: 'Done', kind: 'primary', autofocus: true }] });
}
