/**
 * View: social hub. #/social · #/social/:tab · #/social/:tab/:id
 *   discover   newest / top-rated / most-played user quizzes, search, discussions of the built-in quizzes
 *   mine       your quizzes: play, edit, share, delete, create
 *   groups     your groups (unread badges), public groups to join, join with an invite code;
 *              #/social/groups/:id = group page: a live group chat, a leaderboard of members' achievements,
 *              shared quizzes, the invite link
 *   messages   conversations + thread (#/social/messages/:id), live, unread badges
 *   people     find players; #/social/people/:id = a player's public profile (achievements, quizzes, message)
 * Your own profile and account live on #/account (js/views/account.js); #/social/profile redirects there.
 *
 * Everything goes through the async community backend (js/community/backend.js): online (accounts, other players)
 * when a server is configured, otherwise on this device, where anything that needs other people shows an honest
 * empty state. Online and signed out, browsing works and the rest offers to sign in. Chats are polled (a few
 * seconds) while open and visible.
 */
import { h, fmt } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo, flagUrl } from '../core/data.js';
import { ACHIEVEMENTS, CONTINENTS, TIER_COLORS } from '../core/achievements.js';
import { publicSummary } from '../core/sync.js';
import { navigate } from '../core/router.js';
import { toast, modal, confirmDialog } from '../core/fx.js';
import { QUIZZES, SPECIAL_QUIZZES, isPlayable } from '../quiz/registry.js';
import { backend, LIMITS, GROUP_EMOJI, quizTarget } from '../community/backend.js';
import {
  avatarEl, timeEl, startClock, quizCard, openShareDialog, reportDialog, showError, counterFor,
  countLabel, playHash, QUIZ_TYPES, copyText,
} from './userquiz.js';
import { radioPicker, signInDialog } from './account.js';

const TABS = [
  { key: 'discover', label: 'Discover', icon: 'compass' },
  { key: 'mine', label: 'My quizzes', icon: 'layers' },
  { key: 'groups', label: 'Groups', icon: 'users' },
  { key: 'messages', label: 'Messages', icon: 'book-open' },
  { key: 'people', label: 'People', icon: 'globe' },
];

const OFFLINE_DM = 'Messages go live when Borderline Curious is connected to its community server. Until then, share quizzes with a link.';
const CHAT_POLL_MS = 3500;
const needsSignIn = () => backend.isOnline && !backend.signedIn;

/** Online and signed out: what this tab needs an account for, with a sign-in button. */
function signInState(ic, title, text) {
  return emptyState(ic, title, text,
    h('button.btn.btn-primary', { type: 'button', onclick: () => signInDialog() }, icon('check', { size: 16 }), 'Sign in'),
    h('a.btn.btn-ghost', { href: '#/account?mode=signup' }, 'Create an account'));
}

const flagFor = (id) => {
  const c = id ? geo.byId.get(id) : null;
  return c ? h('img.flag-xs.social-flag', { src: flagUrl(c), alt: c.name, title: c.name }) : null;
};

/** "12 achievements · 2 continents" from a public summary (null when the player hides it). */
function summaryLine(sum) {
  if (!sum || sum.achievements == null) return null;
  const m = (sum.mastered || []).length;
  return `${countLabel(sum.achievements, 'achievement')}${m ? ` · ${countLabel(m, 'continent')} mastered` : ''}`;
}

/* ------------------------------------------------------------------ small pieces */

function emptyState(ic, title, text, ...actions) {
  return h('div.social-empty',
    h('div.social-empty-art', { 'aria-hidden': 'true' }, h('span.social-empty-ring'), icon(ic, { size: 30 })),
    h('h2', title),
    h('p.muted', text),
    actions.length ? h('div.social-empty-actions', actions) : null);
}

function playQuiz(quiz) {
  backend.recordPlay(quiz.id).catch((e) => console.warn('[community] play not counted', e));
  navigate(playHash(quiz));
}

async function deleteQuiz(quiz, after) {
  const ok = await confirmDialog({ title: `Delete “${quiz.title}”?`, message: 'Its comments and ratings go too. Links you already shared keep working.', confirmLabel: 'Delete quiz', danger: true });
  if (!ok) return;
  try {
    await backend.deleteQuiz(quiz.id);
    toast({ msg: 'Quiz deleted.', icon: 'check', kind: 'good' });
    after();
  } catch (e) {
    showError(e, 'Could not delete');
  }
}

/* ------------------------------------------------------------------ discover */

async function renderDiscover(panel, ctx) {
  let sort = 'new';
  let query = '';
  const listBox = h('div.social-grid', { 'aria-live': 'polite', 'aria-busy': 'false' });
  const search = h('input.social-search-input', { type: 'search', placeholder: 'Search quizzes, authors or countries…', 'aria-label': 'Search community quizzes', autocomplete: 'off' });
  const sortSeg = h('div.segmented', { role: 'group', 'aria-label': 'Sort quizzes' });
  const SORTS = [['new', 'Newest', 'clock'], ['top', 'Top rated', 'star'], ['plays', 'Popular', 'flame']];
  const paintSort = () => sortSeg.replaceChildren(...SORTS.map(([k, label, ic]) => h(`button.seg${k === sort ? '.active' : ''}`, {
    type: 'button', 'aria-pressed': String(k === sort),
    onclick: () => {
      sort = k;
      paintSort();
      load();
    },
  }, icon(ic, { size: 14 }), label)));
  paintSort();

  let seq = 0;
  async function load() {
    const my = ++seq;
    const list = await backend.listQuizzes({ sort, query });
    if (my !== seq || !ctx.alive) return;
    if (!list.length) {
      listBox.replaceChildren(query
        ? emptyState('search', `No quizzes match “${query.trim()}”`, 'Try a country name, a continent or fewer words.')
        : emptyState('users', 'No community quizzes yet',
            backend.isOnline ? 'Be the first to publish one!' : 'Quizzes you make or save from a link show up here. When Borderline Curious connects to its community server, everyone’s quizzes will too.',
            h('a.btn.btn-primary', { href: '#/create' }, icon('plus', { size: 16 }), 'Make the first one')));
      return;
    }
    listBox.replaceChildren(...list.map((q) => quizCard(q, {
      actions: [h('button.btn.btn-primary.btn-sm', { type: 'button', onclick: () => playQuiz(q) }, icon('play', { size: 14 }), 'Play')],
    })));
  }
  let debounce = null;
  search.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      query = search.value;
      load();
    }, 180);
  });
  ctx.cleanups.push(() => clearTimeout(debounce));

  const classics = [...QUIZZES, ...SPECIAL_QUIZZES].filter((q) => isPlayable(q.id) && q.id !== 'review');
  const byTarget = await backend.countCommentsMany(classics.map((q) => quizTarget(`builtin:${q.id}`))).catch(() => ({}));
  const counts = classics.map((q) => byTarget[quizTarget(`builtin:${q.id}`)] || 0);
  panel.replaceChildren(
    h('div.social-toolbar',
      h('label.social-search', icon('search', { size: 17 }), search),
      sortSeg),
    listBox,
    h('section.social-classics',
      h('h2.social-h2', icon('lightbulb', { size: 18 }), 'Talk about the classics'),
      h('p.muted.small', 'Every Borderline Curious quiz has its own discussion. Swap memory tricks and tips.'),
      h('div.social-classics-list', classics.map((q, i) => h('a.social-classic', { href: `#/quiz/builtin:${q.id}` },
        h(`span.hud-icon.social-classic-icon.hue-${q.hue}`, icon(q.icon, { size: 16 })),
        h('span.social-classic-name', q.title),
        h('span.social-classic-n', { 'aria-label': countLabel(counts[i], 'comment') }, icon('users', { size: 12 }), String(counts[i])))))));
  await load();
}

