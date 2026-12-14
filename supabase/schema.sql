-- =====================================================================================================
-- Borderline Curious: accounts, synced progress and the online community.
--
-- Paste this whole file into Supabase → SQL Editor → New query → Run. It is safe to run on a fresh project.
-- Every table has Row Level Security, which is what makes the public "anon" key safe to ship in the website.
-- The client (js/core/account.js, js/core/sync.js, js/community/online.js) only uses the tables, views and
-- functions below. tools/mock_supabase.py mirrors them for local testing; keep the two in step.
-- =====================================================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------------------- profiles
-- Public display info. `summary` is the learning summary other players see (achievements, continents mastered…),
-- written by the player's own app when their progress syncs; `show_progress` hides it.
create table public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  name          text not null default 'Explorer' check (char_length(name) between 1 and 30),
  avatar        text not null default '🧭' check (char_length(avatar) between 1 and 16),
  color         text not null default 'teal'
                check (color in ('teal','blue','violet','pink','rose','orange','amber','lime','gold')),
  bio           text not null default '' check (char_length(bio) <= 160),
  country       text check (country ~ '^[A-Z]{3}$'),
  show_progress boolean not null default true,
  summary       jsonb not null default '{}'::jsonb check (pg_column_size(summary) < 8000),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index profiles_name_idx on public.profiles (lower(name));

-- Every new account gets a profile, named from the sign-up form.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare n text := left(btrim(coalesce(new.raw_user_meta_data->>'name', '')), 30);
begin
  insert into public.profiles (id, name) values (new.id, case when n = '' then 'Explorer' else n end)
  on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ----------------------------------------------------------------------------------------- progress (private)
-- The player's whole progress (personal bests, achievements, review schedule…) as one JSON document. Only its owner
-- can read or write it. The app merges it with the device's progress (js/core/store.js mergeProgress).
create table public.progress (
  user_id     uuid primary key references public.profiles (id) on delete cascade,
  data        jsonb not null default '{}'::jsonb check (pg_column_size(data) < 2000000),
  updated_at  timestamptz not null default now()
);

-- ----------------------------------------------------------------------------------------- quizzes
create table public.quizzes (
  id          uuid primary key default gen_random_uuid(),
  author_id   uuid not null default auth.uid() references public.profiles (id) on delete cascade,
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
  updated_at  timestamptz not null default now()
);
create index quizzes_author_idx  on public.quizzes (author_id);
create index quizzes_created_idx on public.quizzes (created_at desc);

-- ----------------------------------------------------------------------------------------- ratings
create table public.ratings (
  target      text not null check (target ~ '^(quiz|builtin):'),
  user_id     uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  stars       smallint not null check (stars between 1 and 5),
  created_at  timestamptz not null default now(),
  primary key (target, user_id)
);

-- ----------------------------------------------------------------------------------------- comments
create table public.comments (
  id          uuid primary key default gen_random_uuid(),
  target      text not null check (target ~ '^(quiz|builtin):'),
  parent_id   uuid references public.comments (id) on delete cascade,
  author_id   uuid not null default auth.uid() references public.profiles (id) on delete cascade,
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

-- ----------------------------------------------------------------------------------------- groups + group chat
create table public.groups (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 40),
  emoji       text not null default '🌍' check (char_length(emoji) between 1 and 16),
  description text not null default '' check (char_length(description) <= 280),
  visibility  text not null default 'private' check (visibility in ('public','private')),
  invite_code text not null unique default encode(gen_random_bytes(6), 'hex'),
  created_at  timestamptz not null default now()
);

