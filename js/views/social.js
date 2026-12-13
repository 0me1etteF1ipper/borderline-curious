/**
 * View: social hub. #/social · #/social/:tab · #/social/:tab/:id
 *   discover   newest / top-rated / most-played user quizzes, search, discussions of the built-in quizzes
 *   mine       your quizzes: play, edit, share, delete, create
 *   groups     your groups; #/social/groups/:id = group page (post feed with comments, members, shared quizzes)
 *   messages   conversations + thread (#/social/messages/:id), unread badges
 *   profile    display name, avatar emoji + colour, bio, learning stats, blocked players
 *
 * Everything goes through the async community backend (js/community/backend.js). While it is the local backend,
 * anything that needs other people shows an honest empty state instead of fake content.
 */
import { h, fmt, pct } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo } from '../core/data.js';
import * as store from '../core/store.js';
import { ACHIEVEMENTS } from '../core/achievements.js';
import { navigate } from '../core/router.js';
import { toast, modal, confirmDialog } from '../core/fx.js';
import { QUIZZES, SPECIAL_QUIZZES, isPlayable } from '../quiz/registry.js';
import { backend, LIMITS, AVATAR_EMOJI, AVATAR_COLORS, GROUP_EMOJI, quizTarget } from '../community/backend.js';
import {
  avatarEl, timeEl, startClock, quizCard, commentThread, openShareDialog, reportDialog, showError, counterFor,
  countLabel, playHash, QUIZ_TYPES,
} from './userquiz.js';

const TABS = [
  { key: 'discover', label: 'Discover', icon: 'compass' },
  { key: 'mine', label: 'My quizzes', icon: 'layers' },
  { key: 'groups', label: 'Groups', icon: 'users' },
  { key: 'messages', label: 'Messages', icon: 'book-open' },
  { key: 'profile', label: 'Profile', icon: 'sparkles' },
];

const OFFLINE_DM = 'Messages go live when Borderline Curious is connected to a community server (see docs/COMMUNITY.md). Until then, share quizzes with a link.';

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