/* ------------------------------------------------------------------ my quizzes */

async function renderMine(panel, ctx) {
  if (needsSignIn()) {
    panel.replaceChildren(signInState('layers', 'Your quizzes live in your account', 'Sign in to make quizzes, keep them on every device and share them with everyone.'));
    return;
  }
  const me = ctx.me;
  const list = await backend.listQuizzes({ authorId: me.id, sort: 'new', limit: 500 });
  if (!ctx.alive) return;
  const head = h('div.social-section-head',
    h('div', h('h2.social-h2', 'My quizzes'), h('p.muted.small', list.length ? `${countLabel(list.length, 'quiz', 'quizzes')} ${backend.isOnline ? 'in your account' : 'on this device'}.` : 'Quizzes you make live here.')),
    h('a.btn.btn-primary', { href: '#/create' }, icon('plus', { size: 16 }), 'New quiz'));
  if (!list.length) {
    panel.replaceChildren(head, emptyState('sparkles', 'Make your first quiz',
      'Pick any countries: the Balkans, island nations, places you have visited. Then play it or share the link.',
      h('a.btn.btn-primary', { href: '#/create' }, icon('plus', { size: 16 }), 'Create a quiz'),
      h('a.btn.btn-ghost', { href: '#/social/discover' }, 'Browse quizzes')));
    return;
  }
  const rerender = () => ctx.rerender();
  panel.replaceChildren(head, h('div.social-grid', list.map((q) => quizCard(q, {
    actions: [
      h('button.btn.btn-primary.btn-sm', { type: 'button', onclick: () => playQuiz(q) }, icon('play', { size: 14 }), 'Play'),
      h('a.btn.btn-ghost.btn-sm.btn-icon', { href: `#/create/${q.id}`, 'aria-label': `Edit ${q.title}`, title: 'Edit' }, icon('sliders', { size: 15 })),
      h('button.btn.btn-ghost.btn-sm.btn-icon', { type: 'button', 'aria-label': `Share ${q.title}`, title: 'Share link', onclick: () => openShareDialog(q) }, icon('link', { size: 15 })),
      h('button.btn.btn-ghost.btn-sm.btn-icon.social-danger', { type: 'button', 'aria-label': `Delete ${q.title}`, title: 'Delete', onclick: () => deleteQuiz(q, rerender) }, icon('x', { size: 15 })),
    ],
  }))));
}

/* ------------------------------------------------------------------ groups */

function groupDialog(existing = null) {
  return new Promise((resolve) => {
    let emoji = existing ? existing.emoji : GROUP_EMOJI[0];
    let visibility = existing ? existing.visibility || 'private' : 'private';
    const name = h('input.social-input#social-group-name', { type: 'text', maxlength: LIMITS.groupName, placeholder: 'e.g. Year 9 Geography', value: existing ? existing.name : '', autocomplete: 'off' });
    const desc = h('textarea.social-input.social-textarea#social-group-desc', { rows: 3, maxlength: LIMITS.groupDescription, placeholder: 'What is the group for? (optional)' });
    desc.value = existing ? existing.description : '';
    const err = h('p.social-err', { 'aria-live': 'polite' });
    const who = backend.isOnline ? h('div.social-field', h('span.social-label', 'Who can join?'),
      radioPicker({
        name: 'social-group-vis', label: 'Who can join', options: ['private', 'public'], value: visibility, cls: 'is-choice',
        render: {
          label: (v) => (v === 'public' ? 'Anyone: listed in public groups' : 'Only people with the invite link'),
          face: (v) => h('span.social-choice', icon(v === 'public' ? 'globe' : 'lock', { size: 15 }), v === 'public' ? 'Anyone (listed publicly)' : 'Invite link only'),
        },
        onPick: (v) => (visibility = v),
      })) : null;
    const body = h('div.social-form',
      h('div.social-field', h('label.social-label', { for: 'social-group-name' }, 'Name'), h('div.social-input-wrap', name, counterFor(name, LIMITS.groupName)), err),
      h('div.social-field', h('span.social-label', 'Icon'),
        radioPicker({
          name: 'social-group-emoji', label: 'Group icon', options: GROUP_EMOJI, value: emoji, cls: 'is-emoji',
          render: { label: (e) => `Icon ${e}`, face: (e) => h('span.social-picker-face', e) },
          onPick: (e) => (emoji = e),
        })),
      who,
      h('div.social-field', h('label.social-label', { for: 'social-group-desc' }, 'Description ', h('span.muted', '(optional)')), desc, h('div.social-under', counterFor(desc, LIMITS.groupDescription))));
    let done = false;
    modal({
      title: existing ? 'Edit group' : 'Start a group',
      body,
      actions: [
        { label: 'Cancel', kind: 'ghost' },
        {
          label: existing ? 'Save changes' : 'Create group', kind: 'primary', icon: 'check',
          onClick: () => {
            if (!name.value.trim()) {
              err.textContent = 'Give your group a name.';
              name.setAttribute('aria-invalid', 'true');
              name.focus();
              return false;
            }
            done = true;
            resolve({ name: name.value, emoji, description: desc.value, visibility });
            return true;
          },
        },
      ],
      onClose: () => {
        if (!done) resolve(null);
      },
    });
    setTimeout(() => name.focus(), 40);
  });
}

