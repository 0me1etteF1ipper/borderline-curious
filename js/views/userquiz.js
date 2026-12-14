/**
 * View: quiz page. #/quiz/:id
 *   #/quiz/<id>              a user-made quiz: details, preview map, Play, Share, rating, comments
 *   #/quiz/s.<base64url>     a shared link: read-only page with Play and "Save to my quizzes" (no backend needed)
 *   #/quiz/builtin:<quizId>  discussion page for a built-in quiz (e.g. #/quiz/builtin:flags)
 *
 * Also exports the community UI pieces shared by the creator (create.js) and the social hub (social.js):
 * QUIZ_TYPES, playHash, timerSupported, avatarEl, timeEl, startClock, quizCard, commentThread, openShareDialog,
 * reportDialog, showError.
 *
 * All user text is rendered through h() (textContent), never innerHTML.
 */
import { h, fmtTime, pct } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo, flagUrl, regionOf, mapOptionsForRegion } from '../core/data.js';
import { WorldMap } from '../map/worldmap.js';
import * as store from '../core/store.js';
import { navigate } from '../core/router.js';
import { toast, modal, confirmDialog } from '../core/fx.js';
import { getQuiz, isPlayable, QUIZZES, SPECIAL_QUIZZES } from '../quiz/registry.js';
import { buildConfig } from './play.js';
import { openSetup } from './home.js';
import { backend, quizTarget, decodeShareCode, encodeShareCode, LIMITS, REPORT_REASONS } from '../community/backend.js';

/* ================================================================== shared helpers */

export const QUIZ_TYPES = {
  list: { label: 'Name them all', icon: 'keyboard', hue: 'teal', playId: 'identify', mode: 'type', blurb: 'Each country lights up on the map. Players type its name.' },
  find: { label: 'Find on the map', icon: 'crosshair', hue: 'blue', playId: 'find', mode: 'click', blurb: 'We name a country. Players click it on the map.' },
  flags: { label: 'Flags', icon: 'flag', hue: 'rose', playId: 'flags', mode: 'type', blurb: 'A flag appears. Players name the country.' },
  capitals: { label: 'Capitals', icon: 'landmark', hue: 'violet', playId: 'capitals', mode: 'type', blurb: 'Players name the capital of each country.' },
};
export const MODE_NAMES = { type: 'Typing', click: 'Click the map' }; // no multiple choice: answers are typed

/** The region every id shares, or 'world'. Frames the map and sets which neighbours are clickable. */
export function regionFor(ids) {
  const regions = new Set(ids.map((id) => geo.byId.get(id)?.region).filter(Boolean));
  return regions.size === 1 ? [...regions][0] : 'world';
}

/** Map framing for a set of ids: Pacific-centred when most of them are in Oceania. */
function mapRegionFor(ids) {
  const oceania = ids.filter((id) => geo.byId.get(id)?.region === 'oceania').length;
  return oceania * 2 >= ids.length ? 'oceania' : regionFor(ids);
}

/** Does the play route honour a custom timer for this quiz type? (Detected from the core's buildConfig.) */
export function timerSupported(type) {
  const t = QUIZ_TYPES[type];
  const quiz = t && getQuiz(t.playId);
  if (!quiz) return false;
  try {
    return buildConfig(quiz, { timed: '1', time: '60' }).timeLimit === 60;
  } catch {
    return false;
  }
}

/** Route that plays a user quiz with the existing engines (bests are kept per quiz through &cq=). */
export function playHash(quiz) {
  const t = QUIZ_TYPES[quiz.type];
  const p = new URLSearchParams();
  p.set('ids', quiz.ids.join(','));
  p.set('region', regionFor(quiz.ids));
  p.set('n', 'all');
  p.set('mode', t.mode);
  if (quiz.timer && timerSupported(quiz.type)) {
    p.set('timed', '1');
    p.set('time', String(quiz.timer));
  }
  p.set('cq', quiz.id);
  p.set('title', quiz.title);
  return `#/play/${t.playId}?${p}`;
}

/** Results recorded on this device for a user quiz: { best, plays }. */
export function localResults(quiz) {
  const playId = QUIZ_TYPES[quiz.type].playId;
  const region = `list:custom:${quiz.id}`;
  const prefix = `${playId}|${region}|`;
  const plays = Object.entries(store.getState().plays || {}).reduce((n, [k, v]) => (k.startsWith(prefix) ? n + v : n), 0);
  return { best: store.bestFor(playId, region), plays };
}