/** Radio-button picker (emoji or colour) with native arrow-key behaviour. */
function radioPicker({ name, label, options, value, render, onPick, cls }) {
  return h(`div.social-picker.${cls}`, { role: 'radiogroup', 'aria-label': label },
    options.map((opt) => {
      const input = h('input.social-picker-radio', { type: 'radio', name, value: opt, checked: opt === value, 'aria-label': render.label(opt) });
      input.addEventListener('change', () => onPick(opt));
      return h('label.social-picker-opt', input, render.face(opt));
    }));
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
            backend.isOnline ? 'Be the first to publish one!' : 'Quizzes you make or save from a link show up here. When Borderline Curious connects to a community server, everyone’s quizzes will too.',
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
  const counts = await Promise.all(classics.map((q) => backend.countComments(quizTarget(`builtin:${q.id}`))));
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
  const me = ctx.me;
  const list = await backend.listQuizzes({ authorId: me.id, sort: 'new', limit: 500 });
  if (!ctx.alive) return;
  const head = h('div.social-section-head',
    h('div', h('h2.social-h2', 'My quizzes'), h('p.muted.small', list.length ? `${countLabel(list.length, 'quiz', 'quizzes')} on this device.` : 'Quizzes you make live here.')),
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
    const name = h('input.social-input#social-group-name', { type: 'text', maxlength: LIMITS.groupName, placeholder: 'e.g. Year 9 Geography', value: existing ? existing.name : '', autocomplete: 'off' });
    const desc = h('textarea.social-input.social-textarea#social-group-desc', { rows: 3, maxlength: LIMITS.groupDescription, placeholder: 'What is the group for? (optional)' });
    desc.value = existing ? existing.description : '';
    const err = h('p.social-err', { 'aria-live': 'polite' });
    const body = h('div.social-form',
      h('div.social-field', h('label.social-label', { for: 'social-group-name' }, 'Name'), h('div.social-input-wrap', name, counterFor(name, LIMITS.groupName)), err),
      h('div.social-field', h('span.social-label', 'Icon'),
        radioPicker({
          name: 'social-group-emoji', label: 'Group icon', options: GROUP_EMOJI, value: emoji, cls: 'is-emoji',
          render: { label: (e) => `Icon ${e}`, face: (e) => h('span.social-picker-face', e) },
          onPick: (e) => (emoji = e),
        })),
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
            resolve({ name: name.value, emoji, description: desc.value });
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
  const input = await groupDialog();
  if (!input) return;
  try {
    const g = await backend.createGroup(input);
    toast({ title: 'Group created', msg: `${g.emoji} ${g.name} is ready. Post something to get it going!`, icon: 'users', kind: 'good' });
    navigate(`#/social/groups/${g.id}`);
  } catch (e) {
    showError(e, 'Could not create the group');
  }
}

async function renderGroups(panel, ctx) {
  const groups = await backend.listGroups({ mine: true });
  if (!ctx.alive) return;
  const head = h('div.social-section-head',
    h('div', h('h2.social-h2', 'Groups'), h('p.muted.small', 'Small spaces for a class, a family or friends: a feed, comments and shared quizzes.')),
    h('button.btn.btn-primary', { type: 'button', onclick: createGroupFlow }, icon('plus', { size: 16 }), 'New group'));
  const note = backend.isOnline ? null : h('div.social-note', icon('info', { size: 16 }),
    h('p.small', 'Finding and joining other people’s groups needs the community server (see docs/COMMUNITY.md). Your groups live on this device for now.'));
  if (!groups.length) {
    panel.replaceChildren(head, emptyState('users', 'No groups yet', 'Start one for your class or study buddies. Post questions, share quizzes and keep each other going.',
      h('button.btn.btn-primary', { type: 'button', onclick: createGroupFlow }, icon('plus', { size: 16 }), 'Start a group')), ...(note ? [note] : []));
    return;
  }
  panel.replaceChildren(head, h('div.social-groups', groups.map((g) => h('a.social-group-card', { href: `#/social/groups/${g.id}` },
    h('span.social-group-emoji', { 'aria-hidden': 'true' }, g.emoji),
    h('span.social-group-body',
      h('b.social-group-name', g.name),
      g.description ? h('span.social-group-desc', g.description) : null,
      h('span.social-group-meta', icon('users', { size: 13 }), countLabel(g.memberCount, 'member'), h('span.uq-dot', '·'), countLabel(g.postCount, 'post'), g.role === 'owner' ? h('span.uq-you', 'owner') : null)),
    icon('chevron-right', { size: 18 })))), ...(note ? [note] : []));
}

function postItem(post, ctx, group, onChange) {
  let thread = null;
  const slot = h('div.social-post-thread');
  const toggle = h('button.uq-link-btn', { type: 'button', 'aria-expanded': 'false' });
  const label = (n) => (n ? countLabel(n, 'comment') : 'Comment');
  toggle.append(icon('users', { size: 13 }), h('span', label(post.commentCount)));
  toggle.addEventListener('click', () => {
    if (thread) {
      thread.destroy();
      const at = ctx.cleanups.indexOf(thread.destroy);
      if (at >= 0) ctx.cleanups.splice(at, 1);
      thread = null;
      slot.replaceChildren();
      toggle.setAttribute('aria-expanded', 'false');
      return;
    }
    thread = commentThread(`post:${post.id}`, {
      compact: true, placeholder: 'Write a comment…', emptyText: 'No comments yet.',
      onCount: (n) => (toggle.lastChild.textContent = label(n)),
    });
    ctx.cleanups.push(thread.destroy);
    slot.replaceChildren(thread.el);
    toggle.setAttribute('aria-expanded', 'true');
    setTimeout(() => slot.querySelector('textarea')?.focus(), 60);
  });
  const canDelete = post.isMine || group.role === 'owner';
  const actions = [toggle];
  if (canDelete) {
    actions.push(h('button.uq-link-btn.is-danger', {
      type: 'button',
      onclick: async () => {
        if (!(await confirmDialog({ title: 'Delete this post?', message: 'Its comments go too.', confirmLabel: 'Delete', danger: true }))) return;
        try {
          await backend.deletePost(post.id);
          onChange('Post deleted');
        } catch (e) {
          showError(e, 'Could not delete');
        }
      },
    }, icon('x', { size: 13 }), 'Delete'));
  }
  if (!post.isMine) actions.push(h('button.uq-link-btn', { type: 'button', onclick: () => reportDialog('post', post.id, 'this post') }, icon('flag', { size: 13 }), 'Report'));
  return h(`article.social-post${post.id === ctx.lastPost ? '.is-new' : ''}`,
    h('div.social-post-head', avatarEl(post.author), h('div', h('b', post.author.name), post.isMine ? h('span.uq-you', 'you') : null, h('div', timeEl(post.createdAt)))),
    h('p.social-post-body', post.body),
    h('div.social-post-actions', actions),
    slot);
}

async function renderGroup(panel, ctx, id) {
  const group = await backend.getGroup(id);
  if (!ctx.alive) return;
  if (!group) {
    panel.replaceChildren(emptyState('users', 'Group not found', 'It may have been deleted, or it lives on another device.',
      h('a.btn.btn-primary', { href: '#/social/groups' }, 'All groups')));
    return;
  }
  const [members, posts, quizzes, mine] = await Promise.all([
    backend.listMembers(id), backend.listPosts(id), backend.listGroupQuizzes(id), backend.listQuizzes({ authorId: ctx.me.id, limit: 500 }),
  ]);
  if (!ctx.alive) return;
  const live = h('div.sr-only', { role: 'status', 'aria-live': 'polite' });
  const refresh = (msg) => {
    if (msg) ctx.announce = msg;
    ctx.rerender();
  };

  /* ---------- header */
  const headActions = [];
  if (group.role === 'owner') {
    headActions.push(h('button.btn.btn-ghost.btn-sm', {
      type: 'button',
      onclick: async () => {
        const input = await groupDialog(group);
        if (!input) return;
        try {
          await backend.updateGroup(id, input);
          refresh('Group updated');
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
          message: only ? 'You are the only member, so the group, its posts and comments are removed.' : group.role === 'owner' ? 'Ownership passes to the longest-standing member.' : 'You can rejoin later.',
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
          refresh(`You joined ${group.name}`);
        } catch (e) {
          showError(e, 'Could not join');
        }
      },
    }, icon('plus', { size: 14 }), 'Join'));
  }

  /* ---------- feed */
  const postBox = h('textarea.social-input.social-textarea', { rows: 3, maxlength: LIMITS.post, placeholder: `Share something with ${group.name}…`, 'aria-label': 'New post' });
  const postBtn = h('button.btn.btn-primary.btn-sm', { type: 'submit', disabled: true }, 'Post');
  postBox.addEventListener('input', () => (postBtn.disabled = !postBox.value.trim()));
  const postForm = group.isMember ? h('form.card.social-postform', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (!postBox.value.trim()) return;
      postBtn.disabled = true;
      try {
        const p = await backend.addPost(id, postBox.value);
        ctx.lastPost = p.id;
        refresh('Post published');
      } catch (err) {
        showError(err, 'Could not post');
        postBtn.disabled = false;
      }
    },
  },
  h('div.social-postform-row', avatarEl(ctx.me), postBox),
  h('div.social-postform-foot', h('span.tiny-text.muted', 'Ctrl + Enter to post'), counterFor(postBox, LIMITS.post), postBtn)) : null;
  postBox.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && postForm) {
      e.preventDefault();
      postForm.requestSubmit();
    }
  });
  const feed = posts.length
    ? h('div.social-feed', posts.map((p) => postItem(p, ctx, group, refresh)))
    : emptyState('sparkles', 'Nothing posted yet', 'Say hello, set a weekly challenge, or share a quiz for everyone to try.');

  /* ---------- side: members + shared quizzes */
  const memberList = h('ul.social-members', members.map((m) => h('li.social-member',
    avatarEl(m, { size: 'sm' }), h('span.social-member-name', m.name), m.isMe ? h('span.uq-you', 'you') : null,
    m.role === 'owner' ? h('span.badge.badge-accent', 'owner') : null)));
  const invite = h('p.small.muted.social-invite', icon('info', { size: 14 }),
    h('span', backend.isOnline ? 'Invite friends with the group link.' : 'Inviting friends needs the community server (see docs/COMMUNITY.md). Until then, share quizzes with a link.'));

  const shareable = mine.filter((q) => !group.quizIds.includes(q.id));
  const select = h('select.social-select#social-share-quiz', { 'aria-label': 'Pick one of your quizzes' },
    shareable.map((q) => h('option', { value: q.id }, q.title)));
  const shareForm = group.isMember && shareable.length ? h('form.social-sharequiz', {
    onsubmit: async (e) => {
      e.preventDefault();
      try {
        await backend.shareQuizToGroup(id, select.value);
        refresh('Quiz shared with the group');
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
                refresh('Quiz removed from the group');
              } catch (e) {
                showError(e, 'Could not remove');
              }
            },
          }, icon('x', { size: 14 })) : null);
      }))
    : h('p.small.muted', mine.length ? 'No quizzes shared yet.' : 'Make a quiz, then share it here for the group to play.');

  panel.replaceChildren(
    h('a.uq-back', { href: '#/social/groups' }, icon('arrow-left', { size: 16 }), 'All groups'),
    h('section.card.social-group-hero',
      h('span.social-group-emoji.is-big', { 'aria-hidden': 'true' }, group.emoji),
      h('div.social-group-hero-text',
        h('h1.social-group-title', group.name),
        group.description ? h('p.social-group-about', group.description) : null,
        h('p.small.muted', countLabel(group.memberCount, 'member'), ' · started ', timeEl(group.createdAt))),
      h('div.social-group-actions', headActions)),
    h('div.social-group-layout',
      h('div.social-group-main', h('h2.social-h2', 'Feed'), postForm, feed),
      h('aside.social-group-side',
        h('section.card',
          h('div.card-kicker', icon('users', { size: 14 }), `Members (${members.length})`),
          memberList, invite),
        h('section.card',
          h('div.card-kicker', icon('layers', { size: 14 }), 'Shared quizzes'),
          quizList, shareForm,
          !mine.length ? h('a.btn.btn-ghost.btn-sm', { href: '#/create' }, icon('plus', { size: 14 }), 'Make a quiz') : null))),
    live);
  if (ctx.announce) {
    const msg = ctx.announce;
    ctx.announce = null;
    setTimeout(() => (live.textContent = msg), 30);
  }
}

