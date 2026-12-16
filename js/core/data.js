/* global d3, topojson */
/**
 * Geography data layer. Call `await loadData()` once at boot; afterwards use `geo` synchronously.
 *
 * COORDINATES: everything in JS is [lon, lat] (d3 order). The raw JSON uses [lat, lon] for
 * `latlng`/`capitalLatLng`; loadData converts them to `center` / `capitalPos`.
 *
 * Country object (raw fields from data/countries.json + fields added here):
 *   id 'FRA' (cca3; Kosovo is 'UNK'), iso2 'FR', name, official, aliases[], capital, capitals[] (accepted answers),
 *   capitalNote, continent ('Africa'|'Asia'|'Europe'|'North America'|'South America'|'Oceania'), subregion,
 *   area (km²), population, landlocked, borders [ids], languages [str], currencies [{code,name,symbol}],
 *   demonym, un (bool), hasShape (false only for Tuvalu)
 *   + region (region key, e.g. 'north-america'), feature (GeoJSON Feature | null), center [lon,lat] (main landmass),
 *     capitalPos [lon,lat] | null, samples [[lon,lat]…] (border points for distances), neighbors [country…],
 *     popRank, areaRank (1 = largest)
 */
import { Matcher } from './match.js';

export const REGIONS = [
  { key: 'world', label: 'World', short: 'World', continent: null, color: '#78d9ec', emoji: '🌍' },
  { key: 'africa', label: 'Africa', short: 'Africa', continent: 'Africa', color: '#fdd663', emoji: '🌍' },
  { key: 'asia', label: 'Asia', short: 'Asia', continent: 'Asia', color: '#f28b82', emoji: '🌏' },
  { key: 'europe', label: 'Europe', short: 'Europe', continent: 'Europe', color: '#a8c7fa', emoji: '🌍' },
  { key: 'north-america', label: 'North America', short: 'N. America', continent: 'North America', color: '#fcad70', emoji: '🌎' },
  { key: 'south-america', label: 'South America', short: 'S. America', continent: 'South America', color: '#81c995', emoji: '🌎' },
  { key: 'oceania', label: 'Oceania', short: 'Oceania', continent: 'Oceania', color: '#d7aefb', emoji: '🌏' },
];

/**
 * Map framing per region. `rotate` = central meridian (Oceania is centred on the Pacific so Samoa/Tonga
 * are not split across the map edge). `bbox` = [[lonW, latS], [lonE, latN]] used by WorldMap.focusRegion().
 */
export const REGION_VIEWS = {
  world: { rotate: 0, bbox: null },
  africa: { rotate: 0, bbox: [[-26, -36], [58, 38]] },
  asia: { rotate: 0, bbox: [[26, -11], [148, 56]] },
  europe: { rotate: 0, bbox: [[-25, 34], [50, 71]] },
  'north-america': { rotate: 0, bbox: [[-168, 6], [-52, 72]] },
  'south-america': { rotate: 0, bbox: [[-82, -56], [-34, 13]] },
  oceania: { rotate: -160, bbox: [[110, -48], [205, 22]] },
};

export const geo = {
  ready: false,
  countries: [],
  byId: new Map(),
  byIso2: new Map(),
  territories: [],
  topo: null,
  land: null,
  countryMatcher: new Matcher(),
  capitalMatcher: new Matcher(),
};