export const countLabel = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Avatar bubble (emoji on the profile colour). Decorative: the name is always shown next to it. */
export function avatarEl(profile, { size = 'md' } = {}) {
  const p = profile || { avatar: '❔', color: 'blue' };
  return h(`span.uq-avatar.uq-avatar-${size}.hue-${p.color || 'blue'}`, { 'aria-hidden': 'true' }, p.avatar || '❔');
}

export function timeAgo(ts, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60);
  if (hr < 24) return `${hr} h ago`;
  const d = Math.round(hr / 24);
  if (d === 1) return 'yesterday';
  if (d < 7) return `${d} days ago`;
  const date = new Date(ts);
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: date.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' });
}

/** <time> that startClock() keeps fresh ("2 min ago"). */
export function timeEl(ts) {
  const d = new Date(ts);
  return h('time.uq-time', { datetime: d.toISOString(), title: d.toLocaleString('en-GB'), dataset: { ts: String(ts) } }, timeAgo(ts));
}

/** Refresh every relative time under `root` once a minute. Returns a stop function for destroy(). */
export function startClock(root) {
  const t = setInterval(() => {
    const now = Date.now();
    for (const el of root.querySelectorAll('time.uq-time[data-ts]')) el.textContent = timeAgo(Number(el.dataset.ts), now);
  }, 60000);
  return () => clearInterval(t);
}

export function showError(e, title = 'Something went wrong') {
  // Online and signed out: offer to sign in instead of an error ("Sign in to comment.").
  if (e && e.code === 'auth') {
    import('./account.js').then((m) => m.signInDialog(e.message));
    return;
  }
  if (!(e && e.name === 'CommunityError')) console.error('[community]', e);
  toast({ title, msg: e && e.message ? e.message : 'Please try again.', icon: 'info', kind: 'bad' });
}

/** Character counter for an input/textarea ("12 / 80"), warning near the limit. */
export function counterFor(field, max) {
  const el = h('span.uq-counter', { 'aria-hidden': 'true' });
  const update = () => {
    const n = [...field.value].length;
    el.textContent = `${n} / ${max}`;
    el.classList.toggle('is-near', n >= max * 0.9);
  };
  field.addEventListener('input', update);
  update();
  return el;
}

/** Rating display: "4.5 ★ · 2 ratings" (a review score, not a game reward). */
export function ratingSummary(rating) {
  if (!rating || !rating.count) return h('span.uq-rating.is-empty', { title: 'No ratings yet' }, icon('star', { size: 14 }), 'Not rated yet');
  return h('span.uq-rating', { title: `Rated ${rating.avg.toFixed(1)} out of 5 by ${countLabel(rating.count, 'player')}` },
    icon('star', { size: 14 }), h('b', rating.avg.toFixed(1)), h('span.muted', `(${rating.count})`));
}

/* ------------------------------------------------------------------ share */

export function shareUrl(quiz, me = null) {
  const base = location.href.split('#')[0];
  return `${base}#/quiz/s.${encodeShareCode(quiz, me)}`;
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the selection-based copy */
  }
  const ta = h('textarea', { readonly: '', style: { position: 'fixed', top: '-1000px', opacity: '0' } });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

/** Modal with the self-contained share link, a Copy button and a short explanation. */
export async function openShareDialog(quiz) {
  const me = await backend.getMe();
  const url = shareUrl(quiz, me);
  const field = h('input.uq-share-input', { type: 'text', readonly: true, value: url, 'aria-label': 'Share link', onfocus: (e) => e.target.select() });
  const status = h('p.small.uq-share-status', { 'aria-live': 'polite' });
  const copy = async () => {
    const ok = await copyText(url);
    status.textContent = ok ? 'Link copied. Paste it anywhere to share.' : 'Select the link above and copy it.';
    status.classList.toggle('is-good', ok);
    if (!ok) {
      field.focus();
      field.select();
    }
  };
  const body = h('div.uq-share',
    h('p.muted', 'Anyone with this link can play ', h('b', quiz.title), '. The whole quiz lives inside the link, so it works without an account.'),
    h('div.uq-share-row', field, h('button.btn.btn-primary', { type: 'button', onclick: copy }, icon('link', { size: 16 }), 'Copy link')),
    status);
  modal({ title: 'Share your quiz', body, actions: [{ label: 'Done', kind: 'ghost' }] });
  setTimeout(() => {
    field.focus();
    field.select();
  }, 40);
}