/* ------------------------------------------------------------------ messages */

async function renderMessages(panel, ctx, id) {
  const convs = await backend.listConversations();
  if (!ctx.alive) return;
  if (!convs.length) {
    panel.replaceChildren(emptyState('book-open', 'No messages yet', backend.isOnline ? 'Start a conversation from someone’s profile or comment.' : OFFLINE_DM,
      h('a.btn.btn-primary', { href: '#/social/mine' }, icon('link', { size: 16 }), 'Share a quiz'),
      h('a.btn.btn-ghost', { href: '#/create' }, icon('plus', { size: 16 }), 'Make a quiz')));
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
    await backend.markRead(current.id);
    const msgs = await backend.listMessages(current.id);
    if (!ctx.alive) return;
    const log = h('ol.social-msgs', { 'aria-label': `Messages with ${current.other.name}`, 'aria-live': 'polite' },
      msgs.map((m) => h(`li.social-msg${m.isMine ? '.is-mine' : ''}${m.id === ctx.lastMsg ? '.is-new' : ''}`,
        h('p.social-msg-body', m.body),
        timeEl(m.createdAt))));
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
          ctx.lastMsg = m.id;
          ctx.focusComposer = true;
          ctx.rerender();
        } catch (err) {
          showError(err, 'Could not send');
          send.disabled = false;
        }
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
        avatarEl(current.other), h('b', current.other.name), h('span.create-spacer'),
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
      backend.isOnline ? null : h('p.tiny-text.muted.social-thread-note', 'Offline: new messages stay on this device until Borderline Curious is connected to a community server.'),
      form);
    setTimeout(() => {
      log.scrollTop = log.scrollHeight;
      if (ctx.focusComposer) box.focus();
      ctx.focusComposer = false;
    }, 0);
  }
  panel.replaceChildren(h(`div.social-inbox${current ? '.has-thread' : ''}`, h('div.social-inbox-list', list), threadPane));
}