create table public.group_members (
  group_id     uuid not null references public.groups (id) on delete cascade,
  user_id      uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  role         text not null default 'member' check (role in ('owner','member')),
  joined_at    timestamptz not null default now(),
  last_read_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index group_members_user_idx on public.group_members (user_id);

create table public.group_messages (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references public.groups (id) on delete cascade,
  author_id   uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  body        text not null check (char_length(body) between 1 and 2000),
  created_at  timestamptz not null default now()
);
create index group_messages_group_idx on public.group_messages (group_id, created_at desc);

create table public.group_quizzes (
  group_id    uuid not null references public.groups (id) on delete cascade,
  quiz_id     uuid not null references public.quizzes (id) on delete cascade,
  shared_by   uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (group_id, quiz_id)
);

-- ----------------------------------------------------------------------------------------- direct messages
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
create index conversation_members_user_idx on public.conversation_members (user_id);

create table public.messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  author_id       uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  body            text not null check (char_length(body) between 1 and 2000),
  created_at      timestamptz not null default now()
);
create index messages_conv_idx on public.messages (conversation_id, created_at);

-- ----------------------------------------------------------------------------------------- safety
create table public.reports (
  id          uuid primary key default gen_random_uuid(),
  reporter_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  kind        text not null check (kind in ('quiz','comment','post','message','user','group')),
  target_id   text not null check (char_length(target_id) <= 100),
  reason      text not null check (reason in ('spam','abuse','wrong','other')),
  note        text not null default '' check (char_length(note) <= 500),
  status      text not null default 'open' check (status in ('open','actioned','dismissed')),
  created_at  timestamptz not null default now()
);

