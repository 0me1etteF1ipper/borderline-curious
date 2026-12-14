/**
 * OnlineBackend: the community on the server (Supabase, supabase/schema.sql), with the same methods and return
 * shapes as LocalBackend in ./backend.js, plus what only makes sense online (people, invites, unread counts).
 * backend.js picks it when a server is configured (js/core/config.js). Reading public things works signed out;
 * anything that writes needs an account and throws CommunityError('auth') so the views can offer to sign in.
 *
 * Talks to the server only through account.rest()/account.rpc() (js/core/account.js). Times come back as ISO
 * strings and are turned into milliseconds, like the local backend's.
 */
import { account } from '../core/account.js';
import { geo } from '../core/data.js';
import {
  CommunityError, LIMITS, AVATAR_EMOJI, AVATAR_COLORS, GROUP_EMOJI, REPORT_REASONS, cleanText, normalizeQuiz,
} from './backend.js';

const ms = (iso) => (iso ? Date.parse(iso) : 0);
const list = (ids) => `(${ids.map((x) => `"${String(x).replace(/"/g, '')}"`).join(',')})`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A function, not a constant: backend.js and this file import each other, so its exports aren't ready at load time.
const guest = () => ({ id: null, name: 'Guest', avatar: AVATAR_EMOJI[0], color: AVATAR_COLORS[0], bio: '', country: null, showProgress: true, createdAt: 0, isGuest: true });
const UNKNOWN = (id) => ({ id, name: 'Unknown player', avatar: '❔', color: 'blue', bio: '', country: null, createdAt: 0 });

function toError(e) {
  if (e instanceof CommunityError) return e;
  const code = e && e.code === 'rate' ? 'invalid' : e && e.code === 'server' ? 'offline' : (e && e.code) || 'offline';
  return new CommunityError(code, (e && e.message) || 'Something went wrong.');
}

function profileFrom(row, meId = null) {
  if (!row) return null;
  const mine = row.id === meId;
  return {
    id: row.id, name: row.name, avatar: row.avatar, color: row.color, bio: row.bio || '', country: row.country || null,
    showProgress: row.show_progress !== false, createdAt: ms(row.created_at),
    summary: row.show_progress !== false || mine ? row.summary || {} : {},
  };
}