/* ------------------------------------------------------------------ profile */

async function renderProfile(panel, ctx) {
  const me = ctx.me;
  const [stats, blocked] = await Promise.all([backend.getStats(me.id), backend.listBlocked()]);
  if (!ctx.alive) return;
  const draft = { name: me.name, avatar: me.avatar, color: me.color, bio: me.bio || '' };

  const preview = h('div.social-profile-preview');
  const paintPreview = () => preview.replaceChildren(
    avatarEl({ avatar: draft.avatar, color: draft.color }, { size: 'xl' }),
    h('div', h('b.social-profile-name', draft.name.trim() || 'Your name'), h('p.small.muted', draft.bio.trim() || 'No bio yet.')));
  paintPreview();

  const name = h('input.social-input#social-name', { type: 'text', maxlength: LIMITS.name, value: me.name, autocomplete: 'nickname' });
  const bio = h('textarea.social-input.social-textarea#social-bio', { rows: 2, maxlength: LIMITS.bio, placeholder: 'Favourite region, a country you want to visit…' });
  bio.value = draft.bio;
  const err = h('p.social-err', { 'aria-live': 'polite' });
  name.addEventListener('input', () => {
    draft.name = name.value;
    paintPreview();
  });
  bio.addEventListener('input', () => {
    draft.bio = bio.value;
    paintPreview();
  });
  const colorPicker = radioPicker({
    name: 'social-color', label: 'Avatar colour', options: AVATAR_COLORS, value: draft.color, cls: 'is-color',
    render: { label: (c) => `${c[0].toUpperCase()}${c.slice(1)}`, face: (c) => h(`span.social-swatch.hue-${c}`) },
    onPick: (c) => {
      draft.color = c;
      paintPreview();
    },
  });
  const emojiPicker = radioPicker({
    name: 'social-avatar', label: 'Avatar', options: AVATAR_EMOJI, value: draft.avatar, cls: 'is-emoji',
    render: { label: (e) => `Avatar ${e}`, face: (e) => h('span.social-picker-face', e) },
    onPick: (e) => {
      draft.avatar = e;
      paintPreview();
    },
  });
  const form = h('form.card.social-profile-form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (!name.value.trim()) {
        err.textContent = 'Your display name cannot be empty.';
        name.setAttribute('aria-invalid', 'true');
        name.focus();
        return;
      }
      try {
        ctx.me = await backend.updateMe(draft);
        toast({ title: 'Profile saved', msg: `Looking good, ${ctx.me.name}!`, icon: 'check', kind: 'good' });
        ctx.rerender();
      } catch (e2) {
        showError(e2, 'Could not save');
      }
    },
  },
  h('h2.social-h2', 'Your profile'),
  preview,
  h('div.social-field', h('label.social-label', { for: 'social-name' }, 'Display name'), h('div.social-input-wrap', name, counterFor(name, LIMITS.name)), err),
  h('div.social-field', h('span.social-label', 'Avatar'), emojiPicker),
  h('div.social-field', h('span.social-label', 'Colour'), colorPicker),
  h('div.social-field', h('label.social-label', { for: 'social-bio' }, 'Bio ', h('span.muted', '(optional)')), bio, h('div.social-under', counterFor(bio, LIMITS.bio))),
  h('div.social-form-actions', h('button.btn.btn-primary', { type: 'submit' }, icon('check', { size: 16 }), 'Save profile')));

  const s = store.getState();
  const ids = geo.countries.map((c) => c.id);
  const unlocked = ACHIEVEMENTS.filter((a) => s.achievements && s.achievements[a.id]).length;
  const stat = (ic, label, value) => h('div.social-stat', h('span.social-stat-icon', icon(ic, { size: 16 })), h('b.social-stat-value', value), h('span.social-stat-label', label));
  const learning = h('section.card.social-stats',
    h('div.card-kicker', icon('graduation-cap', { size: 14 }), 'Learning'),
    h('div.social-stat-grid',
      stat('trophy', 'Quizzes played', fmt(s.stats.quizzes)),
      stat('check', 'Answers', fmt(s.stats.answered)),
      stat('target', 'Accuracy', s.stats.answered ? `${pct(s.stats.correct, s.stats.answered)}%` : '—'),
      stat('award', 'Achievements', `${unlocked} / ${ACHIEVEMENTS.length}`),
      stat('book-open', 'Countries explored', `${fmt(Object.keys(s.atlasSeen || {}).length)} / ${ids.length}`)),
    h('a.btn.btn-ghost.btn-sm', { href: '#/progress' }, icon('bar-chart', { size: 14 }), 'Full progress'));
  const community = h('section.card.social-stats',
    h('div.card-kicker', icon('users', { size: 14 }), 'Community'),
    h('div.social-stat-grid',
      stat('layers', 'Quizzes made', fmt(stats.quizzes)),
      stat('book-open', 'Comments', fmt(stats.comments)),
      stat('users', 'Groups', fmt(stats.groups)),
      stat('star', 'Quizzes rated', fmt(stats.ratings))));
  const blockedCard = h('section.card.social-blocked',
    h('div.card-kicker', icon('lock', { size: 14 }), 'Blocked players'),
    blocked.length
      ? h('ul.social-members', blocked.map((p) => h('li.social-member', avatarEl(p, { size: 'sm' }), h('span.social-member-name', p.name),
          h('button.btn.btn-ghost.btn-sm', {
            type: 'button',
            onclick: async () => {
              try {
                await backend.unblock(p.id);
                ctx.rerender();
              } catch (e) {
                showError(e, 'Could not unblock');
              }
            },
          }, 'Unblock'))))
      : h('p.small.muted', 'You have not blocked anyone.'));
  const device = h('p.small.muted.social-device', icon('info', { size: 14 }),
    h('span', backend.isOnline ? 'Your profile is visible to other players.' : 'Your profile lives on this device. It becomes visible to others once Borderline Curious is connected to a community server.'));
  panel.replaceChildren(h('div.social-profile', h('div.social-profile-main', form, device), h('div.social-profile-side', learning, community, blockedCard)));
}