export async function loadData() {
  if (geo.ready) return geo;
  const [meta, topo] = await Promise.all([
    fetch('data/countries.json').then((r) => {
      if (!r.ok) throw new Error('countries.json ' + r.status);
      return r.json();
    }),
    fetch('data/world.topo.json').then((r) => {
      if (!r.ok) throw new Error('world.topo.json ' + r.status);
      return r.json();
    }),
  ]);
  geo.topo = topo;

  const groups = new Map();
  for (const g of topo.objects.countries.geometries) {
    if (!groups.has(g.id)) groups.set(g.id, []);
    groups.get(g.id).push(g);
  }
  const toGeometry = (gs) => (gs.length === 1 ? topojson.feature(topo, gs[0]).geometry : topojson.merge(topo, gs));

  for (const c of meta.countries) {
    const gs = groups.get(c.id);
    c.feature = gs ? { type: 'Feature', id: c.id, properties: { name: c.name }, geometry: toGeometry(gs) } : null;
    c.center = c.feature ? mainCentroid(c.feature) : [c.latlng[1], c.latlng[0]];
    c.capitalPos = c.capitalLatLng ? [c.capitalLatLng[1], c.capitalLatLng[0]] : null;
    c.samples = samplePoints(c.feature, c.center);
    c.region = regionKeyOf(c.continent);
    geo.byId.set(c.id, c);
    geo.byIso2.set(c.iso2, c);
    geo.countryMatcher.add(c.id, c.aliases, c.name);
    if (c.capitals && c.capitals.length) geo.capitalMatcher.add(c.id, c.capitals, c.capital);
  }
  geo.countries = meta.countries;
  for (const c of geo.countries) c.neighbors = c.borders.map((id) => geo.byId.get(id)).filter(Boolean);
  [...geo.countries].sort((a, b) => (b.population || 0) - (a.population || 0)).forEach((c, i) => (c.popRank = i + 1));
  [...geo.countries].sort((a, b) => (b.area || 0) - (a.area || 0)).forEach((c, i) => (c.areaRank = i + 1));

  for (const [id, gs] of groups) {
    if (!String(id).startsWith('T:')) continue;
    geo.territories.push({ type: 'Feature', id, properties: gs[0].properties || { name: id.slice(2) }, geometry: toGeometry(gs) });
  }
  geo.land = topojson.feature(topo, topo.objects.land);
  geo.ready = true;
  return geo;
}

/* ------------------------------------------------------------------ border pairs (Grow the Map) */

let pairsPromise = null;
const pairGeoms = new Map();

/**
 * Every nameable border, loaded on demand from data/pairs.json (built by tools/build_pairs.py). Resolves to
 *   { waters, waterById, waterMatcher, pairs, byKey }
 *   waters: [{ id: 'ATL'|'PAC'|'IND'|'ARC'|'SOU'|'CAS', name: 'Atlantic Ocean', short: 'Atlantic', aliases[], seas[],
 *              label: [lon, lat] }]  (seas = names that count as that water, e.g. "Mediterranean" → Atlantic)
 *   pairs: [{ key: 'DEU|FRA' (land/touch) or 'FRA|~ATL' (coast/dot), a, b, kind }]
 *     kind 'land'  : two neighbouring countries (a < b), drawn as their shared border line
 *     kind 'touch' : neighbours whose border is too small to draw (Spain–Morocco, Botswana–Zambia): a point
 *     kind 'coast' : a = country, b = water id: that country's coastline on that water
 *     kind 'dot'   : a coastal country with no drawable coast (Tuvalu): a point
 *   waterMatcher: a Matcher over water names, aliases and seas (ids 'ATL'…).
 *   far: [[country id, geometry index, polygon index, [lon, lat]]] outlying parts (the Canaries, French Guiana, Alaska)
 *        that aren't chained to the country's main landmass; Grow the Map hides those outside a region's view.
 * Use pairGeometry(pair) for the GeoJSON geometry to draw (MultiLineString, or Point for touch/dot).
 */
export function loadPairs() {
  if (!pairsPromise) {
    pairsPromise = fetch('data/pairs.json')
      .then((r) => {
        if (!r.ok) throw new Error('pairs.json ' + r.status);
        return r.json();
      })
      .then((raw) => {
        const waterMatcher = new Matcher();
        for (const w of raw.waters) waterMatcher.add(w.id, [w.name, w.short, ...w.aliases, ...w.seas], w.name);
        const pairs = [];
        // Water ids can equal country ids ('IND' = India and the Indian Ocean), so coast keys mark the water: 'BGD|~IND'.
        const add = (a, b, kind, extra) => pairs.push({ key: kind === 'coast' || kind === 'dot' ? `${a}|~${b}` : `${a}|${b}`, a, b, kind, ...extra });
        for (const [a, b, arcs] of raw.land) add(a, b, 'land', { arcs });
        for (const [a, b, point] of raw.touch) add(a, b, 'touch', { point });
        for (const [a, w, ranges] of raw.coast) add(a, w, 'coast', { ranges });
        for (const [a, w, point] of raw.dot) add(a, w, 'dot', { point });
        return {
          waters: raw.waters,
          waterById: new Map(raw.waters.map((w) => [w.id, w])),
          waterMatcher,
          pairs,
          byKey: new Map(pairs.map((p) => [p.key, p])),
          far: raw.far || [],
        };
      })
      .catch((err) => {
        pairsPromise = null;
        throw err;
      });
  }
  return pairsPromise;
}

