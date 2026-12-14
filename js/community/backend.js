/**
 * Community data layer: profiles, user-made quizzes, ratings, comments, groups (with a group chat), direct
 * messages, reports, blocks.
 *
 * Every method is async (returns a Promise). With a community server configured (js/core/config.js), `backend` is
 * the OnlineBackend in ./online.js (Supabase, accounts via js/core/account.js); otherwise it is the LocalBackend
 * below, which keeps everything in localStorage (key 'orbis.community.v1') on this device. Both have the same
 * methods and return shapes; docs/COMMUNITY.md and supabase/schema.sql describe the server side.
 *
 *   import { backend } from '../community/backend.js';
 *   backend.mode        'local' | 'online'
 *   backend.isOnline    false while there is no community server
 *   backend.signedIn    online: signed in to an account (local: always true, the device profile)
 *   backend.on('change', fn) → unsubscribe
 *
 * Targets: comments and ratings attach to a target key: 'quiz:<id>' (user quiz), 'builtin:<quizId>' (built-in
 * quiz, e.g. 'builtin:flags') or 'post:<id>' (group post). Use quizTarget(id) for quiz pages.
 *
 * Every returned object is a copy: mutate it freely, then save through the API.
 * Errors are CommunityError instances with a `code`: 'invalid' | 'not-found' | 'forbidden' | 'offline' | 'storage' |
 * 'auth' (online, signed out: the views offer to sign in).
 *
 * Group chat: listChat(groupId, { after }) (oldest first), sendChat, deleteChat, markGroupRead. People (online):
 * searchPeople(query), getProfile(id) with `summary` (achievements, continents mastered), startConversation(id).
 * Invites (online): groupInviteCode(id) → code for '#/join/<code>', joinWithCode(code). unreadSummary() →
 * { messages, groups }. countCommentsMany(targets) → { target → n }.
 */
import { geo } from '../core/data.js';
import { hashString } from '../core/rng.js';
import { SERVER } from '../core/config.js';
import { OnlineBackend } from './online.js';

const KEY = 'orbis.community.v1';

export const LIMITS = {
  title: 80, description: 500, comment: 1000, message: 2000, post: 2000,
  name: 30, bio: 160, groupName: 40, groupDescription: 280, reportNote: 500,
};
export const QUIZ_TYPE_KEYS = ['list', 'find', 'flags', 'capitals'];
export const MIN_COUNTRIES = 3;
export const TIMER_RANGE = [30, 3600];
export const AVATAR_EMOJI = ['🧭', '🌍', '🗺️', '🏔️', '🌋', '🏝️', '🐧', '🦁', '🐘', '🦘', '🐼', '🦊', '🐢', '🦜', '🐙', '🦉', '🚀', '✈️', '⛵', '🎒', '📚', '⭐', '🔥', '🌵'];
export const GROUP_EMOJI = ['🌍', '🌎', '🌏', '🗺️', '🧭', '🏫', '📚', '🎓', '🏆', '🚩', '🏔️', '🏝️', '🌋', '🛰️', '✈️', '🚂', '⛵', '🦉', '🐧', '⭐'];
export const AVATAR_COLORS = ['teal', 'blue', 'violet', 'pink', 'rose', 'orange', 'amber', 'lime', 'gold'];
export const REPORT_REASONS = [
  ['spam', 'Spam or advertising'],
  ['abuse', 'Harassment or hateful content'],
  ['wrong', 'Wrong or misleading geography'],
  ['other', 'Something else'],
];

export class CommunityError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CommunityError';
    this.code = code;
  }
}

/** Comment / rating target for a quiz page id ('builtin:flags' stays as is, 'q123' → 'quiz:q123'). */
export const quizTarget = (id) => (String(id).includes(':') ? String(id) : `quiz:${id}`);

/* ------------------------------------------------------------------ text + id helpers */