async function createGroupFlow() {
  if (needsSignIn() && !(await signInDialog('Sign in to start a group.'))) return;
  const input = await groupDialog();
  if (!input) return;
  try {
    const g = await backend.createGroup(input);
    toast({ title: 'Group created', msg: `${g.emoji} ${g.name} is ready. Invite your friends and say hello!`, icon: 'users', kind: 'good' });
    navigate(`#/social/groups/${g.id}`);
  } catch (e) {
    showError(e, 'Could not create the group');
  }
}

/** The code from an invite link or a pasted code. */
const inviteCode = (text) => {
  const m = String(text).trim().match(/(?:join\/)?([0-9a-f]{8,32})\s*$/i);
  return m ? m[1].toLowerCase() : null;
};

function groupCard(g, extra = null) {
  return h('a.social-group-card', { href: `#/social/groups/${g.id}` },
    h('span.social-group-emoji', { 'aria-hidden': 'true' }, g.emoji),
    h('span.social-group-body',
      h('b.social-group-name', g.name),
      g.description ? h('span.social-group-desc', g.description) : null,
      h('span.social-group-meta', icon('users', { size: 13 }), countLabel(g.memberCount, 'member'), h('span.uq-dot', '·'),
        countLabel(g.postCount, 'message'), g.role === 'owner' ? h('span.uq-you', 'owner') : null,
        backend.isOnline && g.visibility === 'public' ? h('span.uq-you', 'public') : null)),
    g.unread ? h('span.social-badge.is-hot', { 'aria-label': countLabel(g.unread, 'unread message') }, String(g.unread)) : null,
    extra || icon('chevron-right', { size: 18 }));
}

async function renderGroups(panel, ctx) {
  const head = h('div.social-section-head',
    h('div', h('h2.social-h2', 'Groups'), h('p.muted.small', 'For a class, a family or friends: a group chat, a leaderboard and shared quizzes.')),
    h('button.btn.btn-primary', { type: 'button', onclick: createGroupFlow }, icon('plus', { size: 16 }), 'New group'));
  if (needsSignIn()) {
    const publicGroups = await backend.listGroups({ mine: false }).catch(() => []);
    if (!ctx.alive) return;
    panel.replaceChildren(...[head, signInState('users', 'Sign in to join groups', 'Chat with your class or friends, compare achievements and share quizzes.'),
      publicGroups.length ? h('section.social-discover-groups', h('h3.social-h3', 'Public groups'), h('div.social-groups', publicGroups.map((g) => groupCard(g)))) : null].filter(Boolean));
    return;
  }
  const [groups, publicGroups] = await Promise.all([
    backend.listGroups({ mine: true }),
    backend.isOnline ? backend.listGroups({ mine: false }).catch(() => []) : Promise.resolve([]),
  ]);
  if (!ctx.alive) return;

  /* join with an invite link or code */
  const codeInput = h('input.social-input#social-invite', { type: 'text', placeholder: 'Paste an invite link or code', autocomplete: 'off', 'aria-label': 'Invite link or code' });
  const joinForm = backend.isOnline ? h('form.card.social-joinform', {
    onsubmit: async (e) => {
      e.preventDefault();
      const code = inviteCode(codeInput.value);
      if (!code) return showError({ message: 'That doesn’t look like an invite link.' }, 'Could not join');
      try {
        const g = await backend.joinWithCode(code);
        toast({ title: `Welcome to ${g.name}!`, msg: 'Say hello in the group chat.', icon: 'users', kind: 'good' });
        navigate(`#/social/groups/${g.id}`);
      } catch (err) {
        showError(err, 'Could not join');
      }
    },
  }, h('label.social-label', { for: 'social-invite' }, icon('link', { size: 14 }), 'Got an invite?'), h('div.social-joinrow', codeInput, h('button.btn.btn-secondary.btn-sm', { type: 'submit' }, 'Join'))) : null;

  const note = backend.isOnline ? null : h('div.social-note', icon('info', { size: 16 }),
    h('p.small', 'Inviting friends and joining other people’s groups needs the community server. Your groups live on this device for now.'));
  const mineIds = new Set(groups.map((g) => g.id));
  const others = publicGroups.filter((g) => !mineIds.has(g.id));
  const discover = others.length ? h('section.social-discover-groups',
    h('h3.social-h3', 'Public groups'),
    h('div.social-groups', others.map((g) => groupCard(g)))) : null;

  if (!groups.length) {
    panel.replaceChildren(head, emptyState('users', 'No groups yet', 'Start one for your class or study buddies, or join one with an invite link.',
      h('button.btn.btn-primary', { type: 'button', onclick: createGroupFlow }, icon('plus', { size: 16 }), 'Start a group')),
    ...[joinForm, discover, note].filter(Boolean));
    return;
  }
  panel.replaceChildren(head, h('div.social-groups', groups.map((g) => groupCard(g))), ...[joinForm, discover, note].filter(Boolean));
}

/* ---------- one group: chat + leaderboard + shared quizzes */

function chatItem(m, group, onDelete) {
  const canDelete = m.isMine || group.role === 'owner';
  return h(`li.social-chatmsg${m.isMine ? '.is-mine' : ''}`, { dataset: { id: m.id } },
    m.isMine ? null : h('a.social-chat-av', { href: backend.isOnline ? `#/social/people/${m.authorId}` : '#/account', 'aria-label': m.author.name }, avatarEl(m.author, { size: 'sm' })),
    h('div.social-chatbubble',
      m.isMine ? null : h('b.social-chat-name', m.author.name),
      h('p.social-msg-body', m.body),
      h('div.social-chat-foot', timeEl(m.createdAt),
        canDelete ? h('button.uq-link-btn.social-chat-del', { type: 'button', 'aria-label': 'Delete message', title: 'Delete', onclick: () => onDelete(m) }, icon('x', { size: 12 })) : null,
        !m.isMine && backend.isOnline ? h('button.uq-link-btn.social-chat-del', { type: 'button', 'aria-label': 'Report message', title: 'Report', onclick: () => reportDialog('message', m.id, 'this message') }, icon('flag', { size: 12 })) : null)));
}

