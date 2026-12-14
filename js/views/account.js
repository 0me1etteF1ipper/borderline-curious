/**
 * View: account (#/account, #/account?reset=1, #/join/:code).
 *
 *   signed out   sign in / create an account (email + password) / forgot password
 *   signed in    profile (name, avatar, colour, bio, home country, show my progress), sync status, upload this
 *                device's quizzes, change password, blocked players, sign out, delete account
 *   local mode   (no server configured) the device profile, and a note that accounts aren't switched on yet
 *
 * Also exports signInDialog(reason) (the same form in a modal, for "sign in to comment" moments), askMergeDialog
 * (guest progress meets an account that already has some) and radioPicker (emoji/colour pickers).
 */
import { h, fmt } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo, flagUrl } from '../core/data.js';
import * as store from '../core/store.js';
import { account } from '../core/account.js';
import { sync } from '../core/sync.js';
import { ACHIEVEMENTS, CONTINENTS } from '../core/achievements.js';
import { navigate } from '../core/router.js';
import { toast, modal, confirmDialog } from '../core/fx.js';
import { backend, LIMITS, AVATAR_EMOJI, AVATAR_COLORS } from '../community/backend.js';
import { avatarEl, counterFor, showError, timeAgo, countLabel } from './userquiz.js';

const MIN_PASSWORD = 8;

/** Radio-button picker (emoji or colour) with native arrow-key behaviour. */
export function radioPicker({ name, label, options, value, render, onPick, cls }) {
  return h(`div.social-picker.${cls}`, { role: 'radiogroup', 'aria-label': label },
    options.map((opt) => {
      const input = h('input.social-picker-radio', { type: 'radio', name, value: opt, checked: opt === value, 'aria-label': render.label(opt) });
      input.addEventListener('change', () => onPick(opt));
      return h('label.social-picker-opt', input, render.face(opt));
    }));
}

const field = (id, label, input, ...extra) => h('div.social-field', h('label.social-label', { for: id }, label), input, ...extra);

/* ------------------------------------------------------------------ sign in / create account */

/**
 * The sign-in form. `onDone()` runs once signed in (after progress is synced); `compact` for the modal.
 * Modes: 'signin' | 'signup' | 'forgot'.
 */