create table public.blocks (
  blocker_id  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  blocked_id  uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

-- =====================================================================================================
-- Helpers (security definer, so policies can use them without recursing into each other's RLS)
-- =====================================================================================================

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

-- Can the current user see what a comment/rating target points at?
create or replace function public.can_read_target(t text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when t like 'builtin:%' then true
    when t like 'quiz:%' then exists (
      select 1 from quizzes q
      where q.id::text = substr(t, 6)
        and (q.visibility <> 'private' or q.author_id = auth.uid()
             or exists (select 1 from group_quizzes gq where gq.quiz_id = q.id and public.is_group_member(gq.group_id))))
    else false
  end
$$;

-- The group owner is always a member.
create or replace function public.add_group_owner() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into group_members (group_id, user_id, role) values (new.id, new.owner_id, 'owner')
  on conflict (group_id, user_id) do update set role = 'owner';
  return new;
end $$;
create trigger groups_add_owner after insert on public.groups
  for each row execute function public.add_group_owner();

-- A deleted quiz takes its comments and ratings with it (they point at it by a 'quiz:<id>' target, not a key).
create or replace function public.drop_quiz_talk() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from comments where target = 'quiz:' || old.id;
  delete from ratings where target = 'quiz:' || old.id;
  return old;
end $$;
create trigger quizzes_drop_talk after delete on public.quizzes for each row execute function public.drop_quiz_talk();

-- Keep updated_at honest.
create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
create trigger profiles_touch before update on public.profiles for each row execute function public.touch_updated_at();
create trigger quizzes_touch  before update on public.quizzes  for each row execute function public.touch_updated_at();
create trigger progress_touch before update on public.progress for each row execute function public.touch_updated_at();

-- Players may not edit the play counter (record_play does, as the function owner) or move a quiz to another
-- author. current_user is 'authenticated' for the app's own requests and the owner inside security definer RPCs.
create or replace function public.guard_quiz_update() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.plays := old.plays;
    new.author_id := old.author_id;
    new.created_at := old.created_at;
  end if;
  return new;
end $$;
create trigger quizzes_guard before update on public.quizzes for each row execute function public.guard_quiz_update();

-- =====================================================================================================
-- Views (security_invoker: the reader's RLS applies)
-- =====================================================================================================

-- A quiz with its author, rating and comment count: everything a quiz card shows, in one request.
create or replace view public.quiz_feed with (security_invoker = true) as
  select q.*,
    p.name as author_name, p.avatar as author_avatar, p.color as author_color,
    coalesce((select round(avg(r.stars)::numeric, 2) from ratings r where r.target = 'quiz:' || q.id), 0) as rating_avg,
    (select count(*) from ratings r where r.target = 'quiz:' || q.id) as rating_count,
    coalesce((select r.stars from ratings r where r.target = 'quiz:' || q.id and r.user_id = auth.uid()), 0) as rating_mine,
    (select count(*) from comments c where c.target = 'quiz:' || q.id and not c.deleted) as comment_count
  from quizzes q join profiles p on p.id = q.author_id;

-- A group with its member and message counts, and the reader's role and unread count.
create or replace view public.group_cards with (security_invoker = true) as
  select g.*,
    (select count(*) from group_members m where m.group_id = g.id) as member_count,
    (select count(*) from group_messages x where x.group_id = g.id) as message_count,
    (select m.role from group_members m where m.group_id = g.id and m.user_id = auth.uid()) as my_role,
    (select count(*) from group_messages x join group_members me on me.group_id = x.group_id and me.user_id = auth.uid()
      where x.group_id = g.id and x.author_id <> auth.uid() and x.created_at > me.last_read_at) as unread,
    (select max(x.created_at) from group_messages x where x.group_id = g.id) as last_message_at
  from groups g;

-- =====================================================================================================
-- RPCs (POST /rest/v1/rpc/<name>)
-- =====================================================================================================

-- Count a play without letting players edit other people's quizzes.
create or replace function public.record_play(quiz uuid) returns integer
language sql security definer set search_path = public as $$
  update quizzes set plays = plays + 1 where id = quiz and visibility <> 'private' returning plays
$$;

-- Comment counts for many targets at once (the Discover page lists every built-in quiz).
create or replace function public.comment_counts(targets text[]) returns table (target text, n bigint)
language sql stable security invoker set search_path = public as $$
  select c.target, count(*) from comments c
  where c.target = any (targets) and not c.deleted
    and not exists (select 1 from blocks b where b.blocker_id = auth.uid() and b.blocked_id = c.author_id)
  group by c.target
$$;

-- Rating summary of one target: { avg, count, mine }.
create or replace function public.rating_of(t text) returns json
language sql stable security invoker set search_path = public as $$
  select json_build_object(
    'avg', coalesce(round(avg(stars)::numeric, 2), 0),
    'count', count(*),
    'mine', coalesce(max(stars) filter (where user_id = auth.uid()), 0))
  from ratings where target = t
$$;

-- Community counts for a profile page.
create or replace function public.profile_stats(uid uuid) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'quizzes', (select count(*) from quizzes where author_id = uid and (visibility = 'public' or uid = auth.uid())),
    'comments', (select count(*) from comments where author_id = uid and not deleted),
    'groups', (select count(*) from group_members m join groups g on g.id = m.group_id
               where m.user_id = uid and (g.visibility = 'public' or uid = auth.uid())),
    'posts', (select count(*) from group_messages where author_id = uid and uid = auth.uid()),
    'ratings', (select count(*) from ratings where user_id = uid))
$$;

-- Join a group: public groups by id, private ones with their invite code. Returns the group id.
create or replace function public.join_group(gid uuid default null, code text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare target uuid;
begin
  if auth.uid() is null then raise exception 'sign in first' using errcode = '42501'; end if;
  if code is not null then
    select id into target from groups where invite_code = code;
  else
    select id into target from groups where id = gid and visibility = 'public';
  end if;
  if target is null then raise exception 'That invite link does not work any more.' using errcode = 'P0002'; end if;
  insert into group_members (group_id, user_id) values (target, auth.uid()) on conflict do nothing;
  return target;
end $$;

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

-- Members can see (and share) their group's invite code; nobody else can read it.
create or replace function public.group_invite(gid uuid) returns text
language sql stable security definer set search_path = public as $$
  select invite_code from groups where id = gid and public.is_group_member(gid)
$$;

-- Members of a group with their public learning summary (for the group leaderboard).
create or replace function public.group_roster(gid uuid) returns table (
  id uuid, name text, avatar text, color text, country text, summary jsonb, role text, joined_at timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.avatar, p.color, p.country,
         case when p.show_progress then p.summary else '{}'::jsonb end, m.role, m.joined_at
  from group_members m join profiles p on p.id = m.user_id
  join groups g on g.id = m.group_id
  where m.group_id = gid and (g.visibility = 'public' or public.is_group_member(gid))
  order by m.joined_at
$$;

-- Find or create the 1:1 conversation with another player (refused when either side blocked the other).
create or replace function public.start_conversation(other uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  if auth.uid() is null then raise exception 'sign in first' using errcode = '42501'; end if;
  if other = auth.uid() then raise exception 'You cannot message yourself.'; end if;
  if public.is_blocked_between(auth.uid(), other) then raise exception 'You cannot message this player.'; end if;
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

-- The current player's conversations: the other player, the last message and the unread count.
create or replace function public.my_conversations() returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(x order by x.sort_at desc), '[]'::json) from (
    select c.id, c.created_at,
      json_build_object('id', p.id, 'name', p.name, 'avatar', p.avatar, 'color', p.color) as other,
      (select json_build_object('id', m.id, 'author_id', m.author_id, 'body', m.body, 'created_at', m.created_at)
         from messages m where m.conversation_id = c.id order by m.created_at desc limit 1) as last,
      (select count(*) from messages m where m.conversation_id = c.id and m.author_id <> auth.uid()
         and m.created_at > me.last_read_at) as unread,
      exists (select 1 from blocks b where b.blocker_id = auth.uid() and b.blocked_id = p.id) as blocked,
      coalesce((select max(m.created_at) from messages m where m.conversation_id = c.id), c.created_at) as sort_at
    from conversation_members me
    join conversations c on c.id = me.conversation_id
    join conversation_members o on o.conversation_id = c.id and o.user_id <> me.user_id
    join profiles p on p.id = o.user_id
    where me.user_id = auth.uid()
  ) x
$$;

-- Unread totals for the top bar: { messages, groups }.
create or replace function public.unread_summary() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'messages', (select count(*) from messages m
                 join conversation_members me on me.conversation_id = m.conversation_id and me.user_id = auth.uid()
                 where m.author_id <> auth.uid() and m.created_at > me.last_read_at
                   and not exists (select 1 from blocks b where b.blocker_id = auth.uid() and b.blocked_id = m.author_id)),
    'groups', (select count(*) from group_messages x
               join group_members me on me.group_id = x.group_id and me.user_id = auth.uid()
               where x.author_id <> auth.uid() and x.created_at > me.last_read_at
                 and not exists (select 1 from blocks b where b.blocker_id = auth.uid() and b.blocked_id = x.author_id)))
$$;

-- Delete your own account and everything in it (profiles and all their rows cascade).
create or replace function public.delete_my_account() returns boolean
language plpgsql security definer set search_path = public, auth as $$
begin
  if auth.uid() is null then raise exception 'sign in first' using errcode = '42501'; end if;
  delete from auth.users where id = auth.uid();
  return true;
end $$;

revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- =====================================================================================================
-- Row Level Security
-- =====================================================================================================

alter table public.profiles             enable row level security;
alter table public.progress             enable row level security;
alter table public.quizzes              enable row level security;
alter table public.ratings              enable row level security;
alter table public.comments             enable row level security;
alter table public.groups               enable row level security;
alter table public.group_members        enable row level security;
alter table public.group_messages       enable row level security;
alter table public.group_quizzes        enable row level security;
alter table public.conversations        enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages             enable row level security;
alter table public.reports              enable row level security;
alter table public.blocks               enable row level security;

-- profiles: public display info; you edit only yours.
create policy profiles_read   on public.profiles for select using (true);
create policy profiles_update on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());

-- progress: yours only.
create policy progress_read   on public.progress for select using (user_id = auth.uid());
create policy progress_insert on public.progress for insert with check (user_id = auth.uid());
create policy progress_update on public.progress for update using (user_id = auth.uid()) with check (user_id = auth.uid());

-- quizzes: public/unlisted readable by anyone; private ones by the author and groups they are shared with.
create policy quizzes_read on public.quizzes for select using (
  visibility <> 'private' or author_id = auth.uid()
  or exists (select 1 from group_quizzes gq where gq.quiz_id = quizzes.id and public.is_group_member(gq.group_id))
);
create policy quizzes_insert on public.quizzes for insert with check (author_id = auth.uid());
create policy quizzes_update on public.quizzes for update using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy quizzes_delete on public.quizzes for delete using (author_id = auth.uid());

-- ratings: readable where the target is readable; one row per player, only your own.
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

-- group_members: visible to fellow members (and for public groups); you join public groups yourself (join_group
-- covers invite codes), update only your own read marker, leave yourself; the owner can remove members.
create policy members_read on public.group_members for select using (
  public.is_group_member(group_id)
  or exists (select 1 from groups g where g.id = group_id and g.visibility = 'public')
);
create policy members_join on public.group_members for insert with check (
  user_id = auth.uid() and role = 'member'
  and exists (select 1 from groups g where g.id = group_id and g.visibility = 'public')
);
create policy members_update on public.group_members for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy members_delete on public.group_members for delete using (user_id = auth.uid() or public.is_group_owner(group_id));

-- A member may only move their own read marker, never their role (leave_group, running as the owner, can).
create or replace function public.guard_member_update() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.role := old.role;
    new.joined_at := old.joined_at;
  end if;
  return new;
end $$;
create trigger group_members_guard before update on public.group_members for each row execute function public.guard_member_update();

-- group chat: members read and write; you delete your own messages, the owner can delete any.
create policy gmsg_read   on public.group_messages for select using (public.is_group_member(group_id));
create policy gmsg_insert on public.group_messages for insert with check (author_id = auth.uid() and public.is_group_member(group_id));
create policy gmsg_delete on public.group_messages for delete using (author_id = auth.uid() or public.is_group_owner(group_id));

-- quizzes shared with a group: members see and share; the sharer or the owner removes.
create policy gquiz_read   on public.group_quizzes for select using (public.is_group_member(group_id));
create policy gquiz_insert on public.group_quizzes for insert with check (shared_by = auth.uid() and public.is_group_member(group_id));
create policy gquiz_delete on public.group_quizzes for delete using (shared_by = auth.uid() or public.is_group_owner(group_id));

-- direct messages: only the two people in the conversation.
create policy conv_read on public.conversations for select using (public.is_conversation_member(id));
create policy cmem_read on public.conversation_members for select using (public.is_conversation_member(conversation_id));
create policy cmem_update on public.conversation_members for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy msg_read on public.messages for select using (public.is_conversation_member(conversation_id));
create policy msg_insert on public.messages for insert with check (
  author_id = auth.uid() and public.is_conversation_member(conversation_id)
  and not exists (
    select 1 from conversation_members o
    where o.conversation_id = messages.conversation_id and o.user_id <> auth.uid()
      and public.is_blocked_between(auth.uid(), o.user_id))
);
create policy msg_delete on public.messages for delete using (author_id = auth.uid());

-- reports: you can file them (and see your own); moderators read them in the dashboard.
create policy reports_insert on public.reports for insert with check (reporter_id = auth.uid());
create policy reports_read   on public.reports for select using (reporter_id = auth.uid());

-- blocks: yours only.
create policy blocks_read   on public.blocks for select using (blocker_id = auth.uid());
create policy blocks_insert on public.blocks for insert with check (blocker_id = auth.uid());
create policy blocks_delete on public.blocks for delete using (blocker_id = auth.uid());