/* ------------------------------------------------------------------ mount */

export async function mount(root, params) {
  const tab = TABS.some((t) => t.key === params.tab) ? params.tab : 'discover';
  const id = params.id || null;
  const ctx = { alive: true, cleanups: [], me: await backend.getMe(), rerender: null, lastPost: null, lastMsg: null, announce: null, focusComposer: false };
  const panel = h('div.social-panel', { id: 'social-panel', role: 'tabpanel', 'aria-labelledby': `social-tab-${tab}` });
  const tabsNav = h('nav.social-tabs', { 'aria-label': 'Community sections' });
  const hello = h('div.social-hello');

  async function paintChrome() {
    const [unread, mine] = await Promise.all([backend.unreadCount(), backend.listQuizzes({ authorId: ctx.me.id, limit: 500 })]);
    if (!ctx.alive) return;
    const badge = { messages: unread, mine: mine.length };
    tabsNav.replaceChildren(...TABS.map((t) => h(`a.social-tab${t.key === tab ? '.is-active' : ''}`, {
      href: `#/social/${t.key}`, id: `social-tab-${t.key}`, 'aria-current': t.key === tab ? 'page' : null,
    }, icon(t.icon, { size: 16 }), h('span', t.label),
    badge[t.key] ? h(`span.social-badge${t.key === 'messages' ? '.is-hot' : ''}`, { 'aria-label': t.key === 'messages' ? countLabel(unread, 'unread message') : countLabel(mine.length, 'quiz', 'quizzes') }, String(badge[t.key])) : null)));
    hello.replaceChildren(
      h('a.social-me', { href: '#/social/profile', 'aria-label': 'Edit your profile' }, avatarEl(ctx.me, { size: 'lg' })),
      h('div.social-hello-text',
        h('h1.social-title', 'Community'),
        h('p.muted', `Hi ${ctx.me.name}! Make quizzes, share them and learn together.`)),
      h('div.social-hello-actions',
        h('a.btn.btn-primary', { href: '#/create' }, icon('plus', { size: 16 }), 'Create a quiz'),
        h('a.btn.btn-ghost', { href: '#/community' }, icon('book-open', { size: 16 }), 'Country lists')));
  }

  async function renderPanel() {
    ctx.cleanups.splice(0).forEach((fn) => fn());
    try {
      if (tab === 'discover') await renderDiscover(panel, ctx);
      else if (tab === 'mine') await renderMine(panel, ctx);
      else if (tab === 'groups') await (id ? renderGroup(panel, ctx, id) : renderGroups(panel, ctx));
      else if (tab === 'messages') await renderMessages(panel, ctx, id);
      else await renderProfile(panel, ctx);
    } catch (e) {
      showError(e, 'Could not load this page');
    }
  }
  ctx.rerender = async () => {
    await paintChrome();
    await renderPanel();
  };

  root.replaceChildren(h('div.page.social-page',
    h('header.social-head', hello,
      backend.isOnline ? null : h('div.social-mode', { role: 'note' }, h('span.social-mode-dot', { 'aria-hidden': 'true' }),
        h('span', h('b', 'Local mode. '), 'Your quizzes, groups and comments are saved on this device. Share quizzes with a link; messages and other people’s groups arrive when Borderline Curious connects to a community server.'))),
    tabsNav,
    panel));
  // Community data changed (here, e.g. a conversation marked read, or in another tab): refresh the badges.
  // The open panel is left alone so unsent text is never lost.
  const off = backend.on('change', () => {
    if (ctx.alive) paintChrome();
  });
  await paintChrome();
  await renderPanel();

  const stopClock = startClock(root);
  return {
    destroy() {
      ctx.alive = false;
      ctx.cleanups.splice(0).forEach((fn) => fn());
      stopClock();
      off();
    },
  };
}
