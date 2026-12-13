# Borderline Curious community: going live

Borderline Curious is a static site (GitHub Pages), so today every community feature runs on a **LocalBackend** that keeps
its data in `localStorage` under the key `orbis.community.v1`. Quizzes, ratings, comments, groups, posts, reports
and blocks all work on one device. Share links (`#/quiz/s.<code>`) already work everywhere, because the whole
quiz is packed into the link.

Anything that needs other people (seeing everyone's quizzes, joining someone else's group, direct messages, reports
reaching a moderator) needs a hosted backend. This document describes the plan for **Supabase** (free tier):
a Postgres schema with Row Level Security (RLS), plus which `backend.js` method maps to which table.

> Status: **not connected.** There is no network code yet. The online adapter is a follow-up once a Supabase
> project exists. Nothing in the app calls an external service.

---

## 1. How the code is organised

- `js/community/backend.js` exports `backend`, an object whose methods all return Promises. Every view
  (`js/views/create.js`, `userquiz.js`, `social.js`) talks only to `backend`, never to `localStorage`.
- `backend.mode` is `'local'` or `'online'`. `backend.isOnline` is `false` today. The views use it to choose between
  real features and honest empty states ("Messages go live when Borderline Curious is connected to a community server").
- Errors are `CommunityError` objects with a `code`: `invalid`, `not-found`, `forbidden`, `offline`, `storage`.
  An online adapter should map HTTP/Postgres errors onto the same codes (401/403 → `forbidden`, 404 → `not-found`,
  check-constraint violations → `invalid`, network failures → `offline`).
- Comments and ratings attach to a **target** string:
  - `quiz:<quizId>`: a user-made quiz
  - `builtin:<quizId>`: a built-in Borderline Curious quiz, e.g. `builtin:flags`
  - `post:<postId>`: a group post

### Going live, step by step

1. Create a Supabase project (free tier) and run the SQL in section 2 in the SQL editor.
2. Turn on an auth method under Authentication → Providers. Email magic links are the friendliest. Anonymous
   sign-ins work too if you want "play first, claim an account later".
3. Copy the project URL and the **anon** key. The anon key is safe to ship in a static site *because* every table
   below has RLS enabled. Never ship the `service_role` key.
4. Write `SupabaseBackend` in `js/community/backend.js` with the same method names and return shapes as
   `LocalBackend`, set `mode = 'online'` and `isOnline = true`, and export it as `backend` when a config is present.
   Borderline Curious has a no-new-CDN-libraries rule, so the adapter should call Supabase's REST endpoints with plain `fetch`
   (PostgREST at `/rest/v1/...`, auth at `/auth/v1/...`, RPCs at `/rest/v1/rpc/<name>`) rather than loading
   `supabase-js`. If the team prefers `supabase-js`, agree on that first.
5. Optional: offer "Upload my local quizzes" once a user signs in, by reading `orbis.community.v1` and calling
   `createQuiz` for each local quiz. Share links keep working either way.

---

## 2. Schema (run in the Supabase SQL editor)