/** Members ranked by achievements (their public summary; "—" when they keep it private). */
function leaderboard(members) {
  const withSum = members.map((m) => ({ ...m, summary: m.isMe && !backend.isOnline ? publicSummary() : m.summary || {} }));
  withSum.sort((a, b) => (b.summary.achievements ?? -1) - (a.summary.achievements ?? -1) || (b.summary.mastered?.length || 0) - (a.summary.mastered?.length || 0) || a.joinedAt - b.joinedAt);
  return h('ol.social-board', withSum.map((m, i) => {
    const sum = m.summary;
    const has = sum.achievements != null;
    return h(`li.social-board-row${m.isMe ? '.is-me' : ''}`,
      h('span.social-board-rank', has ? String(i + 1) : '·'),
      avatarEl(m, { size: 'sm' }),
      h('span.social-board-name',
        backend.isOnline ? h('a', { href: `#/social/people/${m.id}` }, m.name) : h('span', m.name),
        flagFor(m.country), m.isMe ? h('span.uq-you', 'you') : null, m.role === 'owner' ? h('span.uq-you', 'owner') : null,
        has && sum.mastered?.length ? h('span.social-board-sub', `${countLabel(sum.mastered.length, 'continent')} mastered`) : null),
      h('span.social-board-score', { title: has ? `${sum.achievements} of ${sum.total || ACHIEVEMENTS.length} achievements` : 'Keeps their progress private' },
        has ? [icon('trophy', { size: 13 }), String(sum.achievements)] : '—'));
  }));
}