/** Plain text only: strip control characters, normalise newlines, trim, cap the length. */
export function cleanText(value, max, { multiline = false } = {}) {
  let s = String(value ?? '').replace(/\r\n?/g, '\n');
  s = multiline ? s.replace(/[^\S\n]+\n/g, '\n').replace(/\n{3,}/g, '\n\n') : s.replace(/\s+/g, ' ');
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  return [...s].slice(0, max).join('').trim();
}

const uid = (prefix) => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

function validIds(ids) {
  const out = [];
  for (const id of ids || []) if (geo.byId.has(id) && !out.includes(id)) out.push(id);
  return out;
}

function validTimer(t) {
  const n = Math.round(Number(t));
  if (!t || !Number.isFinite(n)) return null;
  return Math.min(TIMER_RANGE[1], Math.max(TIMER_RANGE[0], n));
}

/** Validates and normalises quiz fields. Throws CommunityError('invalid') with a readable message. */
export function normalizeQuiz(input) {
  const title = cleanText(input.title, LIMITS.title);
  const description = cleanText(input.description, LIMITS.description, { multiline: true });
  const type = QUIZ_TYPE_KEYS.includes(input.type) ? input.type : null;
  // Answers are always typed (no multiple choice); older quizzes that said 'choice' play typed too.
  const mode = type === 'flags' || type === 'capitals' ? 'type' : null;
  const ids = validIds(input.ids);
  if (!title) throw new CommunityError('invalid', 'Give your quiz a title.');
  if (!type) throw new CommunityError('invalid', 'Pick a quiz type.');
  if (ids.length < MIN_COUNTRIES) throw new CommunityError('invalid', `Pick at least ${MIN_COUNTRIES} countries.`);
  return { title, description, type, mode, ids, timer: validTimer(input.timer) };
}

/* ------------------------------------------------------------------ share links (no server needed) */

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(code) {
  const b64 = code.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
}

/**
 * Encode a quiz into a compact, self-contained code for '#/quiz/s.<code>'. Country ids are cca3 codes
 * (always 3 letters), so they are concatenated without separators.
 */
export function encodeShareCode(quiz, author = null) {
  const payload = { v: 1, t: quiz.title, y: quiz.type, i: quiz.ids.join('') };
  if (quiz.description) payload.d = quiz.description;
  if (quiz.mode) payload.m = quiz.mode;
  if (quiz.timer) payload.s = quiz.timer;
  const by = quiz.credit || author;
  if (by && by.name) payload.a = { n: by.name, e: by.avatar || '', c: by.color || '' };
  return toBase64Url(JSON.stringify(payload));
}