```sql
-- =====================================================================
-- Borderline Curious community schema. All tables use Row Level Security.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- profiles
create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  name        text not null default 'Explorer' check (char_length(name) between 1 and 30),
  avatar      text not null default '🧭' check (char_length(avatar) between 1 and 16),
  color       text not null default 'teal'
              check (color in ('teal','blue','violet','pink','rose','orange','amber','lime','gold')),
  bio         text not null default '' check (char_length(bio) <= 160),
  created_at  timestamptz not null default now()
);

-- Every new auth user gets a profile row.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------- quizzes
create table public.quizzes (
  id          uuid primary key default gen_random_uuid(),
  author_id   uuid not null references public.profiles (id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 80),
  description text not null default '' check (char_length(description) <= 500),
  type        text not null check (type in ('list','find','flags','capitals')),
  mode        text check (mode = 'type'),
  ids         text[] not null check (cardinality(ids) between 3 and 197),
  timer       integer check (timer between 30 and 3600),
  credit      jsonb,                       -- { name, avatar, color } when saved from someone's share link
  visibility  text not null default 'public' check (visibility in ('public','unlisted','private')),
  plays       integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  search      tsvector generated always as
              (to_tsvector('simple', title || ' ' || description)) stored
);
create index quizzes_author_idx  on public.quizzes (author_id);
create index quizzes_created_idx on public.quizzes (created_at desc);
create index quizzes_search_idx  on public.quizzes using gin (search);

-- ---------------------------------------------------------------- ratings (one per user per target)
create table public.ratings (
  target      text not null check (target ~ '^(quiz|builtin):'),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  stars       smallint not null check (stars between 1 and 5),
  created_at  timestamptz not null default now(),
  primary key (target, user_id)
);

-- ---------------------------------------------------------------- groups
create table public.groups (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references public.profiles (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 40),
  emoji       text not null default '🌍' check (char_length(emoji) between 1 and 16),
  description text not null default '' check (char_length(description) <= 280),
  visibility  text not null default 'private' check (visibility in ('public','private')),
  invite_code text not null unique default encode(gen_random_bytes(6), 'hex'),
  created_at  timestamptz not null default now()
);

create table public.group_members (
  group_id    uuid not null references public.groups (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  role        text not null default 'member' check (role in ('owner','member')),
  joined_at   timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table public.group_posts (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references public.groups (id) on delete cascade,
  author_id   uuid not null references public.profiles (id) on delete cascade,
  body        text not null check (char_length(body) between 1 and 2000),
  created_at  timestamptz not null default now()
);
create index group_posts_group_idx on public.group_posts (group_id, created_at desc);

create table public.group_quizzes (
  group_id    uuid not null references public.groups (id) on delete cascade,
  quiz_id     uuid not null references public.quizzes (id) on delete cascade,
  shared_by   uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (group_id, quiz_id)
);

-- ---------------------------------------------------------------- comments (any target, one reply level)
create table public.comments (
  id          uuid primary key default gen_random_uuid(),
  target      text not null check (target ~ '^(quiz|builtin|post):'),
  parent_id   uuid references public.comments (id) on delete cascade,
  author_id   uuid not null references public.profiles (id) on delete cascade,
  body        text not null default '' check (char_length(body) <= 1000),
  deleted     boolean not null default false,
  created_at  timestamptz not null default now(),
  check (deleted or char_length(body) >= 1)
);
create index comments_target_idx on public.comments (target, created_at);

-- Replies are one level deep and stay on the same target.
create or replace function public.check_comment_parent() returns trigger
language plpgsql as $$
declare p public.comments;
begin
  if new.parent_id is null then return new; end if;
  select * into p from public.comments where id = new.parent_id;
  if p.id is null or p.target <> new.target or p.parent_id is not null then
    raise exception 'replies must point at a top-level comment on the same target';
  end if;
  return new;
end $$;
create trigger comments_parent_check before insert on public.comments
  for each row execute function public.check_comment_parent();

-- ---------------------------------------------------------------- direct messages
create table public.conversations (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now()
);

create table public.conversation_members (
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  last_read_at    timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

create table public.messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  author_id       uuid not null references public.profiles (id) on delete cascade,
  body            text not null check (char_length(body) between 1 and 2000),
  created_at      timestamptz not null default now()
);
create index messages_conv_idx on public.messages (conversation_id, created_at);

-- ---------------------------------------------------------------- safety
create table public.reports (
  id          uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  kind        text not null check (kind in ('quiz','comment','post','message','user','group')),
  target_id   text not null,
  reason      text not null check (reason in ('spam','abuse','wrong','other')),
  note        text not null default '' check (char_length(note) <= 500),
  status      text not null default 'open' check (status in ('open','actioned','dismissed')),
  created_at  timestamptz not null default now()
);

create table public.blocks (
  blocker_id  uuid not null references public.profiles (id) on delete cascade,
  blocked_id  uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

-- =====================================================================
-- Helper functions (security definer so policies can use them without
-- recursing into each other's RLS).
-- =====================================================================

create or replace function public.is_group_member(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from group_members where group_id = gid and user_id = auth.uid())
$$;

create or replace function public.is_group_owner(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from groups where id = gid and owner_id = auth.uid())
$$;

create or replace function public.is_conversation_member(cid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from conversation_members where conversation_id = cid and user_id = auth.uid())
$$;

create or replace function public.is_blocked_between(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from blocks where (blocker_id = a and blocked_id = b) or (blocker_id = b and blocked_id = a))
$$;

-- Can the current user see the thing a comment/rating target points at?
create or replace function public.can_read_target(t text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when t like 'builtin:%' then true
    when t like 'quiz:%' then exists (
      select 1 from quizzes q
      where q.id::text = substr(t, 6) and (q.visibility <> 'private' or q.author_id = auth.uid()))
    when t like 'post:%' then exists (
      select 1 from group_posts p
      where p.id::text = substr(t, 6) and public.is_group_member(p.group_id))
    else false
  end
$$;

-- The group owner is always a member.
create or replace function public.add_group_owner() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into group_members (group_id, user_id, role) values (new.id, new.owner_id, 'owner')
  on conflict do nothing;
  return new;
end $$;
create trigger groups_add_owner after insert on public.groups
  for each row execute function public.add_group_owner();

-- =====================================================================
-- RPCs (called as /rest/v1/rpc/<name>)
-- =====================================================================

-- Count a play without letting players edit other people's quizzes.
create or replace function public.record_play(quiz uuid) returns integer
language sql security definer set search_path = public as $$
  update quizzes set plays = plays + 1
  where id = quiz and visibility <> 'private'
  returning plays
$$;

-- Leave a group: ownership passes to the longest-standing member; the last member deletes the group.
create or replace function public.leave_group(gid uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare next_owner uuid;
begin
  delete from group_members where group_id = gid and user_id = auth.uid();
  select user_id into next_owner from group_members where group_id = gid order by joined_at limit 1;
  if next_owner is null then
    delete from groups where id = gid;
    return true;                                            -- deleted
  end if;
  if exists (select 1 from groups where id = gid and owner_id = auth.uid()) then
    update groups set owner_id = next_owner where id = gid;
    update group_members set role = 'owner' where group_id = gid and user_id = next_owner;
  end if;
  return false;
end $$;

-- Join a private group with its invite code (public groups can be joined by inserting a membership row).
create or replace function public.join_group_with_code(code text) returns uuid
language plpgsql security definer set search_path = public as $$
declare gid uuid;
begin
  select id into gid from groups where invite_code = code;
  if gid is null then raise exception 'invalid invite code'; end if;
  insert into group_members (group_id, user_id) values (gid, auth.uid()) on conflict do nothing;
  return gid;
end $$;

-- Find or create the 1:1 conversation with another player (refused when either side blocked the other).
create or replace function public.start_conversation(other uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  if other = auth.uid() then raise exception 'cannot message yourself'; end if;
  if public.is_blocked_between(auth.uid(), other) then raise exception 'blocked'; end if;
  select a.conversation_id into cid
  from conversation_members a join conversation_members b using (conversation_id)
  where a.user_id = auth.uid() and b.user_id = other
  limit 1;
  if cid is null then
    insert into conversations default values returning id into cid;
    insert into conversation_members (conversation_id, user_id) values (cid, auth.uid()), (cid, other);
  end if;
  return cid;
end $$;

-- Unread messages per conversation for the current user.
create or replace function public.unread_counts() returns table (conversation_id uuid, unread bigint)
language sql stable security definer set search_path = public as $$
  select m.conversation_id, count(*)
  from messages m
  join conversation_members me on me.conversation_id = m.conversation_id and me.user_id = auth.uid()
  where m.author_id <> auth.uid() and m.created_at > me.last_read_at
    and not exists (select 1 from blocks b where b.blocker_id = auth.uid() and b.blocked_id = m.author_id)
  group by m.conversation_id
$$;

-- Rating summary for any target.
create or replace view public.rating_summary with (security_invoker = true) as
  select target, round(avg(stars)::numeric, 2) as avg, count(*) as count
  from public.ratings group by target;

-- =====================================================================
-- Row Level Security
-- =====================================================================

alter table public.profiles             enable row level security;
alter table public.quizzes              enable row level security;
alter table public.ratings              enable row level security;
alter table public.comments             enable row level security;
alter table public.groups               enable row level security;
alter table public.group_members        enable row level security;
alter table public.group_posts          enable row level security;
alter table public.group_quizzes        enable row level security;
alter table public.conversations        enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages             enable row level security;
alter table public.reports              enable row level security;
alter table public.blocks               enable row level security;

-- profiles: public display info; you edit only yours.
create policy profiles_read   on public.profiles for select using (true);
create policy profiles_update on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());

-- quizzes: public/unlisted readable by anyone; private only by the author or groups it is shared with.
create policy quizzes_read on public.quizzes for select using (
  visibility <> 'private' or author_id = auth.uid()
  or exists (select 1 from group_quizzes gq where gq.quiz_id = quizzes.id and public.is_group_member(gq.group_id))
);
create policy quizzes_insert on public.quizzes for insert with check (author_id = auth.uid());
create policy quizzes_update on public.quizzes for update using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy quizzes_delete on public.quizzes for delete using (author_id = auth.uid());

-- ratings: readable where the target is readable; one row per user, only your own.
create policy ratings_read   on public.ratings for select using (public.can_read_target(target));
create policy ratings_insert on public.ratings for insert with check (user_id = auth.uid() and public.can_read_target(target));
create policy ratings_update on public.ratings for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy ratings_delete on public.ratings for delete using (user_id = auth.uid());

-- comments: readable where the target is; you write and (soft-)delete your own.
create policy comments_read   on public.comments for select using (public.can_read_target(target));
create policy comments_insert on public.comments for insert with check (
  author_id = auth.uid() and deleted = false and public.can_read_target(target)
);
create policy comments_update on public.comments for update using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy comments_delete on public.comments for delete using (author_id = auth.uid());

-- groups: public groups are discoverable; private ones only by members. Owners edit/delete.
create policy groups_read   on public.groups for select using (visibility = 'public' or public.is_group_member(id));
create policy groups_insert on public.groups for insert with check (owner_id = auth.uid());
create policy groups_update on public.groups for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy groups_delete on public.groups for delete using (owner_id = auth.uid());

-- group_members: members see each other; anyone may join a PUBLIC group as a plain member;
-- you can remove yourself, the owner can remove anyone.
create policy members_read on public.group_members for select using (
  public.is_group_member(group_id)
  or exists (select 1 from groups g where g.id = group_id and g.visibility = 'public')
);
create policy members_join on public.group_members for insert with check (
  user_id = auth.uid() and role = 'member'
  and exists (select 1 from groups g where g.id = group_id and g.visibility = 'public')
);
create policy members_leave on public.group_members for delete using (
  user_id = auth.uid() or public.is_group_owner(group_id)
);

-- group_posts: members read and write; authors and the owner delete.
create policy posts_read   on public.group_posts for select using (public.is_group_member(group_id));
create policy posts_insert on public.group_posts for insert with check (author_id = auth.uid() and public.is_group_member(group_id));
create policy posts_delete on public.group_posts for delete using (author_id = auth.uid() or public.is_group_owner(group_id));

-- group_quizzes: members see, share (their own or public quizzes) and remove.
create policy gquiz_read   on public.group_quizzes for select using (public.is_group_member(group_id));
create policy gquiz_insert on public.group_quizzes for insert with check (
  shared_by = auth.uid() and public.is_group_member(group_id)
  and exists (select 1 from quizzes q where q.id = quiz_id and (q.author_id = auth.uid() or q.visibility <> 'private'))
);
create policy gquiz_delete on public.group_quizzes for delete using (public.is_group_member(group_id));

-- conversations: only participants. Rows are created by start_conversation() (no insert policy).
create policy conv_read          on public.conversations        for select using (public.is_conversation_member(id));
create policy conv_members_read  on public.conversation_members for select using (public.is_conversation_member(conversation_id));
create policy conv_members_mark_read on public.conversation_members for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- messages: participants read; you send as yourself, never to someone who blocked you (or you blocked).
create policy messages_read on public.messages for select using (public.is_conversation_member(conversation_id));
create policy messages_insert on public.messages for insert with check (
  author_id = auth.uid()
  and public.is_conversation_member(conversation_id)
  and not exists (
    select 1 from conversation_members other
    where other.conversation_id = messages.conversation_id and other.user_id <> auth.uid()
      and public.is_blocked_between(auth.uid(), other.user_id)
  )
);

-- reports: write-only for players; moderators read them with the service role in the dashboard.
create policy reports_insert on public.reports for insert with check (reporter_id = auth.uid());

-- blocks: private to the blocker.
create policy blocks_read   on public.blocks for select using (blocker_id = auth.uid());
create policy blocks_insert on public.blocks for insert with check (blocker_id = auth.uid());
create policy blocks_delete on public.blocks for delete using (blocker_id = auth.uid());
```