function authForm({ mode = 'signin', reason = '', onDone, compact = false }) {
  const wrap = h('div.acct-auth');
  let current = mode;

  function paint() {
    const err = h('p.social-err', { role: 'alert', 'aria-live': 'assertive' });
    const fail = (e) => {
      err.textContent = e && e.message ? e.message : 'Something went wrong. Try again.';
      submit.disabled = false;
      submit.lastChild.textContent = label;
    };
    const email = h('input.social-input#acct-email', { type: 'email', autocomplete: 'email', required: true, maxlength: 254, placeholder: 'you@example.com' });
    const password = h('input.social-input#acct-password', {
      type: 'password', required: true, minlength: current === 'signup' ? MIN_PASSWORD : null, maxlength: 72,
      autocomplete: current === 'signup' ? 'new-password' : 'current-password', placeholder: current === 'signup' ? `At least ${MIN_PASSWORD} characters` : '',
    });
    const name = h('input.social-input#acct-name', { type: 'text', autocomplete: 'nickname', maxlength: LIMITS.name, placeholder: 'What should others call you?' });
    const show = h('button.btn.btn-ghost.btn-sm.acct-show', {
      type: 'button', 'aria-pressed': 'false', 'aria-label': 'Show password',
      onclick: () => {
        const on = password.type === 'password';
        password.type = on ? 'text' : 'password';
        show.setAttribute('aria-pressed', String(on));
        show.replaceChildren(icon('eye', { size: 15 }), on ? 'Hide' : 'Show');
      },
    }, icon('eye', { size: 15 }), 'Show');
    const label = { signin: 'Sign in', signup: 'Create account', forgot: 'Send reset link' }[current];
    const submit = h('button.btn.btn-primary.acct-submit', { type: 'submit' }, icon(current === 'forgot' ? 'arrow-right' : 'check', { size: 16 }), h('span', label));

    const form = h('form.acct-form', {
      noValidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.value.trim())) return fail({ message: 'Enter your email address.' }), email.focus();
        if (current !== 'forgot' && !password.value) return fail({ message: 'Enter your password.' }), password.focus();
        if (current === 'signup' && password.value.length < MIN_PASSWORD) return fail({ message: `Pick a password with at least ${MIN_PASSWORD} characters.` }), password.focus();
        if (current === 'signup' && !name.value.trim()) return fail({ message: 'Pick a display name.' }), name.focus();
        submit.disabled = true;
        submit.lastChild.textContent = current === 'forgot' ? 'Sending…' : current === 'signup' ? 'Creating…' : 'Signing in…';
        try {
          if (current === 'forgot') {
            await account.sendPasswordReset(email.value);
            wrap.replaceChildren(notice('mail', 'Check your inbox', `If ${email.value.trim()} has an account, a link to set a new password is on its way.`,
              h('button.btn.btn-ghost', { type: 'button', onclick: () => { current = 'signin'; paint(); } }, icon('arrow-left', { size: 15 }), 'Back to sign in')));
            return;
          }
          if (current === 'signup') {
            const r = await account.signUp({ email: email.value, password: password.value, name: name.value.trim() });
            if (r.confirm) {
              wrap.replaceChildren(notice('check', 'Almost there', `We sent a link to ${email.value.trim()}. Open it to confirm your email, and you’ll be signed in.`,
                h('button.btn.btn-ghost', { type: 'button', onclick: () => { current = 'signin'; paint(); } }, 'I’ve confirmed: sign in')));
              return;
            }
          } else {
            await account.signIn({ email: email.value, password: password.value });
          }
          await afterSignIn();
          onDone && onDone();
        } catch (e2) {
          fail(e2);
        }
      },
    },
    current === 'signup' ? field('acct-name', 'Display name', h('div.social-input-wrap', name, counterFor(name, LIMITS.name))) : null,
    field('acct-email', 'Email', email),
    current !== 'forgot' ? field('acct-password', 'Password', h('div.acct-pass', password, show)) : null,
    err,
    submit);

    const switcher = current === 'signin'
      ? h('div.acct-switch',
          h('button.uq-link-btn', { type: 'button', onclick: () => { current = 'forgot'; paint(); } }, 'Forgot your password?'),
          h('span.muted', 'New here? ', h('button.uq-link-btn', { type: 'button', onclick: () => { current = 'signup'; paint(); } }, 'Create an account')))
      : h('div.acct-switch', h('span.muted', current === 'signup' ? 'Already have an account? ' : 'Remembered it? ',
          h('button.uq-link-btn', { type: 'button', onclick: () => { current = 'signin'; paint(); } }, 'Sign in')));

    wrap.replaceChildren(...[
      compact ? null : h('h2.acct-title', { signin: 'Welcome back', signup: 'Create your account', forgot: 'Reset your password' }[current]),
      h('p.muted.acct-lead', reason && current === 'signin' ? reason
        : current === 'signup' ? 'Your progress, achievements and quizzes follow you to every device, and you can join groups and chat.'
          : current === 'forgot' ? 'We’ll email you a link to set a new one.'
            : 'Sign in to keep your progress safe and play with friends.'),
      form, switcher].filter(Boolean));
    setTimeout(() => (current === 'signup' ? name : email).focus(), 40);
  }
  paint();
  return wrap;
}

function notice(ic, title, text, ...actions) {
  return h('div.acct-notice', h('span.acct-notice-icon', icon(ic === 'mail' ? 'book-open' : ic, { size: 22 })), h('h2.acct-title', title), h('p.muted', text), ...actions);
}

/** Sync right after signing in; ask before mixing guest progress into an account that already has some. */
async function afterSignIn() {
  const r = await sync.afterSignIn();
  if (r && r.ask) await askMergeDialog(r.ask);
  const me = await backend.getMe().catch(() => null);
  toast({ title: me && me.name ? `Welcome, ${me.name}!` : 'Signed in', msg: 'Your progress is saved to your account.', icon: 'check', kind: 'good' });
}