/* ------------------------------------------------------------------ report */

export function reportDialog(kind, targetId, what = 'this') {
  let reason = REPORT_REASONS[0][0];
  const note = h('textarea.uq-textarea', { rows: 3, maxlength: LIMITS.reportNote, placeholder: 'Anything we should know? (optional)', 'aria-label': 'Report details' });
  const body = h('div.uq-report',
    h('p.muted', `Why are you reporting ${what}?`),
    h('div.uq-report-reasons', { role: 'radiogroup', 'aria-label': 'Reason' },
      REPORT_REASONS.map(([k, label], i) => h('label.uq-radio',
        h('input', { type: 'radio', name: 'uq-report', value: k, checked: i === 0, onchange: () => (reason = k) }),
        h('span', label)))),
    note);
  modal({
    title: 'Report',
    body,
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Send report', kind: 'primary', icon: 'flag',
        onClick: () => {
          backend.report({ kind, targetId, reason, note: note.value })
            .then((r) => toast({
              title: 'Thanks for flagging it',
              msg: r.delivered ? 'A moderator will take a look.' : 'Saved on this device. Reports reach moderators once Borderline Curious is connected to a community server.',
              icon: 'check', kind: 'good',
            }))
            .catch((e) => showError(e, 'Could not send the report'));
        },
      },
    ],
  });
}

/* ------------------------------------------------------------------ quiz card (lists) */

const flagStrip = (ids, max = 6) => h('div.uq-flagstrip', { 'aria-hidden': 'true' },
  ids.slice(0, max).map((id) => h('img.flag-xs', { src: flagUrl(id), alt: '', loading: 'lazy' })),
  ids.length > max ? h('span.uq-flagstrip-more', `+${ids.length - max}`) : null);

/** Card for a user quiz. `actions` = extra buttons/links shown in the footer. */
export function quizCard(quiz, { actions = [] } = {}) {
  const t = QUIZ_TYPES[quiz.type];
  const by = quiz.credit || quiz.author;
  return h('article.uq-card',
    h('div.uq-card-top',
      h(`div.hud-icon.uq-card-icon.hue-${t.hue}`, icon(t.icon, { size: 20 })),
      h('div.uq-card-heading',
        h('h3.uq-card-title', h('a', { href: `#/quiz/${quiz.id}` }, quiz.title)),
        h('div.uq-card-meta', avatarEl(by, { size: 'xs' }), h('span', by.name), h('span.uq-dot', '·'), timeEl(quiz.createdAt)))),
    quiz.description ? h('p.uq-card-desc', quiz.description) : null,
    h('div.uq-card-tags',
      h('span.chip', icon(t.icon, { size: 13 }), t.label),
      h('span.chip', icon('globe', { size: 13 }), countLabel(quiz.ids.length, 'country', 'countries')),
      quiz.timer ? h('span.chip', icon('clock', { size: 13 }), fmtTime(quiz.timer * 1000)) : null),
    flagStrip(quiz.ids),
    h('div.uq-card-foot',
      h('div.uq-card-stats',
        ratingSummary(quiz.rating),
        h('span.uq-stat', { title: 'Plays' }, icon('play', { size: 13 }), String(quiz.plays || 0)),
        h('span.uq-stat', { title: 'Comments' }, icon('users', { size: 13 }), String(quiz.commentCount || 0))),
      actions.length ? h('div.uq-card-actions', actions) : null));
}

/* ------------------------------------------------------------------ comments */