Notes:

- **No emails are exposed.** `profiles` holds only display name, avatar emoji, colour and bio.
- `updated_at` on `quizzes` should be set by the adapter on update (or add a `moddatetime` trigger).
- Blocked players are filtered **client-side** for quizzes, comments and posts (the adapter fetches
  `blocks` once and drops rows by those authors, exactly like `LocalBackend` does). Messages are blocked
  server-side by the `messages_insert` policy and `start_conversation()`.
- Realtime (optional): subscribe to `messages` (filter `conversation_id=eq.<id>`) and `comments`
  (filter `target=eq.<target>`) to update threads live, then re-run `unread_counts()` for badges.
- Abuse limits worth adding before launch: a per-user rate limit on `comments`, `messages` and `group_posts`
  (e.g. a trigger rejecting more than 20 rows a minute), and moderation tooling on `reports`.

---

## 3. `backend.js` method → table mapping

Ids differ between the two backends: LocalBackend uses short strings (`q…`, `g…`, `c…`); Supabase uses UUIDs.
The views treat ids as opaque strings, so both work. Every method keeps the same name, arguments and return shape.

### Profiles

| Method | Supabase |
| --- | --- |
| `getMe()` | `auth.getUser` → `select * from profiles where id = auth.uid()` |
| `updateMe(patch)` | `update profiles set name, avatar, color, bio where id = auth.uid()` |
| `getProfile(userId)` | `select * from profiles where id = :userId` |
| `getStats(userId)` | `count(*)` on `quizzes` (author_id), `comments` (author_id, not deleted), `group_members` (user_id), `group_posts` (author_id), `ratings` (user_id) |