async function renderGroup(panel, ctx, id) {
  const group = await backend.getGroup(id);
  if (!ctx.alive) return;
  if (!group) {
    panel.replaceChildren(emptyState('users', 'Group not found', backend.isOnline ? 'It may have been deleted, or it is private: open its invite link to join.' : 'It may have been deleted, or it lives on another device.',
      h('a.btn.btn-primary', { href: '#/social/groups' }, 'All groups')));
    return;
  }
  const canRead = group.isMember;
  const [members, quizzes, mine, history] = await Promise.all([
    backend.listMembers(id),
    canRead ? backend.listGroupQuizzes(id) : Promise.resolve([]),
    canRead && backend.signedIn ? backend.listQuizzes({ authorId: ctx.me.id, limit: 500 }) : Promise.resolve([]),
    canRead ? backend.listChat(id) : Promise.resolve([]),
  ]);
  if (!ctx.alive) return;
  const refresh = () => ctx.rerender();

  /* ---------- header */
  const headActions = [];
  if (group.isMember && backend.isOnline) {
    headActions.push(h('button.btn.btn-secondary.btn-sm', {
      type: 'button',
      onclick: async () => {
        try {
          const code = await backend.groupInviteCode(id);
          if (!code) throw new Error('No invite link for this group.');
          const url = `${location.origin}${location.pathname}#/join/${code}`;
          const ok = await copyText(url);
          toast({ title: ok ? 'Invite link copied' : 'Invite link', msg: ok ? 'Send it to anyone you want in the group.' : url, icon: 'link', kind: 'good', timeout: 6000 });
        } catch (e) {
          showError(e, 'Could not get the invite link');
        }
      },
    }, icon('link', { size: 14 }), 'Invite'));
  }
  if (group.role === 'owner') {
    headActions.push(h('button.btn.btn-ghost.btn-sm', {
      type: 'button',
      onclick: async () => {
        const input = await groupDialog(group);
        if (!input) return;
        try {
          await backend.updateGroup(id, input);
          refresh();
        } catch (e) {
          showError(e, 'Could not save');
        }
      },
    }, icon('sliders', { size: 14 }), 'Edit'));
  }
  if (group.isMember) {
    const only = group.memberCount <= 1;
    headActions.push(h('button.btn.btn-ghost.btn-sm.social-danger', {
      type: 'button',
      onclick: async () => {
        const ok = await confirmDialog({
          title: only ? `Delete ${group.name}?` : `Leave ${group.name}?`,
          message: only ? 'You are the only member, so the group and its chat are removed.' : group.role === 'owner' ? 'Ownership passes to the longest-standing member.' : 'You can rejoin later.',
          confirmLabel: only ? 'Delete group' : 'Leave', danger: true,
        });
        if (!ok) return;
        try {
          await backend.leaveGroup(id);
          toast({ msg: only ? 'Group deleted.' : `You left ${group.name}.`, icon: 'check', kind: 'good' });
          navigate('#/social/groups');
        } catch (e) {
          showError(e, 'Could not leave');
        }
      },
    }, icon(only ? 'x' : 'arrow-left', { size: 14 }), only ? 'Delete group' : 'Leave'));
  } else {
    headActions.push(h('button.btn.btn-primary.btn-sm', {
      type: 'button',
      onclick: async () => {
        try {
          await backend.joinGroup(id);
          toast({ title: `Welcome to ${group.name}!`, msg: 'Say hello in the group chat.', icon: 'users', kind: 'good' });
          refresh();
        } catch (e) {
          showError(e, 'Could not join');
        }
      },
    }, icon('plus', { size: 14 }), 'Join'));
  }
  if (backend.isOnline && group.role !== 'owner') {
    headActions.push(h('button.btn.btn-ghost.btn-sm.btn-icon', { type: 'button', 'aria-label': 'Report this group', title: 'Report', onclick: () => reportDialog('group', id, group.name) }, icon('flag', { size: 14 })));
  }

  /* ---------- chat */
  let chatBlock;
  if (!canRead) {
    chatBlock = h('section.card.social-chat.is-locked', emptyState('lock', 'Join to see the chat', `Members of ${group.name} chat here, compare achievements and share quizzes.`));
  } else {
    const log = h('ol.social-chatlog', { 'aria-label': `${group.name} chat`, 'aria-live': 'polite' });
    const seen = new Set();
    let lastTs = 0;
    const empty = h('li.social-chat-empty', h('p.muted', 'No messages yet. Say hello, set a weekly challenge, or share a quiz for everyone to try.'));
    const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const onDelete = async (m) => {
      if (!(await confirmDialog({ title: 'Delete this message?', message: 'It disappears for everyone.', confirmLabel: 'Delete', danger: true }))) return;
      try {
        await backend.deleteChat(m.id);
        log.querySelector(`[data-id="${m.id}"]`)?.remove();
        seen.delete(m.id);
        if (!log.querySelector('.social-chatmsg')) log.replaceChildren(empty);
      } catch (e) {
        showError(e, 'Could not delete');
      }
    };
    const add = (msgs, { scroll = false } = {}) => {
      const fresh = msgs.filter((m) => !seen.has(m.id));
      if (!fresh.length) return;
      const stick = scroll || nearBottom();
      empty.remove();
      for (const m of fresh) {
        seen.add(m.id);
        lastTs = Math.max(lastTs, m.createdAt);
        log.append(chatItem(m, group, onDelete));
      }
      if (stick) log.scrollTop = log.scrollHeight;
    };
    if (history.length) add(history, { scroll: true });
    else log.append(empty);
    if (lastTs) backend.markGroupRead(id, lastTs).catch(() => {});

    const box = h('textarea.social-input.social-textarea', { rows: 1, maxlength: LIMITS.post, placeholder: `Message ${group.name}…`, 'aria-label': `Message ${group.name}` });
    const send = h('button.btn.btn-primary.btn-sm', { type: 'submit', disabled: true }, icon('arrow-up', { size: 14 }), 'Send');
    box.addEventListener('input', () => {
      send.disabled = !box.value.trim();
      box.style.height = 'auto';
      box.style.height = `${Math.min(140, box.scrollHeight)}px`;
    });
    const form = h('form.social-chatform', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (!box.value.trim()) return;
        send.disabled = true;
        try {
          const m = await backend.sendChat(id, box.value);
          box.value = '';
          box.style.height = 'auto';
          add([m], { scroll: true });
          backend.markGroupRead(id, m.createdAt).catch(() => {});
        } catch (err) {
          showError(err, 'Could not send');
        }
        send.disabled = !box.value.trim();
        box.focus();
      },
    }, box, send);
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
    chatBlock = h('section.card.social-chat',
      h('div.card-kicker', icon('book-open', { size: 14 }), 'Group chat', backend.isOnline ? h('span.social-live', h('i'), 'live') : null),
      log, form,
      h('p.tiny-text.muted', 'Enter to send · Shift + Enter for a new line'));
    setTimeout(() => (log.scrollTop = log.scrollHeight), 0);

    // New messages from the others, while the chat is open and the tab is visible.
    if (backend.isOnline) {
      let polling = false;
      const timer = setInterval(async () => {
        if (polling || document.visibilityState !== 'visible' || !ctx.alive) return;
        polling = true;
        try {
          const fresh = await backend.listChat(id, { after: lastTs });
          if (fresh.length && ctx.alive) {
            add(fresh);
            backend.markGroupRead(id, lastTs).catch(() => {});
          }
        } catch (e) {
          console.warn('[community] chat poll failed', e);
        }
        polling = false;
      }, CHAT_POLL_MS);
      ctx.cleanups.push(() => clearInterval(timer));
    }
  }

  /* ---------- side: leaderboard + shared quizzes */
  const shareable = mine.filter((q) => !quizzes.some((x) => x.id === q.id));
  const select = h('select.social-select#social-share-quiz', { 'aria-label': 'Pick one of your quizzes' },
    shareable.map((q) => h('option', { value: q.id }, q.title)));
  const shareForm = group.isMember && shareable.length ? h('form.social-sharequiz', {
    onsubmit: async (e) => {
      e.preventDefault();
      try {
        await backend.shareQuizToGroup(id, select.value);
        refresh();
      } catch (err) {
        showError(err, 'Could not share');
      }
    },
  }, select, h('button.btn.btn-secondary.btn-sm', { type: 'submit' }, icon('plus', { size: 14 }), 'Share')) : null;
  const quizList = quizzes.length
    ? h('ul.social-gquizzes', quizzes.map((q) => {
        const t = QUIZ_TYPES[q.type];
        return h('li.social-gquiz',
          h(`span.hud-icon.social-gquiz-icon.hue-${t.hue}`, icon(t.icon, { size: 15 })),
          h('span.social-gquiz-body', h('a', { href: `#/quiz/${q.id}` }, q.title), h('span.small.muted', `${t.label} · ${countLabel(q.ids.length, 'country', 'countries')}`)),
          h('button.btn.btn-ghost.btn-sm.btn-icon', { type: 'button', 'aria-label': `Play ${q.title}`, title: 'Play', onclick: () => playQuiz(q) }, icon('play', { size: 14 })),
          group.isMember ? h('button.btn.btn-ghost.btn-sm.btn-icon', {
            type: 'button', 'aria-label': `Remove ${q.title} from the group`, title: 'Remove from group',
            onclick: async () => {
              try {
                await backend.unshareQuizFromGroup(id, q.id);
                refresh();
              } catch (e) {
                showError(e, 'Could not remove');
              }
            },
          }, icon('x', { size: 14 })) : null);
      }))
    : h('p.small.muted', !canRead ? 'Members see the quizzes shared here.' : mine.length ? 'No quizzes shared yet.' : 'Make a quiz, then share it here for the group to play.');

  panel.replaceChildren(
    h('a.uq-back', { href: '#/social/groups' }, icon('arrow-left', { size: 16 }), 'All groups'),
    h('section.card.social-group-hero',
      h('span.social-group-emoji.is-big', { 'aria-hidden': 'true' }, group.emoji),
      h('div.social-group-hero-text',
        h('h1.social-group-title', group.name),
        group.description ? h('p.social-group-about', group.description) : null,
        h('p.small.muted', countLabel(group.memberCount, 'member'), ' · started ', timeEl(group.createdAt),
          backend.isOnline ? ` · ${group.visibility === 'public' ? 'anyone can join' : 'invite only'}` : '')),
      h('div.social-group-actions', headActions)),
    h('div.social-group-layout',
      h('div.social-group-main', chatBlock),
      h('aside.social-group-side',
        h('section.card',
          h('div.card-kicker', icon('trophy', { size: 14 }), `Leaderboard · ${countLabel(members.length, 'member')}`),
          leaderboard(members),
          h('p.tiny-text.muted', 'Ranked by achievements: finish modes in every continent to climb.')),
        h('section.card',
          h('div.card-kicker', icon('layers', { size: 14 }), 'Shared quizzes'),
          quizList, shareForm,
          canRead && !mine.length ? h('a.btn.btn-ghost.btn-sm', { href: '#/create' }, icon('plus', { size: 14 }), 'Make a quiz') : null))));
}