/* ------------------------------------------------------------------ silhouettes (Shapes quiz) */

let shapesPromise = null;

/**
 * Country silhouettes, loaded on demand from data/shapes.json (built by tools/build_shapes.py from Natural Earth
 * 1:10m, on a Mercator flat map centred on each country). Resolves to a Map id → { w, h, d, dots?, sparse? }:
 * `d` is an SVG path (fill-rule evenodd) in a box whose longest side is 1000 units (w × h), `dots` = [x, y] centres
 * of islands too small to see in atoll nations. Vatican City, Monaco, San Marino and Nauru have no entry.
 */
export function loadShapes() {
  if (!shapesPromise) {
    shapesPromise = fetch('data/shapes.json')
      .then((r) => {
        if (!r.ok) throw new Error('shapes.json ' + r.status);
        return r.json();
      })
      .then((raw) => new Map(Object.entries(raw.shapes)))
      .catch((err) => {
        shapesPromise = null;
        throw err;
      });
  }
  return shapesPromise;
}

/* ------------------------------------------------------------------ Atlas reading (data/atlas.json) */

let atlasPromise = null;

/**
 * Extra reading for the Atlas, loaded on demand from data/atlas.json (tools/build_atlas.py: Wikidata, Wikipedia
 * summaries and the hand-written fun facts in tools/atlas_facts.json). Resolves to { credits, countries: { id →
 * { about, links: { wikipedia, wikivoyage, osm, wikidata }, languages: { official, other, otherTotal },
 * quick: { calling, tld, drives, anthem, highest: { name, m } },
 * capital: { name, about, wikipedia, population, popYear, elevation, founded, facts }, facts,
 * divisions: { groups: [{ type, plural, names: [...] }], note } } } } (states, provinces…, biggest group first).
 * Every field is optional. A failed load can be retried (the promise is reset).
 */
export function loadAtlas() {
  if (!atlasPromise) {
    atlasPromise = fetch('data/atlas.json')
      .then((r) => {
        if (!r.ok) throw new Error('atlas.json ' + r.status);
        return r.json();
      })
      .catch((err) => {
        atlasPromise = null;
        throw err;
      });
  }
  return atlasPromise;
}

/**
 * GeoJSON geometry of a pair from loadPairs(): the border or coastline as a MultiLineString, or a Point.
 * `skipArcs` (Set of arc indices) leaves those pieces out (hidden outlying islands); null when nothing is left.
 */
export function pairGeometry(pair, skipArcs = null) {
  const skip = skipArcs && skipArcs.size ? skipArcs : null;
  if (!skip && pairGeoms.has(pair.key)) return pairGeoms.get(pair.key);
  let g;
  if (pair.point) g = { type: 'Point', coordinates: pair.point };
  else if (pair.arcs) {
    const arcs = skip ? pair.arcs.filter((i) => !skip.has(i)) : pair.arcs;
    g = arcs.length ? topojson.feature(geo.topo, { type: 'MultiLineString', arcs: arcs.map((i) => [i]) }).geometry : null;
  } else {
    const lines = pair.ranges.filter(([arc]) => !skip || !skip.has(arc)).map(([arc, i0, i1]) =>
      topojson.feature(geo.topo, { type: 'LineString', arcs: [arc] }).geometry.coordinates.slice(i0, i1 + 1));
    const coords = lines.filter((l) => l.length > 1);
    g = coords.length || !skip ? { type: 'MultiLineString', coordinates: coords } : null;
  }
  if (!skip) pairGeoms.set(pair.key, g);
  return g;
}

/* ------------------------------------------------------------------ lookups */

export const getCountry = (id) => geo.byId.get(id);
export const regionOf = (key) => REGIONS.find((r) => r.key === key) || REGIONS[0];
export const regionKeyOf = (continent) => (REGIONS.find((r) => r.continent === continent) || REGIONS[0]).key;

/** Countries in a region key ('world' = all). */
export function countriesIn(regionKey = 'world') {
  if (!regionKey || regionKey === 'world') return geo.countries;
  return geo.countries.filter((c) => c.region === regionKey);
}