### Quizzes and ratings

| Method | Supabase |
| --- | --- |
| `createQuiz(input)` | `insert into quizzes (author_id = auth.uid(), title, description, type, mode, ids, timer, credit)` |
| `updateQuiz(id, patch)` | `update quizzes … where id = :id` (RLS: author only), set `updated_at = now()` |
| `deleteQuiz(id)` | `delete from quizzes where id = :id`, then `delete from comments/ratings where target = 'quiz:'||id` (group shares cascade) |
| `getQuiz(id)` | `select quizzes.*, profiles(*)` + `rating_summary` + own `ratings` row + `count(comments)` for `quiz:<id>` |
| `listQuizzes({ authorId, query, sort, limit })` | `select … from quizzes` with `author_id = :authorId`, `search @@ websearch_to_tsquery('simple', :query)`, order by `created_at desc` / `rating_summary.avg desc` / `plays desc`, `limit` |
| `searchQuizzes(query, opts)` | same as `listQuizzes` with `query` |
| `recordPlay(id)` | `rpc record_play(quiz := :id)` |
| `saveSharedQuiz(shared)` | `insert into quizzes (…, credit)` (a copy owned by the saver) |
| `findQuizLike(shared)` | `select … from quizzes where author_id = auth.uid() and title = … and type = … and ids = …` |
| `getRating(target)` | `rating_summary where target = :target` + `ratings where target = :target and user_id = auth.uid()` |
| `rate(target, stars)` | `stars > 0`: `upsert into ratings (target, user_id, stars)`; `stars = 0`: `delete from ratings where target and user_id = auth.uid()` |