/* ------------------------------------------------------------------ messages */

async function renderMessages(panel, ctx, id) {
  if (needsSignIn()) {
    panel.replaceChildren(signInState('book-open', 'Sign in to send messages', 'Chat one-to-one with other players, and get messages from your groups’ members.'));
    return;
  }
  const convs = await backend.listConversations();
  if (!ctx.alive) return;
  if (!convs.length) {
    panel.replaceChildren(emptyState('book-open', 'No messages yet', backend.isOnline ? 'Open a player’s profile and press Message to start a conversation.' : OFFLINE_DM,
      backend.isOnline
        ? h('a.btn.btn-primary', { href: '#/social/people' }, icon('globe', { size: 16 }), 'Find players')
        : h('a.btn.btn-primary', { href: '#/social/mine' }, icon('link', { size: 16 }), 'Share a quiz'),
      h('a.btn.btn-ghost', { href: '#/social/groups' }, icon('users', { size: 16 }), 'Your groups')));
    return;
  }
  const current = id ? convs.find((c) => c.id === id) || null : null;
  const list = h('ul.social-convs', { 'aria-label': 'Conversations' }, convs.map((c) => h('li',
    h(`a.social-conv${current && c.id === current.id ? '.is-active' : ''}${c.unread ? '.is-unread' : ''}`, {
      href: `#/social/messages/${c.id}`, 'aria-current': current && c.id === current.id ? 'page' : null,
    },
    avatarEl(c.other),
    h('span.social-conv-body',
      h('span.social-conv-top', h('b', c.other.name), c.last ? timeEl(c.last.createdAt) : null),
      h('span.social-conv-last', c.last ? `${c.last.authorId === ctx.me.id ? 'You: ' : ''}${c.last.body}` : 'No messages yet')),
    c.unread ? h('span.social-badge', { 'aria-label': countLabel(c.unread, 'unread message') }, String(c.unread)) : null))));

  let threadPane;
  if (!current) {
    threadPane = h('div.social-thread.is-placeholder', emptyState('book-open', id ? 'Conversation not found' : 'Pick a conversation', id ? 'It may have been removed.' : 'Your messages appear here.'));
  } else {
    const msgs = await backend.listMessages(current.id);
    if (!ctx.alive) return;
    const seen = new Set();
    let lastTs = 0;
    const log = h('ol.social-msgs', { 'aria-label': `Messages with ${current.other.name}`, 'aria-live': 'polite' });
    const add = (items, scroll = false) => {
      const fresh = items.filter((m) => !seen.has(m.id));
      if (!fresh.length) return;
      const stick = scroll || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
      for (const m of fresh) {
        seen.add(m.id);
        lastTs = Math.max(lastTs, m.createdAt);
        log.append(h(`li.social-msg${m.isMine ? '.is-mine' : ''}`, h('p.social-msg-body', m.body), timeEl(m.createdAt)));
      }
      if (stick) log.scrollTop = log.scrollHeight;
      // Keep the conversation list's preview in step.
      const last = fresh[fresh.length - 1];
      const preview = list.querySelector('.social-conv.is-active .social-conv-last');
      if (preview) preview.textContent = `${last.isMine ? 'You: ' : ''}${last.body}`;
    };
    add(msgs, true);
    backend.markRead(current.id, lastTs || Date.now()).catch(() => {});
    const box = h('textarea.social-input.social-textarea', { rows: 2, maxlength: LIMITS.message, placeholder: `Message ${current.other.name}…`, 'aria-label': `Message ${current.other.name}` });
    const send = h('button.btn.btn-primary.btn-sm', { type: 'submit', disabled: true }, 'Send');
    box.addEventListener('input', () => (send.disabled = !box.value.trim()));
    const form = h('form.social-msgform', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (!box.value.trim()) return;
        send.disabled = true;
        try {
          const m = await backend.sendMessage(current.id, box.value);
          box.value = '';
          box.dispatchEvent(new Event('input')); // the character counter
          add([m], true);
        } catch (err) {
          showError(err, 'Could not send');
        }
        send.disabled = !box.value.trim();
        box.focus();
      },
    }, box, h('div.social-msgform-foot', h('span.tiny-text.muted', 'Enter to send · Shift + Enter for a new line'), counterFor(box, LIMITS.message), send));
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
    threadPane = h('section.social-thread', { 'aria-label': `Conversation with ${current.other.name}` },
      h('header.social-thread-head',
        h('a.btn.btn-ghost.btn-sm.btn-icon.social-thread-back', { href: '#/social/messages', 'aria-label': 'Back to conversations' }, icon('arrow-left', { size: 16 })),
        avatarEl(current.other),
        backend.isOnline ? h('a.social-thread-name', { href: `#/social/people/${current.other.id}` }, h('b', current.other.name)) : h('b', current.other.name),
        h('span.create-spacer'),
        h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: () => reportDialog('user', current.other.id, current.other.name) }, icon('flag', { size: 14 }), 'Report'),
        h('button.btn.btn-ghost.btn-sm', {
          type: 'button',
          onclick: async () => {
            if (!(await confirmDialog({ title: `Block ${current.other.name}?`, message: 'You will no longer see their messages, quizzes or comments.', confirmLabel: 'Block', danger: true }))) return;
            try {
              await backend.block(current.other.id);
              navigate('#/social/messages');
            } catch (e) {
              showError(e, 'Could not block');
            }
          },
        }, icon('lock', { size: 14 }), 'Block')),
      log,
      backend.isOnline ? null : h('p.tiny-text.muted.social-thread-note', 'Offline: new messages stay on this device until Borderline Curious is connected to its community server.'),
      form);
    setTimeout(() => {
      log.scrollTop = log.scrollHeight;
      box.focus();
    }, 0);

    if (backend.isOnline) {
      let polling = false;
      const timer = setInterval(async () => {
        if (polling || document.visibilityState !== 'visible' || !ctx.alive) return;
        polling = true;
        try {
          const fresh = await backend.listMessages(current.id, { after: lastTs });
          if (fresh.length && ctx.alive) {
            add(fresh);
            backend.markRead(current.id, lastTs).catch(() => {});
          }
        } catch (e) {
          console.warn('[community] message poll failed', e);
        }
        polling = false;
      }, CHAT_POLL_MS);
      ctx.cleanups.push(() => clearInterval(timer));
    }
  }
  panel.replaceChildren(h(`div.social-inbox${current ? '.has-thread' : ''}`, h('div.social-inbox-list', list), threadPane));
}