/** Comment box: avatar + textarea + counter + Post. Ctrl/⌘+Enter posts, Esc cancels (when onCancel given). */
function composer({ me, label, placeholder, submitLabel = 'Post', max = LIMITS.comment, onSubmit, onCancel = null, autofocus = false }) {
  const ta = h('textarea.uq-textarea', { rows: 2, maxlength: max, placeholder, 'aria-label': label });
  const btn = h('button.btn.btn-primary.btn-sm', { type: 'submit', disabled: true }, submitLabel);
  let busy = false;
  const sync = () => (btn.disabled = busy || !ta.value.trim());
  ta.addEventListener('input', sync);
  const form = h('form.uq-composer', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy || !ta.value.trim()) return;
      busy = true;
      sync();
      try {
        await onSubmit(ta.value);
        ta.value = '';
        ta.dispatchEvent(new Event('input'));
      } catch (err) {
        showError(err, 'Could not post');
      } finally {
        busy = false;
        sync();
      }
    },
  },
  avatarEl(me, { size: 'sm' }),
  h('div.uq-composer-main', ta,
    h('div.uq-composer-foot',
      h('span.tiny-text.muted.uq-composer-hint', 'Ctrl + Enter to post'),
      counterFor(ta, max),
      onCancel ? h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: onCancel }, 'Cancel') : null,
      btn)));
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      form.requestSubmit();
    } else if (e.key === 'Escape' && onCancel) {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  });
  if (autofocus) setTimeout(() => ta.focus(), 0);
  return { form, textarea: ta };
}

/**
 * Threaded comments (one reply level) for any target key. Returns { el, refresh, destroy }.
 * opts: { title, emptyText, placeholder, onCount(n), compact (no heading, tighter spacing for group posts) }
 */
export function commentThread(target, { title = 'Discussion', emptyText = 'No comments yet. Share a tip, a mnemonic or your best score!', placeholder = 'Add a comment…', onCount = null, compact = false } = {}) {
  let me = null;
  let alive = true;
  let replyTo = null; // comment id with an open reply box
  let lastNew = null; // id of the comment just posted (animated in)
  const live = h('div.sr-only', { role: 'status', 'aria-live': 'polite' });
  const count = h('span.badge');
  const list = h('ol.uq-comments', { 'aria-label': title });
  const top = h('div.uq-thread-composer');
  const el = h(`section.uq-thread${compact ? '.is-compact' : ''}`,
    compact ? null : h('div.uq-thread-head', h('h2.uq-h2', title), count),
    top, list, live);

  const announce = (msg) => {
    live.textContent = '';
    setTimeout(() => (live.textContent = msg), 30);
  };

  async function remove(c) {
    const ok = await confirmDialog({ title: 'Delete this comment?', message: c.replies && c.replies.length ? 'The replies stay visible under a "deleted" note.' : 'This cannot be undone.', confirmLabel: 'Delete', danger: true });
    if (!ok || !alive) return;
    try {
      await backend.deleteComment(c.id);
      announce('Comment deleted');
      await refresh();
    } catch (e) {
      showError(e, 'Could not delete');
    }
  }

  async function block(c) {
    const ok = await confirmDialog({ title: `Block ${c.author.name}?`, message: 'You will no longer see their quizzes, comments or messages. You can unblock them from your profile.', confirmLabel: 'Block', danger: true });
    if (!ok || !alive) return;
    try {
      await backend.block(c.authorId);
      announce(`${c.author.name} blocked`);
      await refresh();
    } catch (e) {
      showError(e, 'Could not block');
    }
  }

  function item(c, isReply) {
    const actions = [];
    if (!c.deleted && !isReply) {
      actions.push(h('button.uq-link-btn', {
        type: 'button', 'aria-expanded': String(replyTo === c.id),
        onclick: () => {
          replyTo = replyTo === c.id ? null : c.id;
          render(cache);
        },
      }, 'Reply'));
    }
    if (!c.deleted && c.isMine) actions.push(h('button.uq-link-btn.is-danger', { type: 'button', onclick: () => remove(c), 'aria-label': 'Delete your comment' }, icon('x', { size: 13 }), 'Delete'));
    if (!c.deleted && !c.isMine) {
      actions.push(h('button.uq-link-btn', { type: 'button', onclick: () => reportDialog('comment', c.id, 'this comment') }, icon('flag', { size: 13 }), 'Report'));
      actions.push(h('button.uq-link-btn', { type: 'button', onclick: () => block(c) }, icon('lock', { size: 13 }), 'Block'));
    }
    const li = h(`li.uq-comment${isReply ? '.is-reply' : ''}${c.id === lastNew ? '.is-new' : ''}`, { id: `cm-${c.id}` },
      avatarEl(c.deleted ? null : c.author, { size: isReply ? 'sm' : 'md' }),
      h('div.uq-comment-main',
        h('div.uq-comment-head',
          h('b.uq-comment-name', c.deleted ? 'Deleted comment' : c.author.name),
          !c.deleted && c.isMine ? h('span.uq-you', 'you') : null,
          timeEl(c.createdAt)),
        c.deleted ? h('p.uq-comment-body.is-deleted', 'This comment was deleted.') : h('p.uq-comment-body', c.body),
        actions.length ? h('div.uq-comment-actions', actions) : null,
        !isReply && c.replies.length ? h('ol.uq-replies', c.replies.map((r) => item(r, true))) : null,
        !isReply && replyTo === c.id
          ? composer({
              me, label: `Reply to ${c.author.name}`, placeholder: `Reply to ${c.author.name}…`, submitLabel: 'Reply', autofocus: true,
              onCancel: () => {
                replyTo = null;
                render(cache);
                const btn = document.querySelector(`#cm-${c.id} .uq-link-btn`);
                if (btn) btn.focus();
              },
              onSubmit: async (text) => {
                const r = await backend.addComment(target, text, { parentId: c.id });
                replyTo = null;
                lastNew = r.id;
                announce(`Reply posted: ${r.body}`);
                await refresh();
              },
            }).form
          : null));
    return li;
  }

  let cache = [];
  function render(comments) {
    cache = comments;
    const n = comments.reduce((a, c) => a + (c.deleted ? 0 : 1) + c.replies.length, 0);
    count.textContent = countLabel(n, 'comment');
    if (onCount) onCount(n);
    if (!comments.length) {
      list.replaceChildren(h('li.uq-thread-empty', icon('sparkles', { size: 20 }), h('span', emptyText)));
      return;
    }
    list.replaceChildren(...comments.map((c) => item(c, false)));
  }

  async function refresh() {
    const comments = await backend.listComments(target);
    if (alive) render(comments);
  }

  (async () => {
    me = await backend.getMe();
    if (!alive) return;
    const main = composer({
      me, label: 'Add a comment', placeholder,
      onSubmit: async (text) => {
        const c = await backend.addComment(target, text);
        lastNew = c.id;
        announce(`Comment posted: ${c.body}`);
        await refresh();
      },
    });
    top.replaceChildren(main.form);
    await refresh();
  })().catch((e) => showError(e, 'Could not load comments'));

  return {
    el,
    refresh,
    destroy() {
      alive = false;
    },
  };
}