/** Decode a share code. Returns a quiz-shaped object with a stable `id` ('sh…'), or null when the code is broken. */
export function decodeShareCode(code) {
  try {
    const p = JSON.parse(fromBase64Url(String(code)));
    if (!p || p.v !== 1 || typeof p.i !== 'string') return null;
    const ids = (p.i.match(/.{3}/g) || []);
    const quiz = normalizeQuiz({ title: p.t, description: p.d, type: p.y, mode: p.m, ids, timer: p.s });
    const a = p.a && typeof p.a === 'object' ? p.a : null;
    const credit = a && cleanText(a.n, LIMITS.name)
      ? {
          name: cleanText(a.n, LIMITS.name),
          avatar: AVATAR_EMOJI.includes(a.e) ? a.e : AVATAR_EMOJI[0],
          color: AVATAR_COLORS.includes(a.c) ? a.c : AVATAR_COLORS[0],
        }
      : null;
    return { ...quiz, id: 'sh' + hashString(String(code)).toString(36), credit, dropped: ids.length - quiz.ids.length };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ local storage backend */

const freshState = () => ({
  version: 1,
  meId: null,
  users: {}, // id → { id, name, avatar, color, bio, createdAt }
  quizzes: {}, // id → { id, authorId, title, description, type, mode, ids, timer, credit, plays, createdAt, updatedAt }
  ratings: {}, // target → { userId → 1..5 }
  comments: [], // { id, target, parentId, authorId, body, createdAt, deleted }
  groups: {}, // id → { id, name, emoji, description, ownerId, createdAt, members: { userId → { role, joinedAt } }, quizIds: [] }
  posts: [], // { id, groupId, authorId, body, createdAt }
  conversations: {}, // id → { id, memberIds: [], createdAt, readAt: { userId → ts } }
  messages: [], // { id, conversationId, authorId, body, createdAt }
  reports: [], // { id, kind, targetId, reason, note, createdAt }
  blocks: {}, // userId → ts
});

export class LocalBackend {
  constructor() {
    this.mode = 'local';
    this.isOnline = false;
    this.listeners = new Set();
    this.state = this.load();
    window.addEventListener('storage', (e) => {
      if (e.key !== KEY) return;
      this.state = this.load();
      this.emit();
    });
  }

  load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) return { ...freshState(), ...JSON.parse(raw) };
    } catch (e) {
      console.warn('[community] could not read saved community data', e);
    }
    return freshState();
  }

  persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.state));
    } catch {
      throw new CommunityError('storage', 'Could not save: this browser’s storage is full or blocked.');
    }
    this.emit();
  }

  on(evt, fn) {
    if (evt !== 'change') return () => {};
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch (e) {
        console.error('[community] listener failed', e);
      }
    }
  }

  /* ---------------------------------------------------------------- profiles */

  meRecord() {
    const s = this.state;
    if (!s.meId || !s.users[s.meId]) {
      const me = { id: uid('u'), name: 'Explorer', avatar: AVATAR_EMOJI[0], color: AVATAR_COLORS[0], bio: '', createdAt: Date.now() };
      s.users[me.id] = me;
      s.meId = me.id;
      this.persist();
    }
    return s.users[s.meId];
  }

  profileOf(userId) {
    return this.state.users[userId] || { id: userId, name: 'Unknown player', avatar: '❔', color: 'blue', bio: '', createdAt: 0 };
  }

  get signedIn() {
    return true;
  }

  async getMe() {
    const me = clone(this.meRecord());
    return { country: null, showProgress: true, ...me, isGuest: false };
  }

  async updateMe(patch) {
    const me = this.meRecord();
    if ('name' in patch) {
      const name = cleanText(patch.name, LIMITS.name);
      if (!name) throw new CommunityError('invalid', 'Your display name cannot be empty.');
      me.name = name;
    }
    if ('avatar' in patch && AVATAR_EMOJI.includes(patch.avatar)) me.avatar = patch.avatar;
    if ('color' in patch && AVATAR_COLORS.includes(patch.color)) me.color = patch.color;
    if ('bio' in patch) me.bio = cleanText(patch.bio, LIMITS.bio, { multiline: true });
    if ('country' in patch) me.country = patch.country && geo.byId.has(patch.country) ? patch.country : null;
    this.persist();
    return this.getMe();
  }

  /** Other players only exist on the server. */
  async searchPeople() {
    return [];
  }

  async getProfile(userId) {
    return this.state.users[userId] ? clone(this.state.users[userId]) : null;
  }

  /** Community activity counts for a profile page. */
  async getStats(userId = this.meRecord().id) {
    const s = this.state;
    return {
      quizzes: Object.values(s.quizzes).filter((q) => q.authorId === userId).length,
      comments: s.comments.filter((c) => c.authorId === userId && !c.deleted).length,
      groups: Object.values(s.groups).filter((g) => g.members[userId]).length,
      posts: s.posts.filter((p) => p.authorId === userId).length,
      ratings: Object.values(s.ratings).filter((r) => r[userId]).length,
    };
  }

  /* ---------------------------------------------------------------- quizzes */

  ratingOf(target) {
    const r = this.state.ratings[target] || {};
    const vals = Object.entries(r).filter(([u]) => !this.state.blocks[u]).map(([, v]) => v);
    const sum = vals.reduce((a, b) => a + b, 0);
    return { avg: vals.length ? sum / vals.length : 0, count: vals.length, mine: r[this.meRecord().id] || 0 };
  }

  decorateQuiz(q) {
    const target = quizTarget(q.id);
    return {
      ...clone(q),
      author: clone(this.profileOf(q.authorId)),
      isMine: q.authorId === this.meRecord().id,
      rating: this.ratingOf(target),
      commentCount: this.state.comments.filter((c) => c.target === target && !c.deleted).length,
    };
  }

  async createQuiz(input) {
    const me = this.meRecord();
    const data = normalizeQuiz(input);
    const id = typeof input.id === 'string' && /^sh[a-z0-9]+$/.test(input.id) && !this.state.quizzes[input.id] ? input.id : uid('q');
    const now = Date.now();
    const credit = input.credit && input.credit.name
      ? { name: cleanText(input.credit.name, LIMITS.name), avatar: input.credit.avatar || AVATAR_EMOJI[0], color: input.credit.color || AVATAR_COLORS[0] }
      : null;
    const quiz = { id, authorId: me.id, ...data, credit, plays: 0, createdAt: now, updatedAt: now };
    this.state.quizzes[id] = quiz;
    this.persist();
    return this.decorateQuiz(quiz);
  }

  ownQuiz(id) {
    const q = this.state.quizzes[id];
    if (!q) throw new CommunityError('not-found', 'That quiz no longer exists.');
    if (q.authorId !== this.meRecord().id) throw new CommunityError('forbidden', 'Only the author can change this quiz.');
    return q;
  }

  async updateQuiz(id, patch) {
    const q = this.ownQuiz(id);
    Object.assign(q, normalizeQuiz({ ...q, ...patch }), { updatedAt: Date.now() });
    this.persist();
    return this.decorateQuiz(q);
  }

  async deleteQuiz(id) {
    this.ownQuiz(id);
    const s = this.state;
    const target = quizTarget(id);
    delete s.quizzes[id];
    delete s.ratings[target];
    s.comments = s.comments.filter((c) => c.target !== target);
    for (const g of Object.values(s.groups)) g.quizIds = g.quizIds.filter((x) => x !== id);
    this.persist();
    return true;
  }

  async getQuiz(id) {
    const q = this.state.quizzes[id];
    return q ? this.decorateQuiz(q) : null;
  }

  /** opts: { authorId, query, sort: 'new' | 'top' | 'plays', limit } */
  async listQuizzes({ authorId = null, query = '', sort = 'new', limit = 60 } = {}) {
    const words = cleanText(query, 80).toLowerCase().split(' ').filter(Boolean);
    let list = Object.values(this.state.quizzes)
      .filter((q) => (!authorId || q.authorId === authorId) && !this.state.blocks[q.authorId])
      .map((q) => this.decorateQuiz(q));
    if (words.length) {
      list = list.filter((q) => {
        const hay = [q.title, q.description, q.author.name, q.credit?.name || '', ...q.ids.map((id) => geo.byId.get(id).name)].join(' ').toLowerCase();
        return words.every((w) => hay.includes(w));
      });
    }
    const byNew = (a, b) => b.createdAt - a.createdAt;
    if (sort === 'top') list.sort((a, b) => b.rating.avg - a.rating.avg || b.rating.count - a.rating.count || byNew(a, b));
    else if (sort === 'plays') list.sort((a, b) => b.plays - a.plays || byNew(a, b));
    else list.sort(byNew);
    return list.slice(0, limit);
  }

  async searchQuizzes(query, opts = {}) {
    return this.listQuizzes({ ...opts, query });
  }

  /** Count a play (called when someone launches the quiz). Returns the new total. */
  async recordPlay(id) {
    const q = this.state.quizzes[id];
    if (!q) return 0;
    q.plays = (q.plays || 0) + 1;
    this.persist();
    return q.plays;
  }

  /** A quiz opened from a share link → a copy in "My quizzes", credited to the person who shared it. */
  async saveSharedQuiz(shared) {
    if (this.state.quizzes[shared.id]) return this.decorateQuiz(this.state.quizzes[shared.id]);
    return this.createQuiz({ ...shared });
  }

  /** The saved quiz with the same content as a share link, if any. */
  async findQuizLike(shared) {
    const same = Object.values(this.state.quizzes).find((q) => q.id === shared.id
      || (q.title === shared.title && q.type === shared.type && q.ids.join() === shared.ids.join()));
    return same ? this.decorateQuiz(same) : null;
  }

  /* ---------------------------------------------------------------- ratings */

  async getRating(target) {
    return this.ratingOf(target);
  }

  /** stars 1–5, or 0 to clear your rating. One rating per user per target. */
  async rate(target, stars) {
    const n = Math.round(Number(stars));
    if (!(n >= 0 && n <= 5)) throw new CommunityError('invalid', 'Ratings go from 1 to 5.');
    const me = this.meRecord().id;
    const r = (this.state.ratings[target] ||= {});
    if (n) r[me] = n;
    else delete r[me];
    this.persist();
    return this.ratingOf(target);
  }

  /* ---------------------------------------------------------------- comments */

  decorateComment(c) {
    return { ...clone(c), author: clone(this.profileOf(c.authorId)), isMine: c.authorId === this.meRecord().id };
  }

  /** Top-level comments (oldest first) each with `replies` (oldest first). Blocked authors are hidden. */
  async listComments(target) {
    const all = this.state.comments.filter((c) => c.target === target && !this.state.blocks[c.authorId]);
    const tops = all.filter((c) => !c.parentId).sort((a, b) => a.createdAt - b.createdAt);
    return tops.map((c) => ({
      ...this.decorateComment(c),
      replies: all.filter((r) => r.parentId === c.id).sort((a, b) => a.createdAt - b.createdAt).map((r) => this.decorateComment(r)),
    }));
  }

  async countComments(target) {
    return this.state.comments.filter((c) => c.target === target && !c.deleted && !this.state.blocks[c.authorId]).length;
  }

  async countCommentsMany(targets) {
    const out = {};
    for (const t of targets) out[t] = await this.countComments(t);
    return out;
  }

  /** Replies are one level deep: replying to a reply attaches to its parent. */
  async addComment(target, body, { parentId = null } = {}) {
    const text = cleanText(body, LIMITS.comment, { multiline: true });
    if (!text) throw new CommunityError('invalid', 'Write something first.');
    let parent = null;
    if (parentId) {
      parent = this.state.comments.find((c) => c.id === parentId && c.target === target);
      if (!parent) throw new CommunityError('not-found', 'That comment was deleted.');
      if (parent.parentId) parent = this.state.comments.find((c) => c.id === parent.parentId) || parent;
    }
    const c = { id: uid('c'), target, parentId: parent ? parent.id : null, authorId: this.meRecord().id, body: text, createdAt: Date.now(), deleted: false };
    this.state.comments.push(c);
    this.persist();
    return this.decorateComment(c);
  }

  /** Own comments only. A comment with replies keeps a "deleted" placeholder so the replies stay readable. */
  async deleteComment(id) {
    const s = this.state;
    const c = s.comments.find((x) => x.id === id);
    if (!c) throw new CommunityError('not-found', 'That comment was already deleted.');
    if (c.authorId !== this.meRecord().id) throw new CommunityError('forbidden', 'You can only delete your own comments.');
    const hasReplies = s.comments.some((x) => x.parentId === id);
    if (hasReplies) Object.assign(c, { deleted: true, body: '' });
    else s.comments = s.comments.filter((x) => x.id !== id);
    if (c.parentId) {
      const parent = s.comments.find((x) => x.id === c.parentId);
      if (parent && parent.deleted && !s.comments.some((x) => x.parentId === parent.id)) s.comments = s.comments.filter((x) => x.id !== parent.id);
    }
    this.persist();
    return true;
  }

  /* ---------------------------------------------------------------- groups */

  decorateGroup(g) {
    const me = this.meRecord().id;
    return {
      ...clone(g),
      memberCount: Object.keys(g.members).length,
      postCount: this.state.posts.filter((p) => p.groupId === g.id).length,
      isMember: !!g.members[me],
      role: g.members[me]?.role || null,
    };
  }

  groupOrThrow(id) {
    const g = this.state.groups[id];
    if (!g) throw new CommunityError('not-found', 'That group no longer exists.');
    return g;
  }

  memberGroup(id) {
    const g = this.groupOrThrow(id);
    if (!g.members[this.meRecord().id]) throw new CommunityError('forbidden', 'Join the group first.');
    return g;
  }

  normalizeGroup(input) {
    const name = cleanText(input.name, LIMITS.groupName);
    if (!name) throw new CommunityError('invalid', 'Give your group a name.');
    return {
      name,
      emoji: GROUP_EMOJI.includes(input.emoji) ? input.emoji : GROUP_EMOJI[0],
      description: cleanText(input.description, LIMITS.groupDescription, { multiline: true }),
    };
  }

  async createGroup(input) {
    const me = this.meRecord().id;
    const now = Date.now();
    const g = { id: uid('g'), ...this.normalizeGroup(input), ownerId: me, createdAt: now, members: { [me]: { role: 'owner', joinedAt: now } }, quizIds: [] };
    this.state.groups[g.id] = g;
    this.persist();
    return this.decorateGroup(g);
  }

  async updateGroup(id, patch) {
    const g = this.groupOrThrow(id);
    if (g.ownerId !== this.meRecord().id) throw new CommunityError('forbidden', 'Only the group owner can edit it.');
    Object.assign(g, this.normalizeGroup({ ...g, ...patch }));
    this.persist();
    return this.decorateGroup(g);
  }

  async deleteGroup(id) {
    const g = this.groupOrThrow(id);
    if (g.ownerId !== this.meRecord().id) throw new CommunityError('forbidden', 'Only the group owner can delete it.');
    this.removeGroup(id);
    this.persist();
    return true;
  }

  removeGroup(id) {
    const s = this.state;
    const postIds = new Set(s.posts.filter((p) => p.groupId === id).map((p) => `post:${p.id}`));
    s.posts = s.posts.filter((p) => p.groupId !== id);
    s.comments = s.comments.filter((c) => !postIds.has(c.target));
    delete s.groups[id];
  }

  async getGroup(id) {
    const g = this.state.groups[id];
    return g ? this.decorateGroup(g) : null;
  }

  /** opts: { mine: true → groups you belong to; false → every group this backend can see; query } */
  async listGroups({ mine = true, query = '' } = {}) {
    const me = this.meRecord().id;
    const q = cleanText(query, 80).toLowerCase();
    return Object.values(this.state.groups)
      .filter((g) => (!mine || g.members[me]) && (!q || `${g.name} ${g.description}`.toLowerCase().includes(q)))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((g) => this.decorateGroup(g));
  }

  async joinGroup(id) {
    const g = this.groupOrThrow(id);
    const me = this.meRecord().id;
    if (!g.members[me]) g.members[me] = { role: 'member', joinedAt: Date.now() };
    this.persist();
    return this.decorateGroup(g);
  }

  /** Leaving hands ownership to the longest-standing member; the last member leaving removes the group. */
  async leaveGroup(id) {
    const g = this.groupOrThrow(id);
    const me = this.meRecord().id;
    if (!g.members[me]) return { deleted: false };
    delete g.members[me];
    const rest = Object.entries(g.members).sort((a, b) => a[1].joinedAt - b[1].joinedAt);
    if (!rest.length) {
      this.removeGroup(id);
      this.persist();
      return { deleted: true };
    }
    if (g.ownerId === me) {
      g.ownerId = rest[0][0];
      rest[0][1].role = 'owner';
    }
    this.persist();
    return { deleted: false };
  }

  async listMembers(groupId) {
    const g = this.groupOrThrow(groupId);
    return Object.entries(g.members)
      .filter(([u]) => !this.state.blocks[u])
      .sort((a, b) => a[1].joinedAt - b[1].joinedAt)
      .map(([u, m]) => ({ ...clone(this.profileOf(u)), role: m.role, joinedAt: m.joinedAt, isMe: u === this.meRecord().id }));
  }

  async listPosts(groupId) {
    this.groupOrThrow(groupId);
    const me = this.meRecord().id;
    return this.state.posts
      .filter((p) => p.groupId === groupId && !this.state.blocks[p.authorId])
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((p) => ({
        ...clone(p),
        author: clone(this.profileOf(p.authorId)),
        isMine: p.authorId === me,
        commentCount: this.state.comments.filter((c) => c.target === `post:${p.id}` && !c.deleted).length,
      }));
  }

  async addPost(groupId, body) {
    this.memberGroup(groupId);
    const text = cleanText(body, LIMITS.post, { multiline: true });
    if (!text) throw new CommunityError('invalid', 'Write something first.');
    const p = { id: uid('p'), groupId, authorId: this.meRecord().id, body: text, createdAt: Date.now() };
    this.state.posts.push(p);
    this.persist();
    return { ...clone(p), author: clone(this.profileOf(p.authorId)), isMine: true, commentCount: 0 };
  }

  /** Authors delete their posts; group owners can remove any post. */
  async deletePost(postId) {
    const s = this.state;
    const p = s.posts.find((x) => x.id === postId);
    if (!p) throw new CommunityError('not-found', 'That post was already deleted.');
    const me = this.meRecord().id;
    const g = s.groups[p.groupId];
    if (p.authorId !== me && (!g || g.ownerId !== me)) throw new CommunityError('forbidden', 'You can only delete your own posts.');
    s.posts = s.posts.filter((x) => x.id !== postId);
    s.comments = s.comments.filter((c) => c.target !== `post:${postId}`);
    this.persist();
    return true;
  }

  /* group chat (on this device, the chat is the group's posts) */

  async listChat(groupId, { after = 0 } = {}) {
    this.groupOrThrow(groupId);
    const me = this.meRecord().id;
    return this.state.posts
      .filter((p) => p.groupId === groupId && p.createdAt > after && !this.state.blocks[p.authorId])
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((p) => ({ ...clone(p), author: clone(this.profileOf(p.authorId)), isMine: p.authorId === me }));
  }

  async sendChat(groupId, body) {
    const p = await this.addPost(groupId, body);
    return { id: p.id, groupId, authorId: p.authorId, body: p.body, createdAt: p.createdAt, author: p.author, isMine: true };
  }

  deleteChat(id) {
    return this.deletePost(id);
  }

  async markGroupRead() {
    return true;
  }

  /** Invites need the server: nobody else can reach this device. */
  async groupInviteCode() {
    return null;
  }

  async joinWithCode() {
    throw new CommunityError('offline', 'Invite links work once Borderline Curious is connected to its community server.');
  }

  async unreadSummary() {
    return { messages: await this.unreadCount(), groups: 0 };
  }

  localQuizzes() {
    return [];
  }

  async uploadLocalQuizzes() {
    return 0;
  }

  async shareQuizToGroup(groupId, quizId) {
    const g = this.memberGroup(groupId);
    if (!this.state.quizzes[quizId]) throw new CommunityError('not-found', 'That quiz no longer exists.');
    if (!g.quizIds.includes(quizId)) g.quizIds.unshift(quizId);
    this.persist();
    return true;
  }

  async unshareQuizFromGroup(groupId, quizId) {
    const g = this.memberGroup(groupId);
    g.quizIds = g.quizIds.filter((x) => x !== quizId);
    this.persist();
    return true;
  }

  async listGroupQuizzes(groupId) {
    const g = this.groupOrThrow(groupId);
    return g.quizIds.map((id) => this.state.quizzes[id]).filter(Boolean).map((q) => this.decorateQuiz(q));
  }

  /* ---------------------------------------------------------------- direct messages */

  unreadIn(conv) {
    const me = this.meRecord().id;
    const seen = conv.readAt?.[me] || 0;
    return this.state.messages.filter((m) => m.conversationId === conv.id && m.authorId !== me && m.createdAt > seen).length;
  }

  decorateConversation(conv) {
    const me = this.meRecord().id;
    const msgs = this.state.messages.filter((m) => m.conversationId === conv.id).sort((a, b) => a.createdAt - b.createdAt);
    const otherId = conv.memberIds.find((u) => u !== me) || me;
    return {
      ...clone(conv),
      other: clone(this.profileOf(otherId)),
      last: msgs.length ? clone(msgs[msgs.length - 1]) : null,
      unread: this.unreadIn(conv),
      blocked: !!this.state.blocks[otherId],
    };
  }

  conversationOrThrow(id) {
    const conv = this.state.conversations[id];
    if (!conv || !conv.memberIds.includes(this.meRecord().id)) throw new CommunityError('not-found', 'That conversation does not exist.');
    return conv;
  }

  async listConversations() {
    return Object.values(this.state.conversations)
      .filter((c) => c.memberIds.includes(this.meRecord().id))
      .map((c) => this.decorateConversation(c))
      .filter((c) => !c.blocked)
      .sort((a, b) => (b.last?.createdAt || b.createdAt) - (a.last?.createdAt || a.createdAt));
  }

  async getConversation(id) {
    const conv = this.state.conversations[id];
    return conv && conv.memberIds.includes(this.meRecord().id) ? this.decorateConversation(conv) : null;
  }

  /** Needs the community server: other players' inboxes do not live on this device. */
  async startConversation() {
    throw new CommunityError('offline', 'Direct messages go live when Borderline Curious is connected to a community server.');
  }

  async listMessages(conversationId) {
    this.conversationOrThrow(conversationId);
    const me = this.meRecord().id;
    return this.state.messages
      .filter((m) => m.conversationId === conversationId)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((m) => ({ ...clone(m), isMine: m.authorId === me }));
  }

  async sendMessage(conversationId, body) {
    const conv = this.conversationOrThrow(conversationId);
    const text = cleanText(body, LIMITS.message, { multiline: true });
    if (!text) throw new CommunityError('invalid', 'Write something first.');
    const me = this.meRecord().id;
    const m = { id: uid('m'), conversationId, authorId: me, body: text, createdAt: Date.now() };
    this.state.messages.push(m);
    conv.readAt = { ...(conv.readAt || {}), [me]: m.createdAt };
    this.persist();
    return { ...clone(m), isMine: true };
  }

  async markRead(conversationId) {
    const conv = this.conversationOrThrow(conversationId);
    if (!this.unreadIn(conv)) return true;
    conv.readAt = { ...(conv.readAt || {}), [this.meRecord().id]: Date.now() };
    this.persist();
    return true;
  }

  async unreadCount() {
    return Object.values(this.state.conversations)
      .filter((c) => c.memberIds.includes(this.meRecord().id) && !this.state.blocks[c.memberIds.find((u) => u !== this.meRecord().id)])
      .reduce((n, c) => n + this.unreadIn(c), 0);
  }

  /* ---------------------------------------------------------------- safety */

  /** kind: 'quiz' | 'comment' | 'post' | 'message' | 'user' | 'group'. Stored until a server can review it. */
  async report({ kind, targetId, reason, note = '' }) {
    const reasons = REPORT_REASONS.map(([k]) => k);
    if (!['quiz', 'comment', 'post', 'message', 'user', 'group'].includes(kind) || !targetId) throw new CommunityError('invalid', 'Nothing to report.');
    const r = { id: uid('r'), kind, targetId: String(targetId), reason: reasons.includes(reason) ? reason : 'other', note: cleanText(note, LIMITS.reportNote, { multiline: true }), createdAt: Date.now() };
    this.state.reports.push(r);
    this.persist();
    return { id: r.id, delivered: this.isOnline };
  }

  async block(userId) {
    if (!userId || userId === this.meRecord().id) throw new CommunityError('invalid', 'You cannot block yourself.');
    this.state.blocks[userId] = Date.now();
    this.persist();
    return true;
  }

  async unblock(userId) {
    delete this.state.blocks[userId];
    this.persist();
    return true;
  }

  async listBlocked() {
    return Object.keys(this.state.blocks).map((u) => clone(this.profileOf(u)));
  }
}

export const backend = SERVER ? new OnlineBackend() : new LocalBackend();