/* ------------------------------------------------------------------ people */

function personRow(p) {
  return h('a.social-person', { href: `#/social/people/${p.id}` },
    avatarEl(p),
    h('span.social-person-body',
      h('span.social-person-name', h('b', p.name), flagFor(p.country), p.isMe ? h('span.uq-you', 'you') : null),
      h('span.small.muted', summaryLine(p.summary) || (p.bio ? p.bio : 'Explorer'))),
    icon('chevron-right', { size: 18 }));
}

async function renderPeople(panel, ctx) {
  if (!backend.isOnline) {
    panel.replaceChildren(emptyState('globe', 'Players appear here online', 'Once Borderline Curious connects to its community server, you can find other players, see their achievements and message them.',
      h('a.btn.btn-primary', { href: '#/account' }, icon('sparkles', { size: 16 }), 'Your profile')));
    return;
  }
  const search = h('input.social-search-input', { type: 'search', placeholder: 'Search players by name…', 'aria-label': 'Search players', autocomplete: 'off' });
  const listBox = h('div.social-people', { 'aria-live': 'polite' });
  let seq = 0;
  async function load(q = '') {
    const my = ++seq;
    const people = await backend.searchPeople(q);
    if (my !== seq || !ctx.alive) return;
    listBox.replaceChildren(...(people.length ? people.map(personRow) : [emptyState('search', q ? `Nobody called “${q.trim()}” yet` : 'No players yet', q ? 'Check the spelling, or invite them with a group link.' : 'Invite friends with a group link.')]));
  }
  let t = null;
  search.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => load(search.value), 220);
  });
  ctx.cleanups.push(() => clearTimeout(t));
  panel.replaceChildren(
    h('div.social-section-head',
      h('div', h('h2.social-h2', 'People'), h('p.muted.small', 'Find friends, see what they have achieved, and send a message.')),
      backend.signedIn ? h('a.btn.btn-ghost', { href: '#/account' }, icon('sparkles', { size: 16 }), 'Edit my profile') : null),
    h('div.social-toolbar', h('label.social-search', icon('search', { size: 17 }), search)),
    listBox);
  await load();
}

/** Unlocked achievements as small tier-coloured medals (from a public summary). */
function medals(ids = []) {
  const got = new Set(ids);
  const list = ACHIEVEMENTS.filter((a) => got.has(a.id));
  if (!list.length) return h('p.small.muted', 'No achievements yet.');
  return h('ul.social-medals', list.map((a) => h('li.social-medal', { style: `--tier:${TIER_COLORS[a.tier] || TIER_COLORS.bronze}`, title: `${a.title}: ${a.desc}` },
    icon(a.icon, { size: 15 }), h('span.sr-only', a.title))));
}

async function renderPerson(panel, ctx, id) {
  if (!backend.isOnline) return renderPeople(panel, ctx);
  const p = await backend.getProfile(id);
  if (!ctx.alive) return;
  if (!p) {
    panel.replaceChildren(emptyState('globe', 'Player not found', 'They may have deleted their account.', h('a.btn.btn-primary', { href: '#/social/people' }, 'All players')));
    return;
  }
  const isMe = p.id === ctx.me.id;
  const [quizzes, stats] = await Promise.all([backend.listQuizzes({ authorId: p.id, limit: 60 }), backend.getStats(p.id).catch(() => null)]);
  if (!ctx.alive) return;
  const sum = p.summary || {};
  const has = sum.achievements != null;
  const country = p.country ? geo.byId.get(p.country) : null;
  const actions = isMe
    ? [h('a.btn.btn-secondary.btn-sm', { href: '#/account' }, icon('sliders', { size: 14 }), 'Edit profile')]
    : [
        h('button.btn.btn-primary.btn-sm', {
          type: 'button',
          onclick: async () => {
            try {
              const cid = await backend.startConversation(p.id);
              navigate(`#/social/messages/${cid}`);
            } catch (e) {
              showError(e, 'Could not start a conversation');
            }
          },
        }, icon('book-open', { size: 14 }), 'Message'),
        h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: () => reportDialog('user', p.id, p.name) }, icon('flag', { size: 14 }), 'Report'),
        backend.signedIn ? h('button.btn.btn-ghost.btn-sm', {
          type: 'button',
          onclick: async () => {
            if (!(await confirmDialog({ title: `Block ${p.name}?`, message: 'You will no longer see their messages, quizzes or comments.', confirmLabel: 'Block', danger: true }))) return;
            try {
              await backend.block(p.id);
              toast({ msg: `${p.name} is blocked.`, icon: 'check' });
              navigate('#/social/people');
            } catch (e) {
              showError(e, 'Could not block');
            }
          },
        }, icon('lock', { size: 14 }), 'Block') : null,
      ];
  const stat = (ic, label, value) => h('div.social-stat', h('span.social-stat-icon', icon(ic, { size: 16 })), h('b.social-stat-value', value), h('span.social-stat-label', label));
  panel.replaceChildren(
    h('a.uq-back', { href: '#/social/people' }, icon('arrow-left', { size: 16 }), 'All players'),
    h('section.card.social-person-hero',
      avatarEl(p, { size: 'xl' }),
      h('div.social-person-hero-text',
        h('h1.social-group-title', p.name, isMe ? h('span.uq-you', 'you') : null),
        country ? h('p.small.social-person-country', h('img.flag-xs', { src: flagUrl(country), alt: '' }), country.name) : null,
        p.bio ? h('p.social-group-about', p.bio) : null,
        h('p.small.muted', 'Joined ', timeEl(p.createdAt))),
      h('div.social-group-actions', actions)),
    h('div.social-person-layout',
      h('section.card.social-stats',
        h('div.card-kicker', icon('trophy', { size: 14 }), 'Achievements'),
        has
          ? [
              h('div.social-stat-grid',
                stat('trophy', 'Achievements', `${sum.achievements} / ${sum.total || ACHIEVEMENTS.length}`),
                stat('globe', 'Continents mastered', `${(sum.mastered || []).length} / ${CONTINENTS.length}`),
                stat('play', 'Quizzes played', fmt(sum.quizzes || 0)),
                stat('target', 'Accuracy', sum.accuracy == null ? '—' : `${sum.accuracy}%`)),
              (sum.mastered || []).length ? h('div.social-mastered', (sum.mastered || []).map((k) => h('span.chip', icon('award', { size: 13 }), `Master of ${CONTINENTS.find((c) => c.key === k)?.label || k}`))) : null,
              medals(sum.ids),
            ]
          : h('p.small.muted', isMe ? 'Your progress is hidden from others (change it in your profile).' : `${p.name} keeps their progress private.`)),
      h('section.card.social-stats',
        h('div.card-kicker', icon('users', { size: 14 }), 'Community'),
        h('div.social-stat-grid',
          stat('layers', 'Quizzes made', fmt(stats?.quizzes || 0)),
          stat('book-open', 'Comments', fmt(stats?.comments || 0)),
          stat('star', 'Quizzes rated', fmt(stats?.ratings || 0))))),
    h('h2.social-h2', isMe ? 'Your public quizzes' : `Quizzes by ${p.name}`),
    quizzes.length
      ? h('div.social-grid', quizzes.map((q) => quizCard(q, { actions: [h('button.btn.btn-primary.btn-sm', { type: 'button', onclick: () => playQuiz(q) }, icon('play', { size: 14 }), 'Play')] })))
      : h('p.small.muted', isMe ? 'Quizzes you publish show up here.' : 'No public quizzes yet.'));
}