### Comments (quizzes, built-in quizzes, group posts)

| Method | Supabase |
| --- | --- |
| `listComments(target)` | `select comments.*, profiles(*) from comments where target = :target order by created_at`, nested into top-level + `replies` client-side |
| `countComments(target)` | `select count(*) from comments where target = :target and not deleted` |
| `addComment(target, body, { parentId })` | `insert into comments (target, parent_id, author_id, body)` (trigger enforces one reply level) |
| `deleteComment(id)` | has replies: `update comments set deleted = true, body = ''`; otherwise `delete from comments where id = :id` |

### Groups

| Method | Supabase |
| --- | --- |
| `createGroup(input)` | `insert into groups (owner_id = auth.uid(), name, emoji, description)` (trigger adds the owner to `group_members`) |
| `updateGroup(id, patch)` | `update groups … where id = :id` (RLS: owner) |
| `deleteGroup(id)` | `delete from groups where id = :id` (posts, members, shares cascade); then `delete from comments where target like 'post:%'` for its posts |
| `getGroup(id)` | `select groups.*` + `count(group_members)` + `count(group_posts)` + own `group_members` row |
| `listGroups({ mine, query })` | `mine`: `groups` joined with own `group_members`; otherwise `groups where visibility = 'public'` (`ilike :query`) |
| `joinGroup(id)` | public group: `insert into group_members (group_id, user_id)`; private group: `rpc join_group_with_code(code)` |
| `leaveGroup(id)` | `rpc leave_group(gid := :id)` → `{ deleted }` |
| `listMembers(groupId)` | `select group_members.*, profiles(*) where group_id = :groupId order by joined_at` |
| `listPosts(groupId)` | `select group_posts.*, profiles(*) where group_id = :groupId order by created_at desc` + comment counts for `post:<id>` |
| `addPost(groupId, body)` | `insert into group_posts (group_id, author_id, body)` |
| `deletePost(postId)` | `delete from group_posts where id = :postId`, then `delete from comments where target = 'post:'||postId` |
| `shareQuizToGroup(groupId, quizId)` | `insert into group_quizzes (group_id, quiz_id, shared_by = auth.uid())` |
| `unshareQuizFromGroup(groupId, quizId)` | `delete from group_quizzes where group_id and quiz_id` |
| `listGroupQuizzes(groupId)` | `select quizzes.* from group_quizzes join quizzes where group_id = :groupId order by group_quizzes.created_at desc` |