/** Guest progress on this device + progress in the account: add it, or keep only the account's. */
export function askMergeDialog(ask) {
  return new Promise((resolve) => {
    const line = (p) => `${countLabel(p.quizzes, 'quiz', 'quizzes')} played, ${countLabel(p.achievements, 'achievement')}`;
    let chosen = false;
    const choose = async (add) => {
      chosen = true;
      await sync.resolveSignIn(add);
      resolve(add);
      return true;
    };
    modal({
      title: 'Add this device’s progress?',
      body: h('div.acct-merge',
        h('p', 'You played on this device before signing in. Your account already has progress too.'),
        h('ul.acct-merge-list',
          h('li', icon('play', { size: 15 }), h('span', h('b', 'This device: '), line(ask.local))),
          h('li', icon('trophy', { size: 15 }), h('span', h('b', 'Your account: '), line(ask.remote)))),
        h('p.small.muted', 'Adding keeps the best of both: nothing in your account is lost.')),
      actions: [
        { label: 'Keep only my account’s', kind: 'ghost', onClick: () => choose(false) },
        { label: 'Add it to my account', kind: 'primary', icon: 'check', autofocus: true, onClick: () => choose(true) },
      ],
      onClose: () => {
        if (!chosen) choose(true); // closing keeps everything (the lossless choice)
      },
    });
  });
}

/** "Sign in to …" in a modal. Resolves true once signed in. */
export function signInDialog(reason = '') {
  if (!account.available) {
    toast({ msg: 'Accounts aren’t switched on yet. Everything is saved on this device.', icon: 'info' });
    return Promise.resolve(false);
  }
  if (account.signedIn) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    let close = null;
    const body = authForm({
      reason, compact: true,
      onDone: () => {
        done = true;
        resolve(true);
        close && close();
      },
    });
    close = modal({ title: 'Sign in', body, className: 'acct-modal', actions: [], onClose: () => !done && resolve(false) }).close;
  });
}

/* ------------------------------------------------------------------ signed-in pieces */

function setPasswordCard({ title = 'Change password', lead = '', after = null } = {}) {
  const pw = h('input.social-input#acct-new-password', { type: 'password', autocomplete: 'new-password', minlength: MIN_PASSWORD, maxlength: 72, placeholder: `At least ${MIN_PASSWORD} characters` });
  const again = h('input.social-input#acct-new-password2', { type: 'password', autocomplete: 'new-password', maxlength: 72 });
  const err = h('p.social-err', { role: 'alert' });
  const btn = h('button.btn.btn-secondary.btn-sm', { type: 'submit' }, icon('lock', { size: 14 }), 'Save password');
  return h('form.card.acct-card', {
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (pw.value.length < MIN_PASSWORD) return (err.textContent = `Use at least ${MIN_PASSWORD} characters.`), pw.focus();
      if (pw.value !== again.value) return (err.textContent = 'The two passwords don’t match.'), again.focus();
      btn.disabled = true;
      try {
        await account.updatePassword(pw.value);
        pw.value = again.value = '';
        toast({ msg: 'Password changed.', icon: 'check', kind: 'good' });
        after && after();
      } catch (e2) {
        err.textContent = e2.message;
      }
      btn.disabled = false;
    },
  },
  h('div.card-kicker', icon('lock', { size: 14 }), title),
  lead ? h('p.small.muted', lead) : null,
  field('acct-new-password', 'New password', pw),
  field('acct-new-password2', 'Type it again', again),
  err, h('div.social-form-actions', btn));
}

