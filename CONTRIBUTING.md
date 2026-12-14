# Working on Borderline Curious together

We both push to the same `main` branch. **Every push to `main` goes live** at
https://0me1ettef1ipper.github.io/borderline-curious/ about a minute later, so test before you push.

## One-time setup

1. Accept the collaborator invite (it arrives by email and in your GitHub notifications).
2. Clone the repo, using whichever of these you like:
   - Terminal: `git clone https://github.com/0me1etteF1ipper/borderline-curious.git`
   - VS Code: *Clone Git Repository…* and paste the URL above
   - GitHub Desktop: *File → Clone repository → URL*
3. Run it locally: `python3 tools/serve.py`, then open http://localhost:8000.
   (No Python? VS Code's "Live Server" extension works too. Don't open `index.html` directly from the
   project folder: browsers block the data files on `file://`.)

## Every time you work

1. **Get the latest first:** `git pull --rebase` (in VS Code: the *Sync* button).
2. Make your change and try it in the browser. Keep the console (F12) free of red errors.
3. Commit in small, clear steps: `git add -A && git commit -m "Add hints to the capitals quiz"`.
4. **Pull again, then push:** `git pull --rebase && git push` (VS Code: *Sync Changes*).

### Golden rules

- Never force-push (`git push --force`). It can erase the other person's work.
- Pull before you push. If git reports a conflict, VS Code highlights both versions so you can pick the right one.
- To avoid conflicts, don't both edit the same file at the same time. Say who's taking what (see below).

## Who's doing what

Open a GitHub **Issue** for each piece of work (e.g. "Flags quiz", "Atlas page") and assign yourself before
starting, so we never build the same thing twice. A mode you've started but not finished can be listed in
`js/quiz/registry.js` with `status: 'soon'`: it shows as "Coming soon" until you remove that line.

## Where things live

| Path | What |
|---|---|
| `CLAUDE.md` | architecture, APIs and conventions (the spec; Claude Code agents read it too) |
| `js/quizzes/` | one file per quiz mode (`typeall.js` is the reference example) |
| `js/views/` | screens: home, progress, atlas… |
| `js/core/`, `js/map/`, `js/quiz/` | shared engine: data, map, answer matching, scoring and achievements |
| `css/` | styles (only use the colour variables from `css/base.css` and the map palettes in `css/map.css`, so every theme works) |
| `data/`, `assets/flags/` | generated geography data and flags (rebuild with `tools/build_data.py`) |
| `tools/` | dev server, headless screenshots, data builders (`build_data.py`, `build_pairs.py` for Grow the Map), `mock_supabase.py` (test server for accounts) |
| `supabase/` | `schema.sql`: the database behind accounts and the online community |
| `docs/` | accounts and the online community (`COMMUNITY.md`: how to connect Supabase) and the README screenshots |
| `manifest.webmanifest`, `sw.js` | the installable app (Android, Chrome/Edge on computers) and offline mode |

## Using Claude Code (optional)

The repo ships with an agent team (`.claude/agents/`) and workflows: `/ship-feature` builds, reviews and tests
one feature, and `/review-app` audits the whole app. Open the folder in Claude Code and they're available.