/* ------------------------------------------------------------------ rating widget */

function ratingWidget(target, initial, onChange) {
  let rating = initial;
  const stars = h('div.uq-stars', { role: 'group', 'aria-label': 'Your rating, 1 to 5' });
  const summary = h('div.uq-rate-summary', { 'aria-live': 'polite' });
  const clearBtn = h('button.uq-link-btn', { type: 'button', onclick: () => set(0) }, 'Clear my rating');
  async function set(n) {
    try {
      rating = await backend.rate(target, n);
      paint();
      onChange && onChange(rating);
      if (n) toast({ msg: `Thanks! You rated this ${n} out of 5.`, icon: 'star', kind: 'good', timeout: 2200 });
    } catch (e) {
      showError(e, 'Could not save your rating');
    }
  }
  function paint() {
    stars.replaceChildren(...[1, 2, 3, 4, 5].map((n) => h(`button.uq-star${n <= rating.mine ? '.is-on' : ''}`, {
      type: 'button', 'aria-pressed': String(n === rating.mine), 'aria-label': `Rate ${n} out of 5`, title: `${n} out of 5`, onclick: () => set(n),
    }, icon('star', { size: 22 }))));
    summary.replaceChildren(h('span',
      rating.count ? h('span', h('b', rating.avg.toFixed(1)), ` average from ${countLabel(rating.count, 'rating')}`) : h('span.muted', 'No ratings yet. Be the first!'),
      rating.mine ? h('span.muted', ` · You gave ${rating.mine}`) : null));
    clearBtn.hidden = !rating.mine;
  }
  paint();
  return h('div.uq-rate', h('div.uq-rate-label', 'Rate this quiz'), stars, summary, clearBtn);
}

/* ================================================================== page */

const BUILTINS = [...QUIZZES, ...SPECIAL_QUIZZES];

