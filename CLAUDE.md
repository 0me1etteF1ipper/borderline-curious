# Borderline Curious: gamified geography trainer

A JetPunk-style geography quiz app, rebuilt to be more interactive, more gamified, and designed for **learning**
(instant feedback, review maps on the results screen, an Atlas study mode). Vanilla JS ES modules, **no build step,
no Node**, no frameworks. d3 v7.9.0 + topojson-client v3.1.0 are vendored in `vendor/` and loaded as globals by `index.html`
(no CDN). Borderline Curious ships as the website on GitHub Pages and as an **installable app (PWA)**: Chrome on Android
installs it to the home screen, Chrome/Edge on computers install it as a desktop app, and a service worker makes it
work offline. There is no iOS app and no desktop download (both decided by the user).

The game was called **Orbis** until 2026-12-09 (repo `orbis`, site `…github.io/orbis/`). The lowercase `orbis`
that is left is deliberate and must stay: the localStorage keys (`orbis.v1`, `orbis.community.v1`,
`orbis.installDismissed`) hold players' progress, and they carried over to the new path because storage is per
origin, not per path; the service worker cache `orbis-v1` is shared the same way. On phones the installed app shows
its `short_name`, "Borderline".

## Run & verify

```bash
python3 tools/serve.py 8000          # dev server with caching disabled → http://localhost:8000
python3 tools/shot.py --nav "http://localhost:8000/#/play/flags?region=europe" --wait 800 --shot /tmp/x.png
```

- `tools/shot.py` drives **headless Chrome** (no visible window needed): `--nav URL`, `--js CODE` (prints the
  JSON result), `--wait MS`, `--size WxH`, `--full`, `--shot FILE`. It prints page console errors as
  `[console.error] …`. **Every feature must load with zero console errors.** Look at your screenshots with Read.
  `--nav` waits for a page load, which a hash change never fires: in one run, `--nav` once, then switch routes with
  `--js "location.hash='#/atlas/FRA'" --wait 1200`. `--js` has no top-level `await`: wrap async code in
  `(async () => { … })()`.
- Write screenshots and other scratch files to `/tmp/` or your scratchpad, never inside the project.
- Dev server for agents: start one on a free port if needed: `python3 tools/serve.py 8770 &` (kill it when done).
- No test runner exists. Verify behaviour by driving the UI with `--js` (dispatch `input`/`keydown` events, click
  buttons) and asserting on the DOM.
- Data rebuild (only the data-curator agent): `python3 -I tools/build_data.py --build <raw_dir> .`.
  `--fetch <new_empty_dir>` downloads the raw sources.
- Installable app / offline: `manifest.webmanifest` (name, icons in `assets/icons/`, shortcuts), `sw.js` (network
  first for Borderline Curious's own files so new pushes show up online; everything it serves is cached for offline; Google Fonts
  cache first) and `js/core/install.js` (registers the worker; after boot it re-fetches everything the page loaded
  plus every screen and quiz mode, and caches data + flags once; `canInstall()`, `promptInstall()`,
  `isInstalled()` for the Install button on home and in Settings). New screens/modes are picked up automatically
  via `VIEWS` in js/main.js and the registry. Check installability with
  `tools/shot.py --nav http://localhost:8000/ --wait 2000 --cdp Page.getInstallabilityErrors`.