function syncCard() {
  const line = h('p.acct-sync-line');
  const paint = (st) => {
    const ok = st.state === 'idle' && st.at;
    line.replaceChildren(
      h(`span.acct-sync-dot.is-${st.state === 'error' ? 'bad' : st.state === 'syncing' ? 'busy' : ok ? 'good' : 'idle'}`),
      st.state === 'syncing' ? 'Saving to your account…'
        : st.state === 'error' ? `Couldn’t reach your account (${st.error || 'offline'}). It will retry.`
          : ok ? `Saved to your account ${timeAgo(st.at)}.` : 'Your progress is saved to your account as you play.');
  };
  paint(sync.status);
  const off = sync.on(paint);
  // The numbers follow the store, so they fill in when the account's progress arrives after signing in.
  const grid = h('div.social-stat-grid');
  const paintStats = () => {
    const st = store.getState();
    const got = st.achievements || {};
    const mastered = CONTINENTS.filter((c) => got[`master-${c.key}`]).length;
    grid.replaceChildren(
      stat('trophy', 'Achievements', `${ACHIEVEMENTS.filter((a) => got[a.id]).length} / ${ACHIEVEMENTS.length}`),
      stat('globe', 'Continents mastered', `${mastered} / ${CONTINENTS.length}`),
      stat('play', 'Quizzes played', fmt(st.stats.quizzes)));
  };
  paintStats();
  const offStore = store.on('change', paintStats);
  const card = h('section.card.acct-card',
    h('div.card-kicker', icon('refresh', { size: 14 }), 'Progress'),
    line,
    grid,
    h('div.acct-row',
      h('a.btn.btn-ghost.btn-sm', { href: '#/progress' }, icon('bar-chart', { size: 14 }), 'See progress'),
      h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: () => sync.pushNow() }, icon('refresh', { size: 14 }), 'Sync now')));
  return {
    el: card,
    destroy() {
      off();
      offStore();
    },
  };
}

const stat = (ic, label, value) => h('div.social-stat', h('span.social-stat-icon', icon(ic, { size: 16 })), h('b.social-stat-value', value), h('span.social-stat-label', label));

function blockedCard(blocked, rerender) {
  return h('section.card.social-blocked',
    h('div.card-kicker', icon('lock', { size: 14 }), 'Blocked players'),
    blocked.length
      ? h('ul.social-members', blocked.map((p) => h('li.social-member', avatarEl(p, { size: 'sm' }), h('span.social-member-name', p.name),
          h('button.btn.btn-ghost.btn-sm', {
            type: 'button',
            onclick: async () => {
              try {
                await backend.unblock(p.id);
                rerender();
              } catch (e) {
                showError(e, 'Could not unblock');
              }
            },
          }, 'Unblock'))))
      : h('p.small.muted', 'You have not blocked anyone.'));
}

/** Profile editor: name, avatar, colour, bio, home country, and (online) whether others see your progress. */
function profileForm(me, { onSaved }) {
  const draft = { name: me.name, avatar: me.avatar, color: me.color, bio: me.bio || '', country: me.country || '', showProgress: me.showProgress !== false };
  const preview = h('div.social-profile-preview');
  const paintPreview = () => {
    const c = draft.country ? geo.byId.get(draft.country) : null;
    preview.replaceChildren(
      avatarEl({ avatar: draft.avatar, color: draft.color }, { size: 'xl' }),
      h('div',
        h('b.social-profile-name', draft.name.trim() || 'Your name'),
        c ? h('p.small.acct-country', h('img.flag-xs', { src: flagUrl(c), alt: '' }), c.name) : null,
        h('p.small.muted', draft.bio.trim() || 'No bio yet.')));
  };
  paintPreview();
  const name = h('input.social-input#social-name', { type: 'text', maxlength: LIMITS.name, value: me.name, autocomplete: 'nickname' });
  const bio = h('textarea.social-input.social-textarea#social-bio', { rows: 2, maxlength: LIMITS.bio, placeholder: 'Favourite region, a country you want to visit…' });
  bio.value = draft.bio;
  const countries = [...geo.countries].sort((a, b) => a.name.localeCompare(b.name));
  const country = h('select.social-select#acct-country', { 'aria-describedby': 'acct-country-hint' },
    h('option', { value: '' }, 'Prefer not to say'),
    countries.map((c) => h('option', { value: c.id, selected: c.id === draft.country }, c.name)));
  const showProgress = h('input#acct-show-progress', { type: 'checkbox', checked: draft.showProgress });
  const err = h('p.social-err', { 'aria-live': 'polite' });
  name.addEventListener('input', () => { draft.name = name.value; paintPreview(); });
  bio.addEventListener('input', () => { draft.bio = bio.value; paintPreview(); });
  country.addEventListener('change', () => { draft.country = country.value; paintPreview(); });
  showProgress.addEventListener('change', () => (draft.showProgress = showProgress.checked));
  const save = h('button.btn.btn-primary', { type: 'submit' }, icon('check', { size: 16 }), 'Save profile');
  return h('form.card.social-profile-form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (!name.value.trim()) {
        err.textContent = 'Your display name cannot be empty.';
        name.setAttribute('aria-invalid', 'true');
        name.focus();
        return;
      }
      save.disabled = true;
      try {
        const saved = await backend.updateMe({ ...draft, country: draft.country || null });
        toast({ title: 'Profile saved', msg: `Looking good, ${saved.name}!`, icon: 'check', kind: 'good' });
        onSaved && onSaved(saved);
      } catch (e2) {
        showError(e2, 'Could not save');
      }
      save.disabled = false;
    },
  },
  h('h2.social-h2', 'Your profile'),
  preview,
  h('div.social-field', h('label.social-label', { for: 'social-name' }, 'Display name'), h('div.social-input-wrap', name, counterFor(name, LIMITS.name)), err),
  h('div.social-field', h('span.social-label', 'Avatar'), radioPicker({
    name: 'social-avatar', label: 'Avatar', options: AVATAR_EMOJI, value: draft.avatar, cls: 'is-emoji',
    render: { label: (x) => `Avatar ${x}`, face: (x) => h('span.social-picker-face', x) },
    onPick: (x) => { draft.avatar = x; paintPreview(); },
  })),
  h('div.social-field', h('span.social-label', 'Colour'), radioPicker({
    name: 'social-color', label: 'Avatar colour', options: AVATAR_COLORS, value: draft.color, cls: 'is-color',
    render: { label: (c) => `${c[0].toUpperCase()}${c.slice(1)}`, face: (c) => h(`span.social-swatch.hue-${c}`) },
    onPick: (c) => { draft.color = c; paintPreview(); },
  })),
  h('div.social-field', h('label.social-label', { for: 'acct-country' }, 'Home country ', h('span.muted', '(optional)')), country,
    h('p.tiny-text.muted#acct-country-hint', 'Shown as a flag next to your name.')),
  h('div.social-field', h('label.social-label', { for: 'social-bio' }, 'Bio ', h('span.muted', '(optional)')), bio, h('div.social-under', counterFor(bio, LIMITS.bio))),
  backend.isOnline ? h('label.acct-check', showProgress, h('span', h('b', 'Show my progress on my profile'), h('span.small.muted', 'Achievements and continents mastered, also in your groups’ leaderboards.'))) : null,
  h('div.social-form-actions', save));
}