function notFound(root, title, text) {
  root.replaceChildren(h('div.page.uq-page', h('div.empty-state',
    icon('compass', { size: 40 }),
    h('h2', title),
    h('p.muted', text),
    h('div.row.gap-2.wrap.center',
      h('a.btn.btn-primary', { href: '#/social' }, icon('users', { size: 16 }), 'Community quizzes'),
      h('a.btn.btn-ghost', { href: '#/create' }, icon('plus', { size: 16 }), 'Make a quiz')))));
}

function backLink() {
  return h('a.uq-back', { href: '#/social' }, icon('arrow-left', { size: 16 }), 'Community');
}

function previewMap(box, ids) {
  const region = mapRegionFor(ids);
  const map = new WorldMap(box, { ...mapOptionsForRegion(region), interactive: false, zoomable: false, controls: false, className: 'uq-preview-map' });
  map.setStates(Object.fromEntries(ids.map((id) => [id, 'selected'])));
  if (ids.length) map.fitIds(ids, { duration: 0, maxScale: 6 });
  return map;
}

function bestLine(best) {
  if (!best) return null;
  return h('span', h('b', `${best.score} / ${best.total}`), ` (${pct(best.score, best.total)}%)`, best.timeMs ? ` in ${fmtTime(best.timeMs)}` : '');
}

/** Hero + countries + map for a user quiz or a shared one. */
function quizBody(quiz, { shared, me, mapsOut, onDelete, onSave }) {
  const t = QUIZ_TYPES[quiz.type];
  const by = quiz.credit || quiz.author || null;
  const { best, plays } = localResults(quiz);
  const play = () => {
    if (!shared) backend.recordPlay(quiz.id).catch((e) => console.warn('[community] play not counted', e));
    navigate(playHash(quiz));
  };
  const actions = [
    h('button.btn.btn-primary.btn-lg.uq-play', { type: 'button', onclick: play }, icon('play', { size: 18 }), 'Play'),
    h('button.btn.btn-secondary', { type: 'button', onclick: () => openShareDialog(quiz) }, icon('link', { size: 16 }), 'Share link'),
  ];
  if (shared) actions.push(onSave);
  if (!shared && quiz.isMine) {
    actions.push(h('a.btn.btn-ghost', { href: `#/create/${quiz.id}` }, icon('sliders', { size: 16 }), 'Edit'));
    actions.push(h('button.btn.btn-ghost.uq-danger-ghost', { type: 'button', onclick: onDelete }, icon('x', { size: 16 }), 'Delete'));
  }
  if (!shared && !quiz.isMine) actions.push(h('button.btn.btn-ghost', { type: 'button', onclick: () => reportDialog('quiz', quiz.id, 'this quiz') }, icon('flag', { size: 16 }), 'Report'));

  const authorLine = by
    ? h('div.uq-author', avatarEl(by, { size: 'sm' }),
        h('span', shared ? 'Shared by ' : quiz.credit ? 'Based on a quiz by ' : 'By ', h('b', by.name), !shared && !quiz.credit && quiz.isMine ? ' (you)' : ''),
        quiz.createdAt ? h('span.uq-dot', '·') : null, quiz.createdAt ? timeEl(quiz.createdAt) : null)
    : h('div.uq-author.muted', 'Shared quiz');

  const mapBox = h('div.uq-mapbox');
  const hero = h('section.card.uq-hero',
    h('div.uq-hero-top',
      h(`div.hud-icon.uq-hero-icon.hue-${t.hue}`, icon(t.icon, { size: 24 })),
      h('div.uq-hero-text',
        h('div.card-kicker', shared ? 'Shared quiz' : 'Community quiz'),
        h('h1.uq-title', quiz.title),
        authorLine)),
    quiz.description ? h('p.uq-desc', quiz.description) : null,
    h('div.uq-tags',
      h('span.chip.chip-strong', icon(t.icon, { size: 14 }), t.label),
      h('span.chip', icon('globe', { size: 14 }), countLabel(quiz.ids.length, 'country', 'countries')),
      h('span.chip', icon(t.mode === 'type' ? 'keyboard' : 'crosshair', { size: 14 }), MODE_NAMES[t.mode]),
      quiz.timer ? h('span.chip', icon('clock', { size: 14 }), timerSupported(quiz.type) ? `${fmtTime(quiz.timer * 1000)} timer` : 'Untimed for now') : null),
    h('p.uq-blurb.muted.small', t.blurb),
    h('div.uq-actions', actions),
    h('dl.uq-stats',
      shared ? null : h('div', h('dt', 'Plays'), h('dd', String(quiz.plays || 0))),
      shared ? null : h('div', h('dt', 'Rating'), h('dd', ratingSummary(quiz.rating))),
      h('div', h('dt', 'Your best'), h('dd', best ? bestLine(best) : h('span.muted', 'Not played yet'))),
      plays ? h('div', h('dt', 'Your plays'), h('dd', String(plays))) : null));

  const answers = h('details.card.uq-answers',
    h('summary', icon('eye', { size: 16 }), h('span', `Show all ${quiz.ids.length} countries`), h('span.muted.small', 'spoilers')),
    h('ul.uq-answer-list', quiz.ids.map((id) => geo.byId.get(id)).sort((a, b) => a.name.localeCompare(b.name)).map((c) =>
      h('li', h('a.uq-answer', { href: `#/atlas/${c.id}` }, h('img.flag-xs', { src: flagUrl(c), alt: '' }), h('span', c.name), quiz.type === 'capitals' ? h('span.muted', c.capital) : null)))));

  const mapCard = h('section.card.uq-mapcard',
    h('div.card-kicker', icon('map', { size: 14 }), 'Where in the world'),
    mapBox,
    h('p.small.muted.uq-mapnote', `${regionOf(regionFor(quiz.ids)).label} · the highlighted countries are in this quiz.`));
  mapsOut.push(previewMap(mapBox, quiz.ids));
  return { hero, mapCard, answers };
}

