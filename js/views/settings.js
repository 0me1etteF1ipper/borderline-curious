/** Settings modal: theme, sound, motion, default answer mode, reset. */
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';
import * as store from '../core/store.js';
import { modal, confirmDialog, toast } from '../core/fx.js';
import { sfx } from '../core/sound.js';
import { canInstall, isInstalled, promptInstall } from '../core/install.js';

export function applyTheme(theme = store.setting('theme')) {
  document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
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
    }, o.icon ? icon(o.icon, { size: 15 }) : null, o.label)));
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
    row('Theme', null, segmented([{ value: 'dark', label: 'Dark', icon: 'moon' }, { value: 'light', label: 'Light', icon: 'sun' }], store.setting('theme'), (v) => {
      store.setSetting('theme', v);
      applyTheme(v);
    })),
    row('Sound effects', 'Subtle chimes for answers and streaks', segmented([{ value: true, label: 'On', icon: 'volume' }, { value: false, label: 'Off', icon: 'volume-x' }], store.setting('sound'), (v) => {
      store.setSetting('sound', v);
      if (v) sfx.correct();
    })),
    row('Animations', null, segmented([{ value: 'full', label: 'Full' }, { value: 'reduced', label: 'Reduced' }], store.setting('motion'), (v) => {
      store.setSetting('motion', v);
      applyMotion(v);
    })),
    installRow(row),
    h('div.setting-row.danger-zone',
      h('div', h('div.setting-label', 'Reset progress'), h('div.small.muted', 'Clears streaks, personal bests, review history and achievements on this device.')),
      h('button.btn.btn-danger.btn-sm', {
        type: 'button',
        onclick: async () => {
          const ok = await confirmDialog({ title: 'Reset all progress?', message: 'This permanently deletes your streak, personal bests, review history and achievements. Settings are kept.', confirmLabel: 'Reset everything', danger: true });
          if (ok) {
            store.resetAll();
            toast({ msg: 'Progress reset. Fresh start!', icon: 'refresh' });
          }
        },
      }, icon('refresh', { size: 15 }), 'Reset')),
    h('p.small.muted.settings-foot', 'Data: Natural Earth, mledoze/countries, World Bank, flag-icons. Progress is stored only on this device.'));
  modal({ title: 'Settings', body, actions: [{ label: 'Done', kind: 'primary', autofocus: true }] });
}