/* ------------------------------------------------------------------ mount */

export async function mount(root, params, query = {}) {
  const page = h('div.page.acct-page');
  root.replaceChildren(page);
  const cleanups = [];
  let alive = true;

  async function render() {
    cleanups.splice(0).forEach((fn) => fn());
    if (!alive) return;

    /* ---------- local mode: the device profile */
    if (!account.available) {
      const me = await backend.getMe();
      const blocked = await backend.listBlocked();
      if (!alive) return;
      page.replaceChildren(
        h('header.acct-head', h('h1.social-title', 'Your profile'),
          h('p.muted', 'Saved on this device. Accounts (sign-in, groups and chat with other players) switch on when Borderline Curious connects to its server.')),
        h('div.social-profile', h('div.social-profile-main', profileForm(me, { onSaved: render })), h('div.social-profile-side', blockedCard(blocked, render))));
      return;
    }

    /* ---------- signed out */
    if (!account.signedIn) {
      page.replaceChildren(h('div.acct-solo', h('section.card.acct-auth-card',
        authForm({ mode: query.mode === 'signup' ? 'signup' : 'signin', onDone: () => (params.code ? joinInvite(params.code) : render()) })),
      h('ul.acct-perks',
        h('li', icon('refresh', { size: 16 }), 'Progress and achievements on every device'),
        h('li', icon('users', { size: 16 }), 'Groups with a chat and a leaderboard'),
        h('li', icon('book-open', { size: 16 }), 'Messages, comments and your quizzes online'))));
      return;
    }

    /* ---------- an invite link (#/join/<code>) */
    if (params.code) return joinInvite(params.code);

    /* ---------- signed in */
    const [me, blocked] = await Promise.all([backend.getMe(), backend.listBlocked()]);
    if (!alive) return;
    const sc = syncCard();
    cleanups.push(sc.destroy);
    const local = backend.localQuizzes();
    const uploadCard = local.length ? h('section.card.acct-card',
      h('div.card-kicker', icon('layers', { size: 14 }), 'Quizzes on this device'),
      h('p.small', `You made ${countLabel(local.length, 'quiz', 'quizzes')} here before signing in. Upload ${local.length === 1 ? 'it' : 'them'} to your account to share with everyone.`),
      h('button.btn.btn-secondary.btn-sm', {
        type: 'button',
        onclick: async (e) => {
          e.currentTarget.disabled = true;
          try {
            const n = await backend.uploadLocalQuizzes();
            toast({ msg: `${countLabel(n, 'quiz', 'quizzes')} uploaded.`, icon: 'check', kind: 'good' });
            render();
          } catch (err) {
            showError(err, 'Could not upload');
          }
        },
      }, icon('arrow-up', { size: 14 }), 'Upload to my account')) : null;

    const reset = query.reset === '1';
    const security = h('section.card.acct-card',
      h('div.card-kicker', icon('sliders', { size: 14 }), 'Account'),
      h('p.small', 'Signed in as ', h('b', account.user.email || 'you')),
      h('div.acct-row',
        h('a.btn.btn-ghost.btn-sm', { href: `#/social/people/${me.id}` }, icon('users', { size: 14 }), 'View my public profile'),
        h('button.btn.btn-secondary.btn-sm', {
          type: 'button',
          onclick: async () => {
            await sync.beforeSignOut();
            await account.signOut();
            toast({ msg: 'Signed out. Your progress is safe in your account.', icon: 'check' });
            navigate('#/');
          },
        }, icon('arrow-left', { size: 14 }), 'Sign out')),
      h('details.acct-danger',
        h('summary', 'Delete account'),
        h('p.small.muted', 'Removes your account, profile, synced progress, quizzes, comments and messages for good. This device keeps its own copy of your progress.'),
        h('button.btn.btn-danger.btn-sm', {
          type: 'button',
          onclick: async () => {
            const ok = await confirmDialog({ title: 'Delete your account?', message: 'This cannot be undone. Everything stored in your account is removed.', confirmLabel: 'Delete my account', danger: true });
            if (!ok) return;
            try {
              await account.deleteAccount();
              store.setProgressOwner(null);
              toast({ msg: 'Your account was deleted.', icon: 'check' });
              navigate('#/');
            } catch (e) {
              showError(e, 'Could not delete the account');
            }
          },
        }, icon('x', { size: 14 }), 'Delete my account')));

    page.replaceChildren(...[
      h('header.acct-head', avatarEl(me, { size: 'lg' }),
        h('div', h('h1.social-title', me.name), h('p.muted', account.user.email || ''))),
      reset ? setPasswordCard({ title: 'Set a new password', lead: 'You opened a password-reset link. Choose your new password.', after: () => navigate('#/account') }) : null,
      h('div.social-profile',
        h('div.social-profile-main', profileForm(me, { onSaved: render })),
        h('div.social-profile-side', sc.el, uploadCard, security, reset ? null : setPasswordCard(), blockedCard(blocked, render))),
    ].filter(Boolean));
  }

  async function joinInvite(code) {
    page.replaceChildren(h('div.acct-solo', h('section.card.acct-auth-card', notice('users', 'Joining the group…', 'One moment.'))));
    try {
      const g = await backend.joinWithCode(code);
      if (!g) throw new Error('That invite link does not work any more.');
      toast({ title: `Welcome to ${g.name}!`, msg: 'Say hello in the group chat.', icon: 'users', kind: 'good' });
      navigate(`#/social/groups/${g.id}`);
    } catch (e) {
      page.replaceChildren(h('div.acct-solo', h('section.card.acct-auth-card',
        notice('info', 'That invite didn’t work', e.message || 'Ask for a new link.', h('a.btn.btn-primary', { href: '#/social/groups' }, 'Your groups')))));
    }
  }

  // Re-render when someone signs in or out (not on the hourly token refresh, which would wipe half-typed forms).
  let shownFor = account.user?.id || null;
  const off = account.on('change', (u) => {
    if (!alive || (u?.id || null) === shownFor) return;
    shownFor = u?.id || null;
    render();
  });
  await render();
  return {
    destroy() {
      alive = false;
      off();
      cleanups.splice(0).forEach((fn) => fn());
    },
  };
}