export class OnlineBackend {
  constructor() {
    this.mode = 'online';
    this.isOnline = true;
    this.listeners = new Set();
    this.profiles = new Map(); // id → profile (display info cache)
    this.me = null;
    this.blocked = null; // Set of ids, loaded on demand
    account.on('change', () => {
      this.me = null;
      this.blocked = null;
      this.emit();
    });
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

  get signedIn() {
    return account.signedIn;
  }

  /** Run a server call, turning account errors into CommunityErrors. */
  async call(fn) {
    try {
      return await fn();
    } catch (e) {
      throw toError(e);
    }
  }

  needUser(what = 'do that') {
    const u = account.user;
    if (!u) throw new CommunityError('auth', `Sign in to ${what}.`);
    return u.id;
  }

  rest(path, opts) {
    return this.call(() => account.rest(path, opts));
  }

  rpc(name, args) {
    return this.call(() => account.rpc(name, args));
  }

  /* ---------------------------------------------------------------- profiles */

  async withProfiles(ids) {
    const missing = [...new Set(ids.filter((id) => id && !this.profiles.has(id)))];
    for (let i = 0; i < missing.length; i += 80) {
      const rows = await this.rest(`profiles?select=*&id=in.${list(missing.slice(i, i + 80))}`);
      for (const r of rows || []) this.profiles.set(r.id, profileFrom(r, account.user?.id));
    }
  }

  profileOf(id) {
    const p = this.profiles.get(id) || UNKNOWN(id);
    return { id: p.id, name: p.name, avatar: p.avatar, color: p.color };
  }

  async blockedIds() {
    if (!account.signedIn) return new Set();
    if (!this.blocked) {
      const rows = await this.rest('blocks?select=blocked_id');
      this.blocked = new Set((rows || []).map((r) => r.blocked_id));
    }
    return this.blocked;
  }

  async getMe() {
    const u = account.user;
    if (!u) return guest();
    if (!this.me) {
      const rows = await this.rest(`profiles?select=*&id=eq.${u.id}`);
      const p = profileFrom(rows && rows[0], u.id);
      if (!p) return { ...guest(), id: u.id, name: 'Explorer', email: u.email, isGuest: false };
      this.profiles.set(p.id, p);
      this.me = p;
    }
    return { ...this.me, email: u.email, isGuest: false };
  }

  async updateMe(patch) {
    const uid = this.needUser('save your profile');
    const body = {};
    if ('name' in patch) {
      const name = cleanText(patch.name, LIMITS.name);
      if (!name) throw new CommunityError('invalid', 'Your display name cannot be empty.');
      body.name = name;
    }
    if ('avatar' in patch && AVATAR_EMOJI.includes(patch.avatar)) body.avatar = patch.avatar;
    if ('color' in patch && AVATAR_COLORS.includes(patch.color)) body.color = patch.color;
    if ('bio' in patch) body.bio = cleanText(patch.bio, LIMITS.bio, { multiline: true });
    if ('country' in patch) body.country = patch.country && geo.byId.has(patch.country) ? patch.country : null;
    if ('showProgress' in patch) body.show_progress = !!patch.showProgress;
    const rows = await this.rest(`profiles?id=eq.${uid}`, { method: 'PATCH', body, prefer: 'return=representation' });
    this.me = profileFrom(rows && rows[0], uid);
    if (this.me) this.profiles.set(uid, this.me);
    this.emit();
    return this.getMe();
  }

  async getProfile(userId) {
    if (!UUID.test(String(userId))) return null;
    const rows = await this.rest(`profiles?select=*&id=eq.${userId}`);
    const p = profileFrom(rows && rows[0], account.user?.id);
    if (p) this.profiles.set(p.id, p);
    return p;
  }

  async getStats(userId) {
    const id = userId || account.user?.id;
    if (!id) return { quizzes: 0, comments: 0, groups: 0, posts: 0, ratings: 0 };
    return this.rpc('profile_stats', { uid: id });
  }

  /** Players by name (newest first when the search is empty). Blocked players are left out. */
  async searchPeople(query = '') {
    const q = cleanText(query, 40).replace(/[*,()%"\\]/g, '');
    const path = q ? `profiles?select=*&name=ilike.*${encodeURIComponent(q)}*&order=name.asc&limit=40` : 'profiles?select=*&order=created_at.desc&limit=40';
    const [rows, blocked] = await Promise.all([this.rest(path), this.blockedIds()]);
    const me = account.user?.id;
    return (rows || []).filter((r) => !blocked.has(r.id)).map((r) => {
      const p = profileFrom(r, me);
      this.profiles.set(p.id, p);
      return { ...p, isMe: p.id === me };
    });
  }

  /* ---------------------------------------------------------------- quizzes */

  quizFrom(r) {
    const me = account.user?.id;
    this.profiles.set(r.author_id, { ...(this.profiles.get(r.author_id) || UNKNOWN(r.author_id)), id: r.author_id, name: r.author_name, avatar: r.author_avatar, color: r.author_color });
    return {
      id: r.id, authorId: r.author_id, title: r.title, description: r.description || '', type: r.type, mode: r.mode,
      ids: (r.ids || []).filter((id) => geo.byId.has(id)), timer: r.timer, credit: r.credit || null, visibility: r.visibility,
      plays: r.plays || 0, createdAt: ms(r.created_at), updatedAt: ms(r.updated_at),
      author: { id: r.author_id, name: r.author_name, avatar: r.author_avatar, color: r.author_color },
      isMine: r.author_id === me,
      rating: { avg: Number(r.rating_avg) || 0, count: Number(r.rating_count) || 0, mine: Number(r.rating_mine) || 0 },
      commentCount: Number(r.comment_count) || 0,
    };
  }

  async createQuiz(input) {
    this.needUser('publish quizzes');
    const data = normalizeQuiz(input);
    const credit = input.credit && input.credit.name
      ? { name: cleanText(input.credit.name, LIMITS.name), avatar: input.credit.avatar || AVATAR_EMOJI[0], color: input.credit.color || AVATAR_COLORS[0] }
      : null;
    const visibility = ['public', 'unlisted', 'private'].includes(input.visibility) ? input.visibility : 'public';
    const rows = await this.rest('quizzes', { method: 'POST', body: { ...data, credit, visibility }, prefer: 'return=representation' });
    this.emit();
    return this.getQuiz(rows[0].id);
  }

  async updateQuiz(id, patch) {
    this.needUser('edit quizzes');
    const current = await this.getQuiz(id);
    if (!current) throw new CommunityError('not-found', 'That quiz no longer exists.');
    if (!current.isMine) throw new CommunityError('forbidden', 'Only the author can change this quiz.');
    const body = normalizeQuiz({ ...current, ...patch });
    if (patch.visibility && ['public', 'unlisted', 'private'].includes(patch.visibility)) body.visibility = patch.visibility;
    await this.rest(`quizzes?id=eq.${id}`, { method: 'PATCH', body });
    this.emit();
    return this.getQuiz(id);
  }

  async deleteQuiz(id) {
    this.needUser('delete quizzes');
    await this.rest(`quizzes?id=eq.${id}`, { method: 'DELETE' }); // its comments and ratings go too (a trigger)
    this.emit();
    return true;
  }

  async getQuiz(id) {
    if (!UUID.test(String(id))) return null;
    const rows = await this.rest(`quiz_feed?select=*&id=eq.${id}`);
    return rows && rows[0] ? this.quizFrom(rows[0]) : null;
  }

  /** opts: { authorId, query, sort: 'new' | 'top' | 'plays', limit } */
  async listQuizzes({ authorId = null, query = '', sort = 'new', limit = 60 } = {}) {
    const p = ['select=*'];
    if (authorId) p.push(`author_id=eq.${authorId}`);
    if (!authorId || authorId !== account.user?.id) p.push('visibility=eq.public');
    const words = cleanText(query, 80).toLowerCase().split(' ').map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean).slice(0, 5);
    if (words.length) {
      const ors = words.map((w) => {
        const parts = [`title.ilike.*${w}*`, `description.ilike.*${w}*`, `author_name.ilike.*${w}*`];
        const country = w.length >= 3 ? geo.countries.find((c) => c.name.toLowerCase().startsWith(w)) : null;
        if (country) parts.push(`ids.cs.{${country.id}}`);
        return `or(${parts.join(',')})`;
      });
      p.push(`and=(${ors.join(',')})`);
    }
    const order = sort === 'top' ? 'rating_avg.desc,rating_count.desc,created_at.desc' : sort === 'plays' ? 'plays.desc,created_at.desc' : 'created_at.desc';
    p.push(`order=${order}`, `limit=${Math.min(200, limit)}`);
    const [rows, blocked] = await Promise.all([this.rest(`quiz_feed?${p.join('&')}`), this.blockedIds()]);
    return (rows || []).filter((r) => !blocked.has(r.author_id)).map((r) => this.quizFrom(r));
  }

  searchQuizzes(query, opts = {}) {
    return this.listQuizzes({ ...opts, query });
  }

  async recordPlay(id) {
    if (!UUID.test(String(id))) return 0;
    return (await this.rpc('record_play', { quiz: id }).catch(() => 0)) || 0;
  }

  /** A quiz opened from a share link → your own copy, credited to whoever shared it. */
  async saveSharedQuiz(shared) {
    const same = await this.findQuizLike(shared);
    if (same) return same;
    const { id, ...rest } = shared; // eslint-disable-line no-unused-vars
    return this.createQuiz({ ...rest, visibility: 'private' });
  }

  async findQuizLike(shared) {
    if (!account.signedIn) return null;
    const rows = await this.rest(`quiz_feed?select=*&author_id=eq.${account.user.id}&title=eq.${encodeURIComponent(shared.title)}&type=eq.${shared.type}`);
    const same = (rows || []).find((r) => (r.ids || []).join() === shared.ids.join());
    return same ? this.quizFrom(same) : null;
  }

  /** This device's quizzes from before the account (local mode), to upload once. */
  localQuizzes() {
    try {
      const s = JSON.parse(localStorage.getItem('orbis.community.v1') || 'null');
      if (!s || !s.meId) return [];
      return Object.values(s.quizzes || {}).filter((q) => q.authorId === s.meId && !s.uploaded?.[q.id]);
    } catch {
      return [];
    }
  }

  /** Upload them as public quizzes; each one is marked so it is never uploaded twice. */
  async uploadLocalQuizzes() {
    this.needUser('upload quizzes');
    let n = 0;
    for (const q of this.localQuizzes()) {
      await this.createQuiz({ title: q.title, description: q.description, type: q.type, ids: q.ids, timer: q.timer, credit: q.credit });
      try {
        const s = JSON.parse(localStorage.getItem('orbis.community.v1'));
        s.uploaded = { ...(s.uploaded || {}), [q.id]: Date.now() };
        localStorage.setItem('orbis.community.v1', JSON.stringify(s));
      } catch {
        /* storage blocked: worst case it is offered again */
      }
      n++;
    }
    return n;
  }

  /* ---------------------------------------------------------------- ratings */

  async getRating(target) {
    const r = await this.rpc('rating_of', { t: target });
    return { avg: Number(r?.avg) || 0, count: Number(r?.count) || 0, mine: Number(r?.mine) || 0 };
  }

  async rate(target, stars) {
    const uid = this.needUser('rate quizzes');
    const n = Math.round(Number(stars));
    if (!(n >= 0 && n <= 5)) throw new CommunityError('invalid', 'Ratings go from 1 to 5.');
    const t = encodeURIComponent(target);
    if (n) await this.rest('ratings?on_conflict=target,user_id', { method: 'POST', body: { target, user_id: uid, stars: n }, prefer: 'resolution=merge-duplicates' });
    else await this.rest(`ratings?target=eq.${t}&user_id=eq.${uid}`, { method: 'DELETE' });
    this.emit();
    return this.getRating(target);
  }

  /* ---------------------------------------------------------------- comments */

  commentFrom(r) {
    return {
      id: r.id, target: r.target, parentId: r.parent_id, authorId: r.author_id, body: r.body, deleted: !!r.deleted,
      createdAt: ms(r.created_at), author: this.profileOf(r.author_id), isMine: r.author_id === account.user?.id,
    };
  }

  async listComments(target) {
    const [rows, blocked] = await Promise.all([
      this.rest(`comments?select=*&target=eq.${encodeURIComponent(target)}&order=created_at.asc&limit=500`), this.blockedIds()]);
    const all = (rows || []).filter((c) => !blocked.has(c.author_id));
    await this.withProfiles(all.map((c) => c.author_id));
    const tops = all.filter((c) => !c.parent_id);
    return tops.map((c) => ({
      ...this.commentFrom(c),
      replies: all.filter((r) => r.parent_id === c.id).map((r) => this.commentFrom(r)),
    }));
  }

  async countComments(target) {
    return (await this.countCommentsMany([target]))[target] || 0;
  }

  /** { target → count } for many targets in one request. */
  async countCommentsMany(targets) {
    const rows = await this.rpc('comment_counts', { targets });
    const out = {};
    for (const r of rows || []) out[r.target] = Number(r.n) || 0;
    return out;
  }

  async addComment(target, body, { parentId = null } = {}) {
    this.needUser('comment');
    const text = cleanText(body, LIMITS.comment, { multiline: true });
    if (!text) throw new CommunityError('invalid', 'Write something first.');
    let parent = parentId;
    if (parentId) {
      const rows = await this.rest(`comments?select=id,parent_id&id=eq.${parentId}`);
      if (!rows || !rows[0]) throw new CommunityError('not-found', 'That comment was deleted.');
      parent = rows[0].parent_id || rows[0].id;
    }
    const rows = await this.rest('comments', { method: 'POST', body: { target, body: text, parent_id: parent || null }, prefer: 'return=representation' });
    await this.withProfiles([rows[0].author_id]);
    this.emit();
    return this.commentFrom(rows[0]);
  }

  /** Own comments only. A comment with replies keeps a "deleted" placeholder so the replies stay readable. */
  async deleteComment(id) {
    this.needUser('delete comments');
    const rows = await this.rest(`comments?select=id,parent_id&id=eq.${id}`);
    if (!rows || !rows[0]) throw new CommunityError('not-found', 'That comment was already deleted.');
    const replies = await this.rest(`comments?select=id&parent_id=eq.${id}&limit=1`);
    if (replies && replies.length) await this.rest(`comments?id=eq.${id}`, { method: 'PATCH', body: { deleted: true, body: '' } });
    else await this.rest(`comments?id=eq.${id}`, { method: 'DELETE' });
    this.emit();
    return true;
  }

  /* ---------------------------------------------------------------- groups */

  groupFrom(r) {
    return {
      id: r.id, name: r.name, emoji: r.emoji, description: r.description || '', visibility: r.visibility, ownerId: r.owner_id,
      createdAt: ms(r.created_at), memberCount: Number(r.member_count) || 0, postCount: Number(r.message_count) || 0,
      isMember: !!r.my_role, role: r.my_role || null, unread: Number(r.unread) || 0, lastMessageAt: ms(r.last_message_at),
    };
  }

  normalizeGroup(input) {
    const name = cleanText(input.name, LIMITS.groupName);
    if (!name) throw new CommunityError('invalid', 'Give your group a name.');
    return {
      name,
      emoji: GROUP_EMOJI.includes(input.emoji) ? input.emoji : GROUP_EMOJI[0],
      description: cleanText(input.description, LIMITS.groupDescription, { multiline: true }),
      visibility: input.visibility === 'public' ? 'public' : 'private',
    };
  }

  async createGroup(input) {
    this.needUser('start a group');
    const rows = await this.rest('groups', { method: 'POST', body: this.normalizeGroup(input), prefer: 'return=representation' });
    this.emit();
    return this.getGroup(rows[0].id);
  }

  async updateGroup(id, patch) {
    this.needUser('edit groups');
    const g = await this.getGroup(id);
    if (!g) throw new CommunityError('not-found', 'That group no longer exists.');
    await this.rest(`groups?id=eq.${id}`, { method: 'PATCH', body: this.normalizeGroup({ ...g, ...patch }) });
    this.emit();
    return this.getGroup(id);
  }

  async deleteGroup(id) {
    this.needUser('delete groups');
    await this.rest(`groups?id=eq.${id}`, { method: 'DELETE' });
    this.emit();
    return true;
  }

  async getGroup(id) {
    if (!UUID.test(String(id))) return null;
    const rows = await this.rest(`group_cards?select=*&id=eq.${id}`);
    return rows && rows[0] ? this.groupFrom(rows[0]) : null;
  }

  /** opts: { mine: true → groups you belong to; false → public groups to discover; query } */
  async listGroups({ mine = true, query = '' } = {}) {
    if (mine && !account.signedIn) return [];
    const p = ['select=*'];
    if (mine) p.push('my_role=not.is.null', 'order=last_message_at.desc.nullslast,created_at.desc');
    else p.push('visibility=eq.public', 'order=created_at.desc');
    const q = cleanText(query, 40).replace(/[*,()%"\\]/g, '');
    if (q) p.push(`name=ilike.*${encodeURIComponent(q)}*`);
    p.push('limit=100');
    const rows = await this.rest(`group_cards?${p.join('&')}`);
    return (rows || []).map((r) => this.groupFrom(r));
  }

  async joinGroup(id) {
    this.needUser('join groups');
    await this.rpc('join_group', { gid: id });
    this.emit();
    return this.getGroup(id);
  }

  async joinWithCode(code) {
    this.needUser('join groups');
    const clean = String(code).trim().toLowerCase();
    if (!/^[0-9a-f]{8,32}$/.test(clean)) throw new CommunityError('not-found', 'That invite link does not work. Ask for a new one.');
    const gid = await this.rpc('join_group', { code: clean });
    this.emit();
    return this.getGroup(gid);
  }

  async leaveGroup(id) {
    this.needUser('leave groups');
    const deleted = await this.rpc('leave_group', { gid: id });
    this.emit();
    return { deleted: !!deleted };
  }

  /** Members with their public learning summary (the group leaderboard). */
  async listMembers(groupId) {
    const [rows, blocked] = await Promise.all([this.rpc('group_roster', { gid: groupId }), this.blockedIds()]);
    const me = account.user?.id;
    return (rows || []).filter((r) => !blocked.has(r.id)).map((r) => {
      this.profiles.set(r.id, { ...(this.profiles.get(r.id) || {}), id: r.id, name: r.name, avatar: r.avatar, color: r.color });
      return { id: r.id, name: r.name, avatar: r.avatar, color: r.color, country: r.country, summary: r.summary || {}, role: r.role, joinedAt: ms(r.joined_at), isMe: r.id === me };
    });
  }

  /** The invite code members can share (a link: #/join/<code>). */
  async groupInviteCode(groupId) {
    return (await this.rpc('group_invite', { gid: groupId })) || null;
  }

  /* group chat */

  chatFrom(r) {
    return { id: r.id, groupId: r.group_id, authorId: r.author_id, body: r.body, createdAt: ms(r.created_at), author: this.profileOf(r.author_id), isMine: r.author_id === account.user?.id };
  }

  /** The latest messages, oldest first; with `after` (ms) only newer ones. */
  async listChat(groupId, { after = 0, limit = 100 } = {}) {
    const since = after ? `&created_at=gt.${encodeURIComponent(new Date(after).toISOString())}` : '';
    const [rows, blocked] = await Promise.all([
      this.rest(`group_messages?select=*&group_id=eq.${groupId}${since}&order=created_at.desc&limit=${limit}`), this.blockedIds()]);
    const kept = (rows || []).filter((r) => !blocked.has(r.author_id)).reverse();
    await this.withProfiles(kept.map((r) => r.author_id));
    return kept.map((r) => this.chatFrom(r));
  }

  async sendChat(groupId, body) {
    this.needUser('chat');
    const text = cleanText(body, LIMITS.post, { multiline: true });
    if (!text) throw new CommunityError('invalid', 'Write something first.');
    const rows = await this.rest('group_messages', { method: 'POST', body: { group_id: groupId, body: text }, prefer: 'return=representation' });
    await this.withProfiles([rows[0].author_id]);
    return this.chatFrom(rows[0]);
  }

  async deleteChat(id) {
    this.needUser('delete messages');
    await this.rest(`group_messages?id=eq.${id}`, { method: 'DELETE' });
    return true;
  }

  async markGroupRead(groupId, at = Date.now()) {
    if (!account.signedIn) return true;
    await this.rest(`group_members?group_id=eq.${groupId}&user_id=eq.${account.user.id}`, { method: 'PATCH', body: { last_read_at: new Date(at).toISOString() } });
    this.emit();
    return true;
  }

  /* shared quizzes */

  async shareQuizToGroup(groupId, quizId) {
    this.needUser('share quizzes');
    await this.rest('group_quizzes?on_conflict=group_id,quiz_id', { method: 'POST', body: { group_id: groupId, quiz_id: quizId }, prefer: 'resolution=ignore-duplicates' });
    return true;
  }

  async unshareQuizFromGroup(groupId, quizId) {
    this.needUser('change shared quizzes');
    await this.rest(`group_quizzes?group_id=eq.${groupId}&quiz_id=eq.${quizId}`, { method: 'DELETE' });
    return true;
  }

  async listGroupQuizzes(groupId) {
    const links = await this.rest(`group_quizzes?select=quiz_id&group_id=eq.${groupId}&order=created_at.desc`);
    const ids = (links || []).map((l) => l.quiz_id);
    if (!ids.length) return [];
    const rows = await this.rest(`quiz_feed?select=*&id=in.${list(ids)}`);
    const byId = new Map((rows || []).map((r) => [r.id, this.quizFrom(r)]));
    return ids.map((id) => byId.get(id)).filter(Boolean);
  }

  /* ---------------------------------------------------------------- direct messages */

  async listConversations() {
    if (!account.signedIn) return [];
    const rows = await this.rpc('my_conversations', {});
    return (rows || []).filter((c) => !c.blocked).map((c) => {
      this.profiles.set(c.other.id, { ...(this.profiles.get(c.other.id) || {}), ...c.other });
      return {
        id: c.id, createdAt: ms(c.created_at), other: c.other, unread: Number(c.unread) || 0, blocked: false,
        last: c.last ? { id: c.last.id, authorId: c.last.author_id, body: c.last.body, createdAt: ms(c.last.created_at) } : null,
      };
    });
  }

  async getConversation(id) {
    return (await this.listConversations()).find((c) => c.id === id) || null;
  }

  /** Open (or create) the conversation with another player. Returns its id. */
  async startConversation(userId) {
    this.needUser('send messages');
    const id = await this.rpc('start_conversation', { other: userId });
    this.emit();
    return id;
  }

  async listMessages(conversationId, { after = 0 } = {}) {
    const since = after ? `&created_at=gt.${encodeURIComponent(new Date(after).toISOString())}` : '';
    const rows = await this.rest(`messages?select=*&conversation_id=eq.${conversationId}${since}&order=created_at.desc&limit=300`);
    const me = account.user?.id;
    return (rows || []).reverse().map((m) => ({ id: m.id, conversationId: m.conversation_id, authorId: m.author_id, body: m.body, createdAt: ms(m.created_at), isMine: m.author_id === me }));
  }

  async sendMessage(conversationId, body) {
    this.needUser('send messages');
    const text = cleanText(body, LIMITS.message, { multiline: true });
    if (!text) throw new CommunityError('invalid', 'Write something first.');
    const rows = await this.rest('messages', { method: 'POST', body: { conversation_id: conversationId, body: text }, prefer: 'return=representation' });
    const m = rows[0];
    this.emit();
    return { id: m.id, conversationId, authorId: m.author_id, body: m.body, createdAt: ms(m.created_at), isMine: true };
  }

  async markRead(conversationId, at = Date.now()) {
    if (!account.signedIn) return true;
    await this.rest(`conversation_members?conversation_id=eq.${conversationId}&user_id=eq.${account.user.id}`, { method: 'PATCH', body: { last_read_at: new Date(at).toISOString() } });
    this.emit();
    return true;
  }

  async unreadSummary() {
    if (!account.signedIn) return { messages: 0, groups: 0 };
    const r = await this.rpc('unread_summary', {});
    return { messages: Number(r?.messages) || 0, groups: Number(r?.groups) || 0 };
  }

  async unreadCount() {
    return (await this.unreadSummary()).messages;
  }

  /* ---------------------------------------------------------------- safety */

  async report({ kind, targetId, reason, note = '' }) {
    this.needUser('report');
    const reasons = REPORT_REASONS.map(([k]) => k);
    if (!['quiz', 'comment', 'post', 'message', 'user', 'group'].includes(kind) || !targetId) throw new CommunityError('invalid', 'Nothing to report.');
    const rows = await this.rest('reports', {
      method: 'POST', prefer: 'return=representation',
      body: { kind, target_id: String(targetId), reason: reasons.includes(reason) ? reason : 'other', note: cleanText(note, LIMITS.reportNote, { multiline: true }) },
    });
    return { id: rows && rows[0] ? rows[0].id : null, delivered: true };
  }

  async block(userId) {
    const me = this.needUser('block players');
    if (!userId || userId === me) throw new CommunityError('invalid', 'You cannot block yourself.');
    await this.rest('blocks?on_conflict=blocker_id,blocked_id', { method: 'POST', body: { blocked_id: userId }, prefer: 'resolution=ignore-duplicates' });
    this.blocked = null;
    this.emit();
    return true;
  }

  async unblock(userId) {
    this.needUser('unblock players');
    await this.rest(`blocks?blocked_id=eq.${userId}`, { method: 'DELETE' });
    this.blocked = null;
    this.emit();
    return true;
  }

  async listBlocked() {
    const ids = [...(await this.blockedIds())];
    await this.withProfiles(ids);
    return ids.map((id) => this.profileOf(id));
  }
}