export async function mount(root, params) {
  const id = String(params.id || '');
  const maps = [];
  const cleanups = [];
  const ctl = {
    destroy() {
      cleanups.splice(0).forEach((fn) => fn());
      maps.splice(0).forEach((m) => m.destroy());
    },
  };

  /* ---------- built-in quiz discussion */
  if (id.startsWith('builtin:')) {
    const q = BUILTINS.find((x) => x.id === id.slice(8));
    if (!q) {
      notFound(root, 'No such quiz', 'This discussion link points to a quiz we do not have.');
      return ctl;
    }
    const target = quizTarget(id);
    const rating = await backend.getRating(target);
    let best = null;
    let bestRegion = null;
    for (const [k, v] of Object.entries(store.getState().bests || {})) {
      const [qid, region] = k.split('|');
      if (qid === q.id && !region.startsWith('list:') && (!best || v.pct > best.pct)) {
        best = v;
        bestRegion = region;
      }
    }
    const playable = isPlayable(q.id);
    const playBtn = q.id === 'list'
      ? h('a.btn.btn-primary.btn-lg', { href: '#/community' }, icon('book-open', { size: 18 }), 'Browse the lists')
      : h('button.btn.btn-primary.btn-lg', { type: 'button', disabled: !playable, onclick: () => openSetup(q) }, icon('play', { size: 18 }), playable ? 'Play' : 'Coming soon');
    const thread = commentThread(target, { title: 'Discussion', emptyText: `No comments on ${q.title} yet. Share a tip or a trick that helped you remember!` });
    cleanups.push(() => thread.destroy());
    root.replaceChildren(h('div.page.uq-page',
      backLink(),
      h('div.uq-layout',
        h('div.uq-main',
          h('section.card.uq-hero',
            h('div.uq-hero-top',
              h(`div.hud-icon.uq-hero-icon.hue-${q.hue}`, icon(q.icon, { size: 24 })),
              h('div.uq-hero-text',
                h('div.card-kicker', 'Borderline Curious quiz'),
                h('h1.uq-title', q.title),
                h('div.uq-author.muted', 'Made by the Borderline Curious team'))),
            h('p.uq-desc', q.tagline),
            h('div.uq-actions', playBtn),
            h('dl.uq-stats',
              h('div', h('dt', 'Your plays'), h('dd', String(store.playsFor(q.id)))),
              h('div', h('dt', 'Rating'), h('dd', ratingSummary(rating))),
              h('div', h('dt', 'Your best'), h('dd', best ? h('span', bestLine(best), h('span.muted', ` · ${regionOf(bestRegion).label}`)) : h('span.muted', 'Not played yet'))))),
          h('div.card.uq-thread-card', thread.el)),
        h('aside.uq-side',
          h('section.card', ratingWidget(target, rating, (r) => {
            const old = root.querySelector('.uq-stats .uq-rating');
            if (old) old.replaceWith(ratingSummary(r));
          })),
          h('section.card.uq-tip', icon('lightbulb', { size: 18 }), h('p.small', 'Comments are a great place for memory tricks, like “the Baltics run Estonia, Latvia, Lithuania from north to south (E-L-L)”.'))))));
    cleanups.push(startClock(root));
    return ctl;
  }

  /* ---------- shared link (read-only) */
  if (id.startsWith('s.')) {
    const quiz = decodeShareCode(id.slice(2));
    if (!quiz) {
      notFound(root, 'This link looks broken', 'The quiz inside the link could not be read. Ask the person who shared it to copy the whole link again.');
      return ctl;
    }
    const me = await backend.getMe();
    const existing = await backend.findQuizLike(quiz);
    const saveSlot = h('span.uq-save-slot');
    const showSaved = (q) => saveSlot.replaceChildren(h('a.btn.btn-secondary', { href: `#/quiz/${q.id}` }, icon('check', { size: 16 }), 'In your quizzes'));
    if (existing) showSaved(existing);
    else {
      saveSlot.replaceChildren(h('button.btn.btn-gold', {
        type: 'button',
        onclick: async () => {
          try {
            const saved = await backend.saveSharedQuiz(quiz);
            showSaved(saved);
            toast({ title: 'Saved to your quizzes', msg: 'Find it any time under Community → My quizzes.', icon: 'check', kind: 'good' });
          } catch (e) {
            showError(e, 'Could not save');
          }
        },
      }, icon('plus', { size: 16 }), 'Save to my quizzes'));
    }
    const { hero, mapCard, answers } = quizBody(quiz, { shared: true, me, mapsOut: maps, onSave: saveSlot });
    root.replaceChildren(h('div.page.uq-page',
      backLink(),
      quiz.dropped ? h('div.uq-banner', icon('info', { size: 16 }), `${countLabel(quiz.dropped, 'country', 'countries')} in this link are not in Borderline Curious's atlas and were left out.`) : null,
      h('div.uq-layout',
        h('div.uq-main', hero, answers),
        h('aside.uq-side', mapCard,
          h('section.card.uq-offline',
            h('div.card-kicker', icon('users', { size: 14 }), 'Comments and ratings'),
            h('p.small.muted', backend.isOnline
              ? 'Save this quiz to rate it and join the discussion.'
              : 'Comments and ratings on shared quizzes go live when Borderline Curious is connected to a community server (see docs/COMMUNITY.md). Until then, save it and share it on with a link.'))))));
    cleanups.push(startClock(root));
    return ctl;
  }

  /* ---------- user quiz */
  const quiz = await backend.getQuiz(id);
  if (!quiz) {
    notFound(root, 'Quiz not found', 'It may have been deleted, or it was made on another device. Shared links (they start with #/quiz/s.) work everywhere.');
    return ctl;
  }
  const me = await backend.getMe();
  const target = quizTarget(quiz.id);
  const onDelete = async () => {
    const ok = await confirmDialog({ title: `Delete “${quiz.title}”?`, message: 'Its comments and ratings go too. Shared links keep working because the quiz lives inside them.', confirmLabel: 'Delete quiz', danger: true });
    if (!ok) return;
    try {
      await backend.deleteQuiz(quiz.id);
      toast({ msg: 'Quiz deleted.', icon: 'check', kind: 'good' });
      navigate('#/social/mine');
    } catch (e) {
      showError(e, 'Could not delete');
    }
  };
  const { hero, mapCard, answers } = quizBody(quiz, { shared: false, me, mapsOut: maps, onDelete });
  const thread = commentThread(target, { title: 'Comments' });
  cleanups.push(() => thread.destroy());
  root.replaceChildren(h('div.page.uq-page',
    backLink(),
    h('div.uq-layout',
      h('div.uq-main', hero, answers, h('div.card.uq-thread-card', thread.el)),
      h('aside.uq-side',
        h('section.card', ratingWidget(target, quiz.rating, (r) => {
          const dd = hero.querySelector('.uq-stats .uq-rating');
          if (dd) dd.replaceWith(ratingSummary(r));
        })),
        mapCard))));
  cleanups.push(startClock(root));
  return ctl;
}