/* ------------------------------------------------------------------ mount */

export async function mount(root, params) {
  if (params.tab === 'profile') {
    navigate('#/account');
    return { destroy() {} };
  }
  const tab = TABS.some((t) => t.key === params.tab) ? params.tab : 'discover';
  const id = params.id || null;
  const ctx = { alive: true, cleanups: [], me: await backend.getMe(), rerender: null };
  const panel = h('div.social-panel', { id: 'social-panel', role: 'tabpanel', 'aria-labelledby': `social-tab-${tab}` });
  const tabsNav = h('nav.social-tabs', { 'aria-label': 'Community sections' });
  const hello = h('div.social-hello');

  async function countMine() {
    ctx.mineCount = needsSignIn() ? 0 : (await backend.listQuizzes({ authorId: ctx.me.id, limit: 500 }).catch(() => [])).length;
  }

  async function paintChrome() {
    const guest = needsSignIn();
    const unread = guest ? { messages: 0, groups: 0 } : await backend.unreadSummary().catch(() => ({ messages: 0, groups: 0 }));
    if (!ctx.alive) return;
    const badge = { messages: unread.messages, groups: unread.groups, mine: ctx.mineCount || 0 };
    const hot = { messages: true, groups: true };
    tabsNav.replaceChildren(...TABS.map((t) => h(`a.social-tab${t.key === tab ? '.is-active' : ''}`, {
      href: `#/social/${t.key}`, id: `social-tab-${t.key}`, 'aria-current': t.key === tab ? 'page' : null,
    }, icon(t.icon, { size: 16 }), h('span', t.label),
    badge[t.key] ? h(`span.social-badge${hot[t.key] ? '.is-hot' : ''}`, {
      'aria-label': t.key === 'mine' ? countLabel(badge.mine, 'quiz', 'quizzes') : countLabel(badge[t.key], 'unread message'),
    }, String(badge[t.key])) : null)));
    hello.replaceChildren(
      guest
        ? h('a.social-me', { href: '#/account', 'aria-label': 'Sign in' }, avatarEl({ avatar: '🧭', color: 'blue' }, { size: 'lg' }))
        : h('a.social-me', { href: '#/account', 'aria-label': 'Your profile' }, avatarEl(ctx.me, { size: 'lg' })),
      h('div.social-hello-text',
        h('h1.social-title', 'Community'),
        h('p.muted', guest ? 'Browse quizzes freely. Sign in to chat in groups, message players and publish your own.' : `Hi ${ctx.me.name}! Make quizzes, chat with your groups and learn together.`)),
      h('div.social-hello-actions',
        guest
          ? h('button.btn.btn-primary', { type: 'button', onclick: () => signInDialog() }, icon('check', { size: 16 }), 'Sign in')
          : h('a.btn.btn-primary', { href: '#/create' }, icon('plus', { size: 16 }), 'Create a quiz'),
        h('a.btn.btn-ghost', { href: '#/community' }, icon('book-open', { size: 16 }), 'Country lists')));
  }

  async function renderPanel() {
    ctx.cleanups.splice(0).forEach((fn) => fn());
    try {
      if (tab === 'discover') await renderDiscover(panel, ctx);
      else if (tab === 'mine') await renderMine(panel, ctx);
      else if (tab === 'groups') await (id ? renderGroup(panel, ctx, id) : renderGroups(panel, ctx));
      else if (tab === 'messages') await renderMessages(panel, ctx, id);
      else await (id ? renderPerson(panel, ctx, id) : renderPeople(panel, ctx));
    } catch (e) {
      showError(e, 'Could not load this page');
    }
  }
  ctx.rerender = async () => {
    ctx.me = await backend.getMe();
    await countMine();
    await paintChrome();
    await renderPanel();
  };

  root.replaceChildren(h('div.page.social-page',
    h('header.social-head', hello,
      backend.isOnline ? null : h('div.social-mode', { role: 'note' }, h('span.social-mode-dot', { 'aria-hidden': 'true' }),
        h('span', h('b', 'Local mode. '), 'Your quizzes, groups and comments are saved on this device. Share quizzes with a link; messages, other players and their groups arrive when Borderline Curious connects to its community server.'))),
    tabsNav,
    panel));
  // Signed in/out (here or in another tab) → everything; other community changes → just the badges, so unsent text
  // in an open panel is never lost.
  let who = ctx.me.id;
  const off = backend.on('change', async () => {
    if (!ctx.alive) return;
    const me = await backend.getMe().catch(() => ctx.me);
    if (me.id !== who) {
      who = me.id;
      ctx.rerender();
    } else paintChrome();
  });
  await countMine();
  await paintChrome();
  await renderPanel();

  // Unread badges stay fresh while the page is open (online).
  const badgeTimer = backend.isOnline ? setInterval(() => document.visibilityState === 'visible' && ctx.alive && paintChrome(), 30000) : null;
  const stopClock = startClock(root);
  return {
    destroy() {
      ctx.alive = false;
      ctx.cleanups.splice(0).forEach((fn) => fn());
      clearInterval(badgeTimer);
      stopClock();
      off();
    },
  };
}
