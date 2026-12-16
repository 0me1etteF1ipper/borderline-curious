<div align="center">

<img src="assets/icons/icon-192.png" width="96" alt="Borderline Curious logo">

# Borderline Curious

### Learn the world, one country at a time.

Map, flag, capital and border quizzes that remember what you miss.<br>
Free, works offline, no account needed. Play in your browser or install it on Android.

<br>

**[▶&nbsp; Play now](https://0me1ettef1ipper.github.io/borderline-curious/)** &nbsp;&nbsp;·&nbsp;&nbsp;
**[Install on Android](#install-it-on-android)** &nbsp;&nbsp;·&nbsp;&nbsp;
**[What's inside](#whats-inside)**

<br>

<img src="docs/screenshots/hero.webp" width="100%" alt="Borderline Curious in a browser window and on two phones: the home screen, Grow the Map and a flags quiz">

</div>

<br>

## Install it on Android

1. Open **[0me1ettef1ipper.github.io/borderline-curious](https://0me1ettef1ipper.github.io/borderline-curious/)** in **Chrome** on your phone.
2. Tap **Install** on the "Get the Borderline Curious app" banner, or open Chrome's menu **⋮** and tap **Install app**.
3. Borderline Curious now sits with your other apps. It opens full screen, works offline and updates itself.

<img src="docs/screenshots/phones.webp" width="100%" alt="Borderline Curious on Android: home, Grow the Map, a flags quiz and the atlas">

**On a computer**, just play at the link above. In Chrome or Edge you can install it as an app too: click the
install icon at the right end of the address bar.

## What's inside

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/grow-the-map.webp" alt="Grow the Map: a map of Europe drawn only from the borders and coasts named so far"><br>
      <b>Grow the Map</b> &nbsp;<sub>NEW</sub><br>
      Start from a blank page. Name two neighbours ("France Germany") to draw their border, or a country and its ocean ("Spain Atlantic") for the coast. Oceans carry you across the sea.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/name-the-countries.webp" alt="Name the Countries: most of Europe filled in, with a checklist by subregion"><br>
      <b>Name the Countries</b><br>
      Type every country you know and watch the map fill in, region by region.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/flags.webp" alt="Flags quiz: a wrong answer explained, with both flags and a fact"><br>
      <b>Flags, Capitals and Silhouettes</b><br>
      Every answer comes with feedback and one fact worth remembering.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/find-on-the-map.webp" alt="Find on the Map: after a wrong click, a hint says which way to look"><br>
      <b>Find on the Map</b><br>
      We name it, you tap it. A miss tells you how far off you were, and in which direction.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/mystery-country.webp" alt="Mystery Country: guesses coloured from yellow to red by distance"><br>
      <b>Mystery Country</b><br>
      Hot or cold: every guess glows redder the closer it is to the hidden country.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/borders-blitz.webp" alt="Borders Blitz: most of Africa covered after a few guesses"><br>
      <b>Borders Blitz</b><br>
      Each country you name also fills in its neighbours. Cover the map in as few guesses as you can.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/atlas.webp" alt="The Atlas: a country selected with its neighbours, capital and key numbers"><br>
      <b>Atlas</b><br>
      Study mode for all 197 countries: an overview with its states or provinces, the capital and its story, every language spoken, fun facts, rankings, and links to read more.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/community.webp" alt="Community: fan-favourite lists such as landlocked countries and island nations"><br>
      <b>Community</b><br>
      50+ fan-favourite lists (landlocked, islands, the EU, first two letters…) and quizzes you make and share.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/achievements.webp" alt="Achievements grouped by continent, from Bronze to Platinum"><br>
      <b>Achievements</b> &nbsp;<sub>NEW</sub><br>
      Finish every mode in every continent, from Bronze to Platinum. Master a continent, then go for the two Godlike ones.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/themes.webp" alt="The Atlas in five themes side by side: Dark, Light, Black, Dusk and Sepia"><br>
      <b>Five themes</b> &nbsp;<sub>NEW</sub><br>
      Dark (the default), Light, Black, Dusk and Sepia, each with its own map colours.
    </td>
  </tr>
</table>

Also inside: **Name the Highlighted** and **Neighbours** (name everything that borders a country). Every quiz works for the whole world or one continent: 197 countries, the 193 UN members plus Vatican City,
Palestine, Kosovo and Taiwan.

### Made for learning

- **Forgiving typing.** Spaces, accents, capitals and "and/the/of" don't matter ("newzealand", "Bosnia
  Herzegovina"). Abbreviations work (UK, USA, DRC, UAE, S Korea), small typos are accepted with a gentle
  correction, and "UK" counts straight away. Keep typing to "Ukraine" and that counts too.
- **Feedback, not just a score.** Misses explain themselves: the right answer, where it is, and one fact.
- **Finish the world, continent by continent.** Achievements for finishing every mode in every continent (Bronze
  to Platinum by difficulty), a Master badge per continent, World runs, and two Godlike ones: grow the map of the
  entire world, and finish every mode in every continent. Plus personal bests and a year of activity.
- **Phone or computer, five themes.** Dark (the default), Light, Black, Dusk and Sepia, each with its own map
  colours. Thumb-friendly on phones, keyboard-first on computers (type, Enter, Esc).

## Run from source

```bash
git clone https://github.com/0me1etteF1ipper/borderline-curious.git
cd borderline-curious
python3 tools/serve.py          # then open http://localhost:8000
```

No install and no build step: plain JavaScript modules, with d3 and topojson bundled in `vendor/`. Every push to
`main` goes live on the site above; [CONTRIBUTING.md](CONTRIBUTING.md) has the routine for working on it together.

## Data & licences

Map shapes: Natural Earth 1:50m (public domain) via world-atlas (ISC). Country facts: mledoze/countries (ODbL).
Population: World Bank (CC BY 4.0). Capital coordinates: Natural Earth populated places. Flags: flag-icons (MIT).
Map libraries: d3 and topojson-client (ISC). Atlas reading: Wikidata (CC0), Wikipedia summaries (CC BY-SA 4.0),
ISO 3166-2 divisions via Debian iso-codes (LGPL 2.1).