### Direct messages

| Method | Supabase |
| --- | --- |
| `listConversations()` | own `conversation_members` → other member's `profiles` + latest `messages` row + `rpc unread_counts()` |
| `getConversation(id)` | same, for one conversation |
| `startConversation(userId)` | `rpc start_conversation(other := :userId)` (LocalBackend rejects with code `offline`) |
| `listMessages(conversationId)` | `select * from messages where conversation_id = :id order by created_at` |
| `sendMessage(conversationId, body)` | `insert into messages (conversation_id, author_id, body)` and `update conversation_members set last_read_at = now()` for yourself |
| `markRead(conversationId)` | `update conversation_members set last_read_at = now() where conversation_id and user_id = auth.uid()` |
| `unreadCount()` | `sum(unread)` from `rpc unread_counts()` |

### Safety

| Method | Supabase |
| --- | --- |
| `report({ kind, targetId, reason, note })` | `insert into reports (reporter_id = auth.uid(), kind, target_id, reason, note)` → `{ id, delivered: true }` |
| `block(userId)` | `insert into blocks (blocker_id = auth.uid(), blocked_id)` |
| `unblock(userId)` | `delete from blocks where blocker_id = auth.uid() and blocked_id = :userId` |
| `listBlocked()` | `select profiles.* from blocks join profiles on blocked_id where blocker_id = auth.uid()` |

---

## 4. Things that stay local, by design

- **Share links** (`#/quiz/s.<code>`): base64url JSON `{ v, t: title, d: description, y: type, m: mode, i: concatenated
  3-letter ids, s: timer, a: { n, e, c } author credit }`. They need no server and keep working after going live.
- **Scores and bests** stay in the player's progress (`orbis.v1`), keyed per user quiz through `&cq=<id>`.
- **Plays** on the quiz page come from the backend; "Your best" and "Your plays" come from local progress.
