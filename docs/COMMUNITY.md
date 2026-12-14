# Accounts and the online community

Borderline Curious has accounts (email + password), progress that follows players to every device, public
profiles, groups with a live chat and a leaderboard, direct messages, and community quizzes with ratings and
comments. All of it runs on a **Supabase** project (free tier). The website stays on GitHub Pages.

**Status: built, not connected yet.** `js/core/config.js` has no server address, so the live site runs in
*local mode*: no sign-in, and the community keeps its data on each device (as before). Everything switches on the
moment a project is connected.

## Connect it (about 10 minutes)

1. **Create the project.** Sign up at [supabase.com](https://supabase.com), then *New project* (free plan). Pick
   a region near your players and save the database password somewhere safe (the app never needs it).
2. **Create the database.** Open *SQL Editor → New query*, paste the whole of
   [`supabase/schema.sql`](../supabase/schema.sql) and press *Run*. It should finish with "Success. No rows
   returned".
3. **Set up sign-in emails.** *Authentication → URL Configuration*:
   - *Site URL*: `https://0me1ettef1ipper.github.io/borderline-curious/`
   - *Redirect URLs*: add the same address, plus `http://localhost:8000/` for testing.
   *Authentication → Providers → Email* is on by default. Keep **Confirm email** on: new players click a link
   before their first sign-in. (Supabase's built-in email sender is limited to a few emails an hour. For a bigger
   launch, add your own SMTP server under *Authentication → Emails*.)
4. **Give the app its address.** *Project Settings → API*: copy the **Project URL** and the **anon public**
   key into `js/core/config.js` (`SUPABASE_URL`, `SUPABASE_ANON_KEY`), then commit and push.
   The anon key is meant to be public: every table has Row Level Security. **Never** put the `service_role` key
   in the website.
5. **Try it.** Open the site, press *Sign in → Create an account*, confirm the email, and check that the top bar
   shows your avatar. Then open *Community → Groups → New group* and send a chat message.

Moderation: reports land in the `reports` table (*Table Editor*). Delete a bad quiz, comment or message there; to
ban someone, delete their user under *Authentication → Users* (everything they posted goes with it).

## How it fits together

| Piece | File | What it does |
|---|---|---|
| Server address | `js/core/config.js` | empty = local mode; on localhost, `localStorage['orbis.dev.server']` can point at a test server |
| Accounts | `js/core/account.js` | sign up / in / out, password reset, the session (`orbis.session.v1`), authenticated REST calls; plain `fetch`, no library |
| Progress sync | `js/core/sync.js` + `store.mergeProgress()` | the `progress` row per player, merged with each device (nothing is lost), the public `summary` on the profile |
| Community data | `js/community/online.js` (`OnlineBackend`) | same methods as `LocalBackend` in `backend.js`, plus people, invites, group chat, unread counts |
| Screens | `js/views/account.js`, `js/views/social.js` | account + profile; Community: Discover, My quizzes, Groups (chat, leaderboard, invites), Messages, People |
| Database | `supabase/schema.sql` | tables, views, functions and Row Level Security |
| Test server | `tools/mock_supabase.py` | an in-memory stand-in for local testing (see below) |

- **Signed out**, players can still play everything, browse quizzes and look at profiles. Anything that writes
  (comment, rate, publish, join, chat, message) opens the sign-in window (`CommunityError` code `auth`).
- **Progress**: on sign-in, a new account takes the device's progress; an existing one is merged in (if the device
  had guest progress *and* the account has some, the player is asked first). After that every change uploads
  within a few seconds, and before each upload the account's copy is merged in if another device changed it.
  Signing out leaves the device as a blank guest. *Reset progress* in Settings also resets the account.
- **Chats** (group chat and direct messages) refresh every few seconds while open and visible, and a dot on
  *Community* shows unread messages (checked every minute).
- **Groups** are invite-only by default (an invite link `#/join/<code>` from the *Invite* button) or public
  (listed under *Public groups*). The group leaderboard ranks members by achievements, from each profile's public
  summary; players can hide theirs (*Show my progress on my profile*).
- Quizzes made in local mode can be uploaded once from the Account page.

## Testing without a real project

```bash
python3 tools/serve.py 8000 &
python3 tools/mock_supabase.py 8771        # prints the line below
```

In the browser console on `http://localhost:8000`:

```js
localStorage.setItem('orbis.dev.server', JSON.stringify({ url: 'http://localhost:8771', key: 'mock-anon-key' }))
```

and reload. Sign-up works straight away (`--confirm` makes it print a confirmation link instead), password-reset
links are printed in the mock's terminal, and everything is forgotten when it stops. Remove the key
(`localStorage.removeItem('orbis.dev.server')`) to go back to local mode. The mock mirrors `schema.sql` in
simplified form, so test the real thing once a project exists.