/** Flag image URL (local SVG). */
export const flagUrl = (c) => `assets/flags/${(typeof c === 'string' ? geo.byId.get(c).iso2 : c.iso2).toLowerCase()}.svg`;

/** Options for WorldMap for a given region (rotation). */
export const mapOptionsForRegion = (regionKey) => ({ rotate: (REGION_VIEWS[regionKey] || REGION_VIEWS.world).rotate });

/* ------------------------------------------------------------------ geometry helpers */

function mainCentroid(feature) {
  const g = feature.geometry;
  if (g.type === 'Polygon') return d3.geoCentroid(feature);
  let best = null;
  let bestArea = -1;
  for (const coords of g.coordinates) {
    const poly = { type: 'Polygon', coordinates: coords };
    const a = d3.geoArea(poly);
    if (a > bestArea) {
      bestArea = a;
      best = poly;
    }
  }
  return d3.geoCentroid(best);
}

/** The largest polygon of a country (used for zooming / silhouettes). */
export function mainPolygon(c) {
  if (!c.feature) return null;
  const g = c.feature.geometry;
  if (g.type === 'Polygon') return { type: 'Feature', geometry: g, properties: {} };
  let best = null;
  let bestArea = -1;
  for (const coords of g.coordinates) {
    const poly = { type: 'Polygon', coordinates: coords };
    const a = d3.geoArea(poly);
    if (a > bestArea) {
      bestArea = a;
      best = poly;
    }
  }
  return { type: 'Feature', geometry: best, properties: {} };
}

function samplePoints(feature, center, max = 320) {
  if (!feature) return [center];
  const pts = [];
  const g = feature.geometry;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  for (const poly of polys) for (const ring of poly) for (const p of ring) pts.push(p);
  const step = Math.max(1, Math.ceil(pts.length / max));
  const out = [center];
  for (let i = 0; i < pts.length; i += step) out.push(pts[i]);
  return out;
}

/* ------------------------------------------------------------------ distances */

const R = 6371;
const rad = (d) => (d * Math.PI) / 180;

/** Great-circle distance in km between [lon, lat] points. */
export function haversine([lon1, lat1], [lon2, lat2]) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Initial bearing in degrees (0 = north, 90 = east) from a to b. */
export function bearing([lon1, lat1], [lon2, lat2]) {
  const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const COMPASS_LONG = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
export const compass = (deg) => COMPASS[Math.round(deg / 45) % 8];
export const compassLong = (deg) => COMPASS_LONG[Math.round(deg / 45) % 8];

const distCache = new Map();
/** Shortest distance (km) between two countries' borders; 0 for the same country or land neighbours. */
export function countryDistance(idA, idB) {
  if (idA === idB) return 0;
  const A = geo.byId.get(idA);
  const B = geo.byId.get(idB);
  if (!A || !B) return Infinity;
  if (A.borders.includes(idB)) return 0;
  const key = idA < idB ? idA + idB : idB + idA;
  if (distCache.has(key)) return distCache.get(key);
  let min = Infinity;
  for (const p of A.samples) for (const q of B.samples) {
    const d = haversine(p, q);
    if (d < min) min = d;
  }
  distCache.set(key, min);
  return min;
}

/** Distance (km) from a point to a country (0 if inside it). */
export function pointToCountry(lonlat, id) {
  const c = geo.byId.get(id);
  if (!c) return Infinity;
  if (c.feature && d3.geoContains(c.feature, lonlat)) return 0;
  let min = Infinity;
  for (const p of c.samples) min = Math.min(min, haversine(lonlat, p));
  return min;
}

/** Which country (if any) contains a point. */
export function countryAt(lonlat) {
  for (const c of geo.countries) if (c.feature && d3.geoContains(c.feature, lonlat)) return c;
  return null;
}

/* ------------------------------------------------------------------ formatting */

export function fmtArea(km2) {
  if (km2 == null) return '—';
  return `${Math.round(km2).toLocaleString('en-US')} km²`;
}

export function fmtPopulation(n) {
  if (n == null) return '—';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} billion`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 1 : 2)} million`;
  return n.toLocaleString('en-US');
}

export function fmtKm(km) {
  if (km == null || !Number.isFinite(km)) return '—';
  if (km < 1) return '0 km';
  return `${Math.round(km).toLocaleString('en-US')} km`;
}