- Atlas reading: `python3 -I tools/build_atlas.py --fetch <raw_dir>` (Wikidata entity API + Wikipedia summaries,
  plus ISO 3166-2 and one Wikidata query for the states/provinces; re-run on the same dir to resume) then `--build <raw_dir> .` writes `data/atlas.json`; `--check` lists capitals
  where Wikidata disagrees with countries.json. Fun facts are hand-written in `tools/atlas_facts.json` (keep them
  well-established; fix them there, not in data/). Base-data corrections (official languages, currencies, official
  names, capitals such as Equatorial Guinea's move to Ciudad de la Paz in 2026) live in the tables at the top of
  tools/build_data.py.
- Grow the Map data: `python3 -I tools/build_pairs.py --report` rebuilds `data/pairs.json` (every nameable border
  pair, coastline-by-ocean, and each country's outlying parts) from `data/world.topo.json` + `data/countries.json`;
  re-run it after a data rebuild or a change to the island rules in tools/build_shapes.py.
- Silhouettes: `python3 -I tools/build_shapes.py --fetch <new_empty_dir>`, then `--build <raw_dir> . [--report]`
  rebuilds `data/shapes.json` from Natural Earth 1:10m (Mercator, island rules in `SHAPE_RULES`). After changing the
  rules, look at every country: render all of them on one page from `data/shapes.json` and check the screenshot.

## Git & collaboration

- Repo: `github.com/0me1etteF1ipper/borderline-curious`. Two humans push directly to `main`, and every push auto-deploys to
  GitHub Pages (https://0me1ettef1ipper.github.io/borderline-curious/). See CONTRIBUTING.md.
- Agents never push, force-push or rewrite history unless the user asks. Before committing, `git pull --rebase`.
  Keep commits small and descriptive.

## Layout & file ownership

```
index.html               all <link>/<script> tags (pre-wired for every feature, so do not add more); a tiny inline
                         script applies the saved theme before the first paint (keep it in step with THEMES)
manifest.webmanifest     installable app (PWA) manifest; sw.js service worker (offline)  [core]
css/base.css             UI tokens per theme (dark, light, black, dusk, sepia), reset, top bar [core]
css/components.css       buttons, cards, chips, segmented, modal, toast, hues   [core]
css/map.css              map palettes per theme (sea, land, states) + WorldMap styles [core]
css/quiz.css             HUD, stage, answer input, .prompt-card, results [core]
css/home.css             home dashboard                                          [core]
css/modes/<engine>.css   one file per quiz engine                                [feature owner]
css/views/<view>.css     atlas.css, progress.css                                 [feature owner]
js/main.js               boot + routes + global celebrations                     [core]
js/core/                 dom, icons, data, match, store, achievements, fx, sound, rng, router, install,
                         config (server address), account (sign-in), sync (progress ↔ account) [core]
js/map/worldmap.js       WorldMap component                                      [core]
js/quiz/                 registry (quiz catalogue), session (HUD/scoring), results, answer-input
                         (shared typing rules) [core]; lists-catalog (community lists) [feature owner]
js/quizzes/<engine>.js   typeall (reference), prompt, findmap, mystery, borders, neighbors, chain, lists [feature owner]
js/views/                home, play, shell, settings, palette (Ctrl+K search) [core]; atlas, progress, community,
                         create, userquiz, social, account [feature owner]
js/community/            backend.js (LocalBackend + picks the backend), online.js (OnlineBackend, Supabase) [feature owner]
supabase/schema.sql      the whole database: tables, views, RPCs, Row Level Security (paste into Supabase)
docs/COMMUNITY.md        accounts + online community: how to connect a Supabase project, how it fits together
docs/screenshots/        README images (WebP) + social-card.jpg (link previews; og:image in index.html)
vendor/                  d3 + topojson-client (offline)
data/                    countries.json, world.topo.json, pairs.json, shapes.json, atlas.json (generated, do not hand-edit) [data-curator]
assets/flags/<iso2>.svg  197 flag SVGs (flag-icons, MIT); assets/icons/ app icons (any + maskable, 192/512)
tools/                   build_data.py [data-curator], build_atlas.py + atlas_facts.json (Atlas reading), build_pairs.py,
                         build_shapes.py, serve.py, shot.py,
                         mock_supabase.py (in-memory Supabase stand-in for testing accounts + community)
```

**Parallel-work rule:** only edit files you own for the task. If you need a change in a `[core]` file, do NOT
make it. Instead, list it under `CORE CHANGE REQUESTS` in your final report (exact file, function, and diff idea).
Small helpers belong inside your own module.

## Conventions

- ES modules, 2-space indent, single quotes, semicolons, no TypeScript, no npm packages, no new CDN libraries.
- Build DOM with `h('div.card#id', { onclick, dataset, style }, ...children)` from `js/core/dom.js`. Icons:
  `icon('flag', { size: 18 })` from `js/core/icons.js` (see `ICON_NAMES`; add none, reuse what exists).
- Styling: **only CSS custom properties** (UI: `--surface`, `--text`, `--accent`, `--good`, `--bad`, `--gold` … in
  `css/base.css`; map: `--ocean`, `--land`, `--land-stroke`, `--m-correct` … in `css/map.css`) so every theme works.
  For a rule that only light-family themes need, use `[data-scheme='light']` (set with `data-theme` by
  `applyTheme()` in js/views/settings.js), never `[data-theme='light']`. Reuse `.btn .btn-primary|secondary|ghost|gold`,
  `.card`, `.chip`, `.badge`, `.segmented`, `.prompt-card`, `.reveal-card`, `.answer-field`,
  `.answer-input`, `.answer-feedback`, `.flag-xs|sm|md|lg`, `.hud-icon` + `.hue-*`, `.empty-state`, `.legend`.
  Prefix feature classes with the feature name (`.prompt-…`, `.atlas-…`) to avoid collisions.
- **Look: calm and simple, like Chrome's own UI** (the user asked for this on 2026-12-13). Dark background `#1f2021`,
  neutral grey surfaces, one soft blue accent, Google's muted signal colours, Google Sans, pill-shaped buttons, hairline
  borders. **No neon, no gradients, no glows or coloured shadows**: `--grad`/`--grad-gold` are flat on purpose, and a
  `.hue-*` is one soft tone used as a tonal tile (`.hud-icon`: 16% tint + coloured icon). **Do not restyle the UI**
  (the user is happy with it, 2026-12-13).
- **Themes** (`THEMES` in js/views/settings.js): Dark (default, unchanged), Light, Black (OLED), Dusk (violet dark),
  Sepia (warm paper). A new theme = a UI token block in base.css + a map palette in map.css + a `THEMES` entry.
- **The map has its own palette, designed apart from the UI** (css/map.css, one per theme). Dark is a night atlas:
  near-black sea `#141516`, warm stone land `#474540`, fine light borders. The user found the old navy sea
  horrible: no blue seas in the dark-family themes.
- **Never depend on `requestAnimationFrame` for essential rendering or game logic.** Automation windows throttle
  rAF. Use it only for pure animation; use `setTimeout` or synchronous code for anything that must happen.
  `WorldMap` needs no layout and can be constructed synchronously.
- Every engine/view returns `{ destroy() }` that clears **all** timers, window listeners and `WorldMap`s.
- Never pass `null` to `el.replaceChildren(...)` or `el.append(...)` (the DOM renders it as the text "null").
  Filter first, or build through `h()` which skips nulls.
- Unfinished modes: registry entries with `status: 'soon'` show "Coming soon" and their route is guarded;
  `FEATURES.atlas` in `js/quiz/registry.js` gates the Atlas. When an engine ships, remove its `status` (and flip
  `FEATURES.atlas` to `true` when the Atlas ships).
- **Answers are always typed: no multiple choice in any mode** (the user decided this on 2026-12-13). Clicking the
  map stays where clicking is the point (Find on the Map, Mystery).
- Keyboard-first: Enter submits, Esc pauses (the session handles Esc), focus stays in the input.
- Accessibility: real `<button>`s, `aria-label` on icon-only buttons, `aria-live` for feedback text.
- Copy tone: short, encouraging, learning-oriented. Never mock the player.

## Data model (`js/core/data.js`)

`await loadData()` runs once at boot. Afterwards use **`geo`** synchronously:

- `geo.countries` (197; 193 UN + Vatican, Palestine, Kosovo, Taiwan), `geo.byId` (Map), `geo.territories`
  (GeoJSON features, ids `T:<name>`, `properties.of` = sovereign), `geo.countryMatcher`, `geo.capitalMatcher`.
- Country: `id` (cca3, **Kosovo is `UNK`**), `iso2`, `name`, `official`, `aliases[]`, `capital`,
  `capitals[]` (accepted answers), `capitalNote`, `continent`, `subregion`, `region` (key), `area`, `population`,
  `landlocked`, `borders[ids]`, `neighbors[objects]`, `languages[]`, `currencies[{code,name,symbol}]`, `demonym`,
  `un`, `feature` (GeoJSON or **null for Tuvalu**), `center` [lon,lat] (main landmass), `capitalPos` [lon,lat],
  `samples` (border points), `popRank`, `areaRank`.
- **Coordinates are `[lon, lat]` everywhere in JS** (d3 order).
- Helpers: `countriesIn(regionKey)`, `REGIONS` (`world, africa, asia, europe, north-america, south-america,
  oceania`), `regionOf(key)`, `REGION_VIEWS`, `mapOptionsForRegion(key)` (Oceania is Pacific-centred),
  `flagUrl(c)`, `mainPolygon(c)`, `haversine(a,b)`, `bearing(a,b)`, `compass(deg)`, `compassLong(deg)`,
  `countryDistance(idA,idB)` (km between borders, 0 for neighbours), `pointToCountry(lonlat,id)`, `countryAt(lonlat)`,
  `fmtArea`, `fmtPopulation`, `fmtKm`. `loadShapes()` → Map id → `{ w, h, d, dots?, sparse? }` silhouettes from
  `data/shapes.json` (fetched on first use; no entry for Vatican City, Monaco, San Marino, Nauru).
  `loadAtlas()` → the Atlas reading from `data/atlas.json` (fetched on first use; see js/core/data.js for the shape).
- Matching (`js/core/match.js`) is forgiving but never guesses: case, accents, punctuation and spaces don't matter
  ("newzealand"), "and/the/of" are optional ("Bosnia Herzegovina"), abbreviations expand ("S Korea", "Dem Rep
  Congo", "Czech Rep", "Solomon Is", UK/USA/DRC/UAE/GB/RSA…), and "Congo"/"Korea" are shared by two countries.
  API: `matchAll(text, pool) → [ids]` (2 ids for shared names), `match()` (first id), `isAmbiguous(text, id, pool)`
  ("UK" could still be Ukraine; a trailing space means the word is finished), `extensions()`, `continuation()`,
  `canContinue()`, `fuzzy(text, pool) → {id, dist}|null` (one clearly-closest name, swapped letters count as one
  edit), `near(text, pool)` ("did you mean"), `suggest(text, pool, limit)`, `editDistance(a, b)`.
- **Typing answers:** list-style modes MUST use `attachAnswerInput(input, {...})` from `js/quiz/answer-input.js`
  (see typeall.js/borders.js). It handles instant accept (also for names that start a longer one: "UK" counts at
  once, and typing on into "Ukraine" carries over so Ukraine counts too), absorbing the rest of
  long names ("Czech" → "…Republic"), shared names, typo acceptance on Enter, and `explainNonCountry()` notes
  ("England is part of the United Kingdom", territories, historical states). Single-answer modes: correct if
  `matchAll(text)` includes the expected id, else try `fuzzy(text)` on Enter, else `explainNonCountry` / `near`.

## WorldMap (`js/map/worldmap.js`)

`new WorldMap(container, { ...mapOptionsForRegion(region), interactive, zoomable, controls, tooltip(c), tooltipAll,
territoryTooltip(f), onClick(c, e), onTerritoryClick(f, e), onBackgroundClick([lon,lat], e), onHover(c|null), borderless,
blank })` — `blank: true` hides the whole base map: countries appear only once they get a state, and lines come from
`addPath(geometry, {cls})` (any GeoJSON line, e.g. `pairGeometry(pair)`; Points become a fixed-size dot), `clearPaths()`.

- **Every map is a flat Mercator map** (the user asked for this on 2026-12-13): no grid (`graticule` defaults to
  false), the sea (`--ocean`) fills the whole frame, shapes match the Shapes silhouettes. `projection: 'natural'`
  (Natural Earth) still exists but nothing uses it. `setShape(id, geometry|null)` draws one country with another
  geometry on that map only (Grow the Map leaves far islands out).

- States (one per country; CSS `is-<state>`): `correct found neighbor missed target active selected hint dim`.
  `setState(id, s|null)`, `setStates({id: s})`, `getState(id)`, `clearStates()`. Heat/mastery colours:
  `setFill(id, css)`, `clearFills()`. `setInPlay(ids|null)` dims the others and makes them non-clickable
  (clicks on them go to `onBackgroundClick`). `flash(id, 'wrong'|'good', ms)`.
- Camera: `focusRegion(key, {duration})`, `focusBBox(bbox)`, `zoomToCountry(id, {context, maxScale})`,
  `fitIds(ids)`, `resetZoom()`, `zoomBy(f)`. Overlay: `addMarker([lon,lat], {cls:'capital'|'guess', r, label})`,
  `addLabel(id, text)`, `addLine(a, b, {cls})`, `pulse(id|[lon,lat], {cls:'pulse-good'|'pulse-bad'})`,
  `clearOverlay()`. Utils: `pointerLonLat(e)`, `project(lonlat)`. Microstates get clickable dots automatically.
- Always `map.destroy()` in your `destroy()`.

## Quiz engine contract

```js
// js/quizzes/<engine>.js
export default {
  start(stage, { quiz, config, session }) { /* render into stage */ return { destroy() {} }; },
};
```

- `config` = `{ region, mode ('type'|'click'), count (number|'all'), ids (explicit country ids|null),
  timed, timeLimit (seconds|null), skill, seed, variant }`. Use `mulberry32(config.seed)` from
  `js/core/rng.js` for shuffles (`shuffle(arr, rand)`, `sample`, `pick`).
- `session.begin({ total, timeLimit, onTimeUp, showCombo, showScore })` once, at the start.
- Per answer: `session.correct({ id, skill, anchor })` / `session.wrong({ id, skill, anchor })` (they handle the
  in-a-row counter, sound, a floating ✓/✗ and the per-country answer history via `store.recordAnswer` when `skill`+`id`
  are given). `session.breakCombo()` for skips/hints. `session.setScore(n, total?)`, `session.setStatus(text)`,
  `session.setTitle(title, sub?)`. Respect `session.isPaused`.
- **There is NO XP, no levels/ranks, no daily XP goal, no stars and no visible "mastery" score** — the user removed
  them and will design a new progression system later. Do not add any of these back. What exists: personal bests
  (score/total/time + optional metric), achievements and the in-a-row counter. **The day streak (2026-12-13), the
  Daily Challenge, Smart Review and every "Practice" button (2026-12-16) were removed too**: do not bring them back.
- End: `session.finish({ score, total, gaveUp, missed: [ids], metric: {label, value, lowerIsBetter}?,
  mapStates: {id: 'correct'|'missed'|'found'}?, details: [{ id, correct, given, expected }]? })`. Set
  `session.onGiveUp = () => finish(...gaveUp: true)` so Give up reveals answers properly.
- Skills for the answer history: `'map' | 'flag' | 'capital' | 'shape'` (`store.SKILLS`; recorded, nothing reads it now).
- `js/quizzes/typeall.js` is the **reference implementation**. Mirror its structure, input handling and cleanup.

## Store & gamification (`js/core/store.js`)

`getState()` (stats, activity = answers per day, bests, cleared, achievements, atlasSeen, settings; old
`dailyChallenge` results are kept but unused), `recordAnswer(skill, id, ok)`, `recordPlainAnswer(ok)`,
`bestFor(quizId, region)` → `{ score, total, pct, timeMs, metric, at }`, `playsFor(quizId)`, `markAtlasSeen(id)`,
`setting(k)`, `setSetting(k,v)`, `on(evt, fn)` (`change achievement settings`).
**Achievements** (`js/core/achievements.js`) are only about finishing modes, continent by continent (the user's
design): one per mode per continent (`<quizId>-<region>`, tier from mode `level` + continent `level`), "Master of
<continent>" (every mode there), World runs (platinum), and two `godlike` ones: `world-builder` (Grow the Map of the
whole world) and `godlike` (every mode in every continent). A run finishes a region when the session's
`result.full` (`fullRun(quizId, config)`: whole region, no ids/list) and score === total without giving up;
`recordQuiz` then sets `state.cleared['<quizId>|<region>']`, which the checks read. `store.backfillClears()` credits
old perfect bests once at boot (`fullSize()`). Exports: `ACHIEVEMENTS`, `ACH_MODES`, `ACH_GROUPS`, `CONTINENTS`,
`TIER_COLORS`, `fullRun`, `fullSize`. A new quiz mode that should count goes in `ACH_MODES`.
FX: `toast({title,msg,icon,kind})`, `modal({...})`, `confirmDialog`, `confetti()`, `floatText`, `countUp`.
Sound: `sfx.correct() wrong() combo(n) reveal() finish() levelup() achievement() click() tick()`.
Router: `navigate('#/…')`, routes `#/`, `#/play/:id?region&mode&n&timed&ids&skill`, `#/atlas[/:id]`, `#/progress`,
`#/account[?reset=1]`, `#/join/:code` (group invite), `#/social/:tab[/:id]`.
Use `history.replaceState(null, '', '#/atlas/FRA')` to update the URL without re-mounting.
**Command palette** (`js/views/palette.js`, styles at the end of css/components.css): Ctrl+K / ⌘K or the top-bar
Search button; searches quiz modes, countries (→ Atlas), community lists, pages and themes. Add new pages to `PAGES`.
UI refresh of 2026-12-16 (palette, calm cards, typography, Jump back in) is four separate commits so the user can
revert any one: keep future UI experiments as separate commits too. (A fifth, a "first step" button for new players
instead of the stat tiles, was not wanted.)

## Feature specs

**prompt engine** (`js/quizzes/prompt.js`, `css/modes/prompt.css`). One engine, variants via `config.variant`:
- `flag`: a big flag (`.flag-lg`) → name the country. `capital`: "What is the capital of X?" with a flag-sm →
  answer the capital (`geo.capitalMatcher.match(text, new Set([id]))`); the reveal shows
  `capitalNote` and a small WorldMap with `addMarker(capitalPos, {cls:'capital', label})`. `shape`: the country
  silhouette as it looks on a flat (Mercator) map, from `loadShapes()` (tools/build_shapes.py), one flat hue fill
  → name it. Shapes waits for the file; if it can't load, it says so (Try again).
  `mapid`: a persistent WorldMap with the target in state `target`, `zoomToCountry(id, {context: 3})` → name it.
  (The `mixed` Daily Challenge and `review` Smart Review variants were removed, 2026-12-16.)
- Pool: `config.ids` or `countriesIn(region)`; length `count` ('all' = whole pool); seeded order.
- Typed answers only: Enter submits; forgive 1 typo for answers ≥ 6 letters (`editDistance` ≤ 1) and say so; a Skip button
  counts as wrong. Match countries against **all** countries so wrong-but-real answers are named in feedback.
- After each answer: a `.reveal-card` (✓/✗, the correct answer, one learning fact such as capital, continent or
  neighbours). Auto-advance ~1.1 s after correct; after wrong, wait for Enter/Next so they can study. Progress dots.
  `session.correct/wrong({ id, skill: question's skill, points: 10 })`. Finish with `missed`, `details`
  (`expected` = name or capital), and `mapStates` for `mapid`.

**findmap engine** (`js/quizzes/findmap.js`, `css/modes/findmap.css`): "Find X" → click it on the map.
- Pool `config.ids` or region; `count`; WorldMap with region rotation, `setInPlay(pool or region)` when not world,
  `focusRegion`. Top prompt bar: flag-sm + big name + 3 attempt pips + Skip.
- First wrong click → `session.wrong({id, skill:'map'})` once per question (mastery), later misses only
  `breakCombo()`. Feedback: flash the clicked country, "That's Peru. Bolivia is 610 km south-east", with an arrow
  rotated by `bearing(clicked.center, target.center)`. Ocean click: "That's ocean. X is N km NE of there"
  (`pointToCountry`). After 3 misses, reveal (`missed`, pulse, `zoomToCountry`) with a Next button.
- Found on try 1/2/3; tries 2 and 3 call `session.correct()` **without** id/skill, so the answer history keeps
  the first-try miss. States `correct` (first try) or `found`. Auto-next after ~700 ms.
- Finish: score = found within 3 tries, `missed`, `mapStates`, `details`.

**mystery engine** (`js/quizzes/mystery.js`, `css/modes/mystery.css`): hot/cold.
- Hidden target from the region pool (seeded). Guess by typing (autocomplete via `geo.countryMatcher.suggest`,
  arrows + Enter) **or by clicking the map**. Any real country is a valid guess, even outside the region.
- Each guess: `countryDistance(guess, target)` → `setFill` from `d3.scaleSequential(d3.interpolateYlOrRd)
  .domain([12000, 0])` (clamped), 0 km = "Borders it!". A guess list sorted by distance shows flag, name, km, and
  an arrow rotated by `bearing` toward the target, with the closest one highlighted.
- Hints unlocked after 5 / 8 / 12 guesses: continent (or coastline/neighbours/population), subregion, first letter.
- Win: `session.correct()`, confetti, finish `{ score: 1, total: 1, metric: { label: 'Guesses', value: n,
  lowerIsBetter: true }, mapStates }`.
  Give up reveals the target (zoom + pulse). `showCombo: false`.

**borders engine** (`js/quizzes/borders.js`, `css/modes/borders.css`): Borders Blitz.
- Pool = region countries with ≥ 1 land border inside the pool; others greyed (`setInPlay(pool)`).
- Typing works like typeall (auto-accept + ambiguity wait + Enter). Naming X marks X `correct` and its in-pool
  neighbours `found`; covered = union. Naming an already-covered-but-unguessed country is allowed (it expands);
  naming an already-guessed one gives "already used". A real country outside the pool gets "has no land borders here".
- Timer `config.timeLimit`. Side panel: guess log
  ("Germany +9"), coverage bar, tip ("countries with many neighbours cover the most ground").
- Finish: score covered/total, metric `{label:'Guesses', value, lowerIsBetter: true}`, missed, mapStates.

**atlas view** (`js/views/atlas.js`, `css/views/atlas.css`, export `mount(root, params, query)`).
- Full-height map + right info panel (~380 px). Toolbar: search with autocomplete (`/` focuses), region chips
  (`focusRegion`), Random button. Tooltips with country names; territories show "Greenland · Denmark".
- Select (click / search / `#/atlas/:id`): state `selected`, neighbours `neighbor`, `zoomToCountry`, capital
  marker, `store.markAtlasSeen(id)`, `history.replaceState` the URL. Panel: flag-lg, name + official, continent and
  subregion chips, About (Wikipedia summary, then a small list of the states/provinces/regions by type, long ones
  folded after 20 names, + link; names are shortened in the build: "Adana Province" → "Adana"), the capital (note, population, elevation, founded, summary,
  fun facts, link), "Did you know?", population/area/density with ranks, Languages (official + also spoken, "Show
  more"), Good to know (currencies, demonym, coast, UN status, calling code, web domain, driving side, highest point,
  anthem), neighbour chips (click to select), Learn more (Wikipedia, Wikivoyage, OpenStreetMap,
  credits). The reading comes from `loadAtlas()` (data/atlas.json), so the panel re-renders when it arrives. CTAs:
  "Quiz this region" → `#/play/find?region=…`, "Name its neighbours" → `#/play/neighbors?ids=ID` (when it has any).
- No selection: a welcoming intro + continent counts + tips. Esc clears selection. Territory click → small card.

**home** (`js/views/home.js`, `css/home.css`): hero (greeting, stats, spotlight map), the install banner, **Jump back in** (up to 4 recent quizzes from
`state.recent`, one click to replay), **Quiz modes** (region chips + calm cards: no tag chips, best only when there
is one), then a **Community** preview below them: at most 4 favourite lists
(`featuredCards()` from js/views/community.js) and "Explore all … community quizzes" → `#/community`. No Daily
Challenge, Smart Review or Atlas cards (the user's request, 2026-12-16; the Atlas is in the top bar).

**progress view** (`js/views/progress.js`, `css/views/progress.css`, export `mount(root)`).
- Header: "N answers and counting", continents mastered, quizzes played, accuracy, achievements x/y.
- No activity heatmap (removed at the user's request, 2026-12-15). With accounts on and signed out: a "keep your
  progress safe, sign in" card.
- Achievements grouped by continent, then the world, then Godlike (unlocked: tier-coloured medal + date; locked:
  muted + lock icon). Personal-bests table from
  `getState().bests` (keys `quizId|region|mode`) with score and time. Empty states for new players.

**Also built (see each file's header comment for details):**
- **neighbors** (`#/play/neighbors?ids=DEU` or `?region=…&n=5`): name every country bordering the highlighted one.
- **chain** "Grow the Map" (blank map): every answer is a PAIR, two neighbours ("France Germany") or a country and
  a water ("Spain Atlantic"; seas such as "Mediterranean" count as their ocean); it draws that border or coastline.
  After the first pair, each pair must touch the map (oceans are how you cross the sea); a country fills in when all
  its pairs are named. Data: `loadPairs()` → `{ waters, waterById, waterMatcher, pairs, byKey, far }` and
  `pairGeometry(pair, skipArcs?)` in js/core/data.js, from data/pairs.json (tools/build_pairs.py). In a region quiz,
  outlying parts (`far`: not chained to the main landmass by the silhouette rules) outside the region's view are
  neither drawn nor filled (no Canaries or French Guiana in Europe; Alaska stays in North America), and a pair with
  nothing left in view (Russia + Pacific in Europe) is not in the quiz. Typing accepts "Chad Niger" at once and
  carries on into "Chad Nigeria", like answer-input.js.
- **lists** + `js/quiz/lists-catalog.js` + `#/community`: 50+ community-style lists (landlocked, islands, letters,
  rankings, languages, euro, EU/NATO/G7/G20/ASEAN) and the "first two letters" speed game (`#/play/list?list=<key>`).
- **create / userquiz / social** (`#/create`, `#/quiz/:id`, `#/quiz/s.<base64url>` share links, `#/quiz/builtin:<id>`,
  `#/social/:tab`): user-made quizzes, ratings, comments, groups (live group chat, members, invite links),
  direct messages, people (`#/social/people/:id` public profiles). Everything goes through
  `js/community/backend.js`: the OnlineBackend when a server is configured, else local-only (honest empty states,
  no fake users). User-made quizzes play through existing engines with `&ids=…&cq=<id>&title=…`
  (+ `&timed=1&time=<s>`).

## Accounts & the online community (docs/COMMUNITY.md)

- **Not connected yet** (the user's choice, 2026-12-15): `SUPABASE_URL`/`SUPABASE_ANON_KEY` in js/core/config.js are
  empty, so the site runs in local mode. Do not connect a project unless the user asks.
- Email + password only (`account.signUp/signIn/signOut/sendPasswordReset/updatePassword/deleteAccount`). Email
  links come back as `#access_token=…&type=signup|recovery`; `account.consumeRedirect()` (main.js, at load and on
  hashchange, before the router) turns them into a session and routes to `#/account`.
- Server calls only through `account.rest(path, {method, body, prefer})` / `account.rpc(name, args)` (PostgREST,
  plain fetch: no supabase-js). Every table/view/RPC the client uses is in supabase/schema.sql and mirrored in
  tools/mock_supabase.py: change all three together.
- Progress: js/core/sync.js merges the account's `progress` row with the device (`store.mergeProgress`, lossless)
  and publishes `profiles.summary` (achievement count + ids, continents mastered, quizzes, accuracy) for profile
  pages. **No leaderboards or rankings anywhere** (the user doesn't want them, 2026-12-15). `store.progressOwner()` says whose progress the device holds; signing out clears it.
- Online and signed out, writes throw `CommunityError('auth')`; `showError` (userquiz.js) then opens
  `signInDialog()` from js/views/account.js. Chats poll every 3.5 s while open and visible (no realtime socket).
- Test locally with `python3 tools/mock_supabase.py 8771` and, in the console on localhost,
  `localStorage.setItem('orbis.dev.server', JSON.stringify({url:'http://localhost:8771', key:'mock-anon-key'}))`.

## The agent team (`.claude/agents/`, `.claude/workflows/`)

| Agent | Model | Job |
|---|---|---|
| `geo-builder` | opus · high | implements features to spec, owns only its assigned files |
| `code-reviewer` | opus · high | read-only review: bugs, contract violations, leaks, a11y; returns findings |
| `ui-designer` | sonnet · high | visual polish, layout, motion, copy, within the design tokens |
| `qa-tester` | sonnet · medium | drives the app headlessly (`tools/shot.py`) and reports reproducible bugs with screenshots |
| `data-curator` | haiku · medium | verifies and curates geography data (aliases, capitals, notes), rebuilds `data/` |

Workflows: `/ship-feature` (build → review → fix → QA → fix for one feature) and `/review-app` (parallel
code + UX + data + runtime audit with a consolidated report).
