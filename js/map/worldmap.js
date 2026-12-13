/* global d3 */
/**
 * WorldMap — the shared interactive SVG map: a flat Mercator map (d3-geo), no grid, zoom and pan with d3-zoom.
 *
 *   const map = new WorldMap(container, {
 *     rotate: 0,                 // central meridian offset (use mapOptionsForRegion(region))
 *     projection: 'mercator',    // the familiar flat map, like the Shapes silhouettes ('natural' = Natural Earth)
 *     interactive: true,         // hover styles + click callbacks
 *     zoomable: true, controls: true, graticule: false,
 *     tooltip: (country) => 'text' | Node | null,          // hover label for countries
 *     territoryTooltip: (feature) => 'text' | null,       // hover label for territories (Greenland…)
 *     onClick: (country, event) => {},                    // click on an in-play country (or its dot)
 *     onTerritoryClick: (feature, event) => {},
 *     onBackgroundClick: ([lon, lat], event) => {},       // ocean / out-of-play click
 *     onHover: (country | null) => {},
 *     className: 'extra-class', borderless: false, maxZoom: 50,
 *     blank: false,              // blank canvas: no sphere, graticule, territories or countries until a country gets a
 *                                // state (then only that country shows). Draw lines with addPath().
 *   });
 *
 * States (one per country, CSS class "is-<state>" on path + dot):
 *   'correct' | 'missed' | 'target' | 'active' | 'selected' | 'hint' | 'dim' | 'guess' | 'neighbor' | 'found'
 *   map.setState(id, 'correct'); map.setState(id, null); map.clearStates();
 * Heat / mastery colours: map.setFill(id, '#f00'); map.clearFills();
 * Play area: map.setInPlay(ids|null) — others are dimmed and not clickable.
 * Camera: focusRegion(key), focusBBox([[lonW,latS],[lonE,latN]]), zoomToCountry(id), fitIds(ids), resetZoom(), zoomBy(f)
 * Overlay: addMarker([lon,lat], {cls, r, label}), addLine(a, b, {cls}), addLabel(id, text), pulse(id|[lon,lat]), clearOverlay()
 * Lines: addPath(geometry, {cls}) draws any GeoJSON line (a border, a coastline) above the countries; clearPaths()
 * Shapes: setShape(id, geometry|null) draws that country with another geometry on this map only (e.g. without far
 *   islands); null restores the full country.
 * Feedback: flash(id, 'wrong'|'good', ms)
 * Always call map.destroy() when the view unmounts.
 */
import { geo, REGION_VIEWS, mainPolygon } from '../core/data.js';
import { h, prefersReducedMotion } from '../core/dom.js';
import { icon } from '../core/icons.js';

export const MAP_W = 1000;
const TINY_AREA = 10; // projected area (viewBox units²) under which a country also gets a clickable dot
const DOT_R = 3.4;
const HIT_R = 8;
const bases = new Map();

/** Projected geometry is computed once per projection + rotation and shared by every map instance. */
function getBase(rotate = 0, kind = 'mercator') {
  const key = `${kind}|${rotate}`;
  if (bases.has(key)) return bases.get(key);
  const projection = (kind === 'mercator' ? d3.geoMercator() : d3.geoNaturalEarth1()).rotate([rotate, 0]);
  const center = -rotate;
  const pts = [];
  for (let lat = -58; lat <= 84; lat += 2) pts.push([center - 179.99, lat], [center + 179.99, lat]);
  for (let lon = -179.99; lon <= 179.99; lon += 5) pts.push([center + lon, 84], [center + lon, -58]);
  const outline = { type: 'MultiPoint', coordinates: pts };
  projection.fitWidth(MAP_W, outline);
  let path = d3.geoPath(projection);
  const b = path.bounds(outline);
  const [tx, ty] = projection.translate();
  projection.translate([tx - b[0][0], ty - b[0][1]]);
  path = d3.geoPath(projection);
  const H = Math.ceil(b[1][1] - b[0][1]);

  const countries = geo.countries.map((c) => {
    const d = c.feature ? path(c.feature) : null;
    const area = c.feature ? path.area(c.feature) : 0;
    const main = mainPolygon(c);
    return {
      id: c.id,
      d,
      area,
      xy: projection(c.center),
      mainBounds: main ? mainBoundsOf(main, path, projection, projection(c.center)) : null,
      tiny: !c.feature || area < TINY_AREA,
    };
  });
  const territories = geo.territories.map((t) => ({ id: t.id, name: t.properties.name, of: t.properties.of, d: path(t), feature: t }));
  const base = {
    rotate, projection, path, H, countries,
    byId: new Map(countries.map((x) => [x.id, x])),
    territories,
    graticule: path(d3.geoGraticule10()),
    sphere: path({ type: 'Sphere' }),
  };
  bases.set(key, base);
  return base;
}

/**
 * Bounds of a country's main polygon. When it crosses the map edge (Russia's Chukotka, Fiji) path.bounds spans the
 * whole width, so keep only the projected vertices on the same side as the centroid.
 */
function mainBoundsOf(feature, path, projection, cxy) {
  const b = path.bounds(feature);
  if (!cxy || b[1][0] - b[0][0] < MAP_W * 0.5) return b;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const ring of feature.geometry.coordinates) {
    for (const p of ring) {
      const xy = projection(p);
      if (!xy || Math.abs(xy[0] - cxy[0]) > MAP_W * 0.35) continue;
      x0 = Math.min(x0, xy[0]); y0 = Math.min(y0, xy[1]);
      x1 = Math.max(x1, xy[0]); y1 = Math.max(y1, xy[1]);
    }
  }
  return Number.isFinite(x0) ? [[x0, y0], [x1, y1]] : b;
}

export class WorldMap {
  constructor(container, opts = {}) {
    this.opts = {
      rotate: 0, projection: 'mercator', interactive: true, zoomable: true, controls: true, graticule: false, borderless: false,
      tooltip: null, tooltipAll: false, territoryTooltip: null, onClick: null, onTerritoryClick: null, onBackgroundClick: null, onHover: null,
      className: '', maxZoom: 50, blank: false, ...opts,
    };
    this.container = container;
    this.base = getBase(this.opts.rotate, this.opts.projection);
    this.projection = this.base.projection;
    this.path = this.base.path;
    this.W = MAP_W;
    this.H = this.base.H;
    this.states = new Map();
    this.fills = new Map();
    this.inPlay = null;
    this.k = 1;
    this._timers = new Set();
    this._build();
  }

  /* ---------------------------------------------------------------- build */

  _build() {
    const o = this.opts;
    const { W, H, base } = this;
    const cls = ['map-wrap', o.interactive ? 'is-interactive' : '', o.borderless ? 'is-borderless' : '', o.blank ? 'is-blank' : '', o.className].filter(Boolean).join(' ');
    this.root = h('div', { class: cls });
    const svg = d3.select(this.root).append('svg')
      .attr('class', 'worldmap')
      .attr('viewBox', `0 0 ${W} ${H}`)
      .attr('preserveAspectRatio', 'xMidYMid meet');
    this.svg = svg;
    const g = svg.append('g').attr('class', 'map-zoom');
    this.g = g;
    g.append('path').attr('class', 'map-sphere').attr('d', base.sphere);
    if (o.graticule) g.append('path').attr('class', 'map-graticule').attr('d', base.graticule);

    g.append('g').attr('class', 'map-territories')
      .selectAll('path').data(base.territories).join('path')
      .attr('class', 'territory').attr('d', (d) => d.d).attr('data-tid', (d) => d.id);

    const cg = g.append('g').attr('class', 'map-countries');
    this.paths = new Map();
    for (const x of base.countries) {
      if (!x.d) continue;
      this.paths.set(x.id, cg.append('path').attr('class', 'country').attr('d', x.d).attr('data-id', x.id).node());
    }

    const tg = g.append('g').attr('class', 'map-tiny');
    this.dots = new Map();
    for (const x of base.countries) {
      if (!x.tiny || !x.xy) continue;
      const node = tg.append('g').attr('class', 'tiny').attr('data-id', x.id).node();
      node.__xy = x.xy;
      node.__area = x.area;
      d3.select(node).append('circle').attr('class', 'tiny-hit').attr('r', HIT_R);
      d3.select(node).append('circle').attr('class', 'tiny-dot').attr('r', DOT_R);
      this.dots.set(x.id, node);
    }
    this.lines = g.append('g').attr('class', 'map-lines');
    this.overlay = g.append('g').attr('class', 'map-overlay');

    this.tip = h('div.map-tip', { role: 'tooltip' });
    this.root.append(this.tip);

    if (o.controls && o.zoomable) {
      const btn = (ic, label, fn) => h('button.map-ctl', { type: 'button', title: label, 'aria-label': label, onclick: fn }, icon(ic, { size: 16 }));
      this.root.append(h('div.map-controls',
        btn('plus', 'Zoom in', () => this.zoomBy(1.6)),
        btn('minus', 'Zoom out', () => this.zoomBy(1 / 1.6)),
        btn('maximize', 'Reset view', () => this.resetZoom())));
    }

    this.zoom = d3.zoom()
      .scaleExtent([1, o.maxZoom])
      .translateExtent([[0, 0], [W, H]])
      .clickDistance(4)
      .on('zoom', (e) => {
        g.attr('transform', e.transform);
        this.k = e.transform.k;
        this._rescale();
      });
    if (o.zoomable) svg.call(this.zoom).on('dblclick.zoom', null);
    this._rescale();
    this._bindEvents();
    this.container.append(this.root);
    if (this._measure()) this._rescale();
    if (typeof ResizeObserver === 'function') {
      this._ro = new ResizeObserver(() => {
        if (this._measure()) this._rescale();
      });
      this._ro.observe(this.root);
    }
  }

  /**
   * Measure the drawn map. The svg keeps the whole 1000-unit-wide map in view ("meet"), so on a tall phone screen
   * there is extra room above and below it: `px` = screen pixels per map unit, and the zoom's extent becomes the
   * whole visible area so zooming to a region fills the screen. False when the map isn't laid out yet.
   */
  _measure() {
    const r = this.svg.node().getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const s = Math.min(r.width / this.W, r.height / this.H);
    const vw = r.width / s;
    const vh = r.height / s;
    this.px = s;
    this.view = { vw, vh };
    this.zoom.extent([[(this.W - vw) / 2, (this.H - vh) / 2], [(this.W + vw) / 2, (this.H + vh) / 2]]);
    return true;
  }

  /** Dots, markers and labels keep a readable on-screen size: undo the zoom, and on small maps the shrink too. */
  _inv() {
    return 1 / (this.k * Math.min(1, this.px || 1));
  }

  _bindEvents() {
    const o = this.opts;
    const idOf = (t) => t.closest && t.closest('[data-id]')?.getAttribute('data-id');
    const tidOf = (t) => t.closest && t.closest('[data-tid]')?.getAttribute('data-tid');

    this.svg.on('click', (event) => {
      const id = idOf(event.target);
      if (id && this.isActive(id)) {
        if (o.onClick) o.onClick(geo.byId.get(id), event);
        return;
      }
      const tid = !id && tidOf(event.target);
      if (tid && o.onTerritoryClick) {
        o.onTerritoryClick(this.base.territories.find((t) => t.id === tid)?.feature, event);
        return;
      }
      if (o.onBackgroundClick) o.onBackgroundClick(this.pointerLonLat(event), event);
    });

    this.svg.on('pointermove', (event) => {
      const id = idOf(event.target);
      const active = id && this.isActive(id) ? id : null;
      if (active !== this._hover) {
        this._hover = active;
        if (o.onHover) o.onHover(active ? geo.byId.get(active) : null);
      }
      let content = null;
      if (id && o.tooltip && (this.isActive(id) || o.tooltipAll)) content = o.tooltip(geo.byId.get(id));
      else if (!id && o.territoryTooltip) {
        const tid = tidOf(event.target);
        if (tid) content = o.territoryTooltip(this.base.territories.find((t) => t.id === tid)?.feature);
      }
      this._showTip(content, event);
    });
    this.svg.on('pointerleave', () => {
      this._hover = null;
      if (o.onHover) o.onHover(null);
      this._showTip(null);
    });
  }

  _showTip(content, event) {
    if (!content) {
      this.tip.classList.remove('show');
      return;
    }
    if (typeof content === 'string') this.tip.textContent = content;
    else this.tip.replaceChildren(content);
    const r = this.root.getBoundingClientRect();
    const x = event.clientX - r.left;
    const y = event.clientY - r.top;
    this.tip.style.left = `${Math.min(x + 14, r.width - this.tip.offsetWidth - 6)}px`;
    this.tip.style.top = `${Math.max(6, y - 36)}px`;
    this.tip.classList.add('show');
  }

  _rescale() {
    const inv = this._inv();
    for (const node of this.dots.values()) {
      node.setAttribute('transform', `translate(${node.__xy[0]},${node.__xy[1]}) scale(${inv})`);
      node.classList.toggle('is-big', node.__area / (inv * inv) > 160);
    }
    const keep = function () {
      this.setAttribute('transform', `translate(${this.__xy[0]},${this.__xy[1]}) scale(${inv})`);
    };
    this.overlay.selectAll('.scaled').each(keep);
    this.lines.selectAll('.scaled').each(keep);
  }

  /* ---------------------------------------------------------------- state */

  isActive(id) {
    return !this.inPlay || this.inPlay.has(id);
  }

  _toggle(id, cls, on) {
    this.paths.get(id)?.classList.toggle(cls, on);
    this.dots.get(id)?.classList.toggle(cls, on);
  }

  setState(id, state) {
    const prev = this.states.get(id);
    if (prev) this._toggle(id, 'is-' + prev, false);
    if (state) {
      this.states.set(id, state);
      this._toggle(id, 'is-' + state, true);
    } else this.states.delete(id);
    this._toggle(id, 'has-state', !!state); // blank maps show only countries with a state
  }

  getState(id) {
    return this.states.get(id) || null;
  }

  setStates(obj) {
    for (const [id, s] of Object.entries(obj)) this.setState(id, s);
  }

  clearStates() {
    for (const id of [...this.states.keys()]) this.setState(id, null);
  }

  setFill(id, color) {
    const p = this.paths.get(id);
    const d = this.dots.get(id)?.querySelector('.tiny-dot');
    if (color) {
      this.fills.set(id, color);
      if (p) p.style.fill = color;
      if (d) d.style.fill = color;
    } else {
      this.fills.delete(id);
      if (p) p.style.fill = '';
      if (d) d.style.fill = '';
    }
  }

  clearFills() {
    for (const id of [...this.fills.keys()]) this.setFill(id, null);
  }

  /** Restrict interaction to these ids (others dimmed). null = everything in play. */
  setInPlay(ids) {
    this.inPlay = ids ? new Set(ids) : null;
    for (const [id] of this.paths) this._toggle(id, 'is-out', !!this.inPlay && !this.inPlay.has(id));
    for (const [id] of this.dots) this._toggle(id, 'is-out', !!this.inPlay && !this.inPlay.has(id));
  }

  /** Temporary highlight (e.g. a wrong click). */
  flash(id, kind = 'wrong', ms = 900) {
    const cls = 'flash-' + kind;
    this._toggle(id, cls, true);
    const t = setTimeout(() => {
      this._toggle(id, cls, false);
      this._timers.delete(t);
    }, ms);
    this._timers.add(t);
  }

  /* ---------------------------------------------------------------- camera */

  _transition(ms) {
    return ms && !prefersReducedMotion() ? this.svg.transition().duration(ms).ease(d3.easeCubicInOut) : this.svg;
  }

  zoomToRect([[x0, y0], [x1, y1]], { duration = 750, maxScale = 40, pad = 0.9 } = {}) {
    this._measure();
    const { vw, vh } = this.view || { vw: this.W, vh: this.H };
    const dx = Math.max(1, x1 - x0);
    const dy = Math.max(1, y1 - y0);
    const k = Math.max(1, Math.min(maxScale, pad / Math.max(dx / vw, dy / vh)));
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const ext = this.zoom.extent().call ? this.zoom.extent().call(this.svg.node()) : this.zoom.extent();
    const t = this.zoom.constrain()(d3.zoomIdentity.translate(this.W / 2 - k * cx, this.H / 2 - k * cy).scale(k), ext, this.zoom.translateExtent());
    this._transition(duration).call(this.zoom.transform, t);
  }

  focusBBox([[lon0, lat0], [lon1, lat1]], opts = {}) {
    const pts = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const lon = lon0 + (lon1 - lon0) * t;
      const lat = lat0 + (lat1 - lat0) * t;
      pts.push([lon, lat0], [lon, lat1], [lon0, lat], [lon1, lat]);
    }
    const xy = pts.map((p) => this.projection(p)).filter(Boolean);
    const xs = xy.map((p) => p[0]);
    const ys = xy.map((p) => p[1]);
    this.zoomToRect([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { pad: 0.96, ...opts });
  }

  focusRegion(key, opts = {}) {
    const v = REGION_VIEWS[key];
    if (!v || !v.bbox) return this.resetZoom(opts.duration);
    this.focusBBox(v.bbox, opts);
  }

  /** Zoom to a country with some surrounding context. */
  zoomToCountry(id, { context = 2.4, maxScale = 10, duration = 750 } = {}) {
    const x = this.base.byId.get(id);
    if (!x) return;
    let [[x0, y0], [x1, y1]] = x.mainBounds || [[x.xy[0] - 4, x.xy[1] - 4], [x.xy[0] + 4, x.xy[1] + 4]];
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const half = Math.max(x1 - x0, (y1 - y0) * 1.6, 6) * context / 2;
    this.zoomToRect([[cx - half, cy - half / 1.6], [cx + half, cy + half / 1.6]], { maxScale, duration });
  }

  /** Fit several countries (main landmasses). */
  fitIds(ids, { duration = 750, maxScale = 12 } = {}) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const id of ids) {
      const x = this.base.byId.get(id);
      if (!x) continue;
      const b = x.mainBounds || [x.xy, x.xy];
      x0 = Math.min(x0, b[0][0]); y0 = Math.min(y0, b[0][1]);
      x1 = Math.max(x1, b[1][0]); y1 = Math.max(y1, b[1][1]);
    }
    if (!Number.isFinite(x0)) return;
    const padX = (x1 - x0) * 0.08 + 5;
    const padY = (y1 - y0) * 0.08 + 5;
    this.zoomToRect([[x0 - padX, y0 - padY], [x1 + padX, y1 + padY]], { duration, maxScale });
  }

  resetZoom(duration = 600) {
    this._transition(duration).call(this.zoom.transform, d3.zoomIdentity);
  }

  zoomBy(f) {
    this._transition(300).call(this.zoom.scaleBy, f);
  }

  /** [lon, lat] under the pointer for a DOM event on the map. */
  pointerLonLat(event) {
    const p = d3.pointer(event, this.svg.node());
    const t = d3.zoomTransform(this.svg.node());
    return this.projection.invert(t.invert(p));
  }

  /** Projected viewBox position of a [lon, lat]. */
  project(lonlat) {
    return this.projection(lonlat);
  }

  /* ---------------------------------------------------------------- overlay */

  _scaledGroup(xy, cls) {
    const g = this.overlay.append('g').attr('class', `scaled ${cls}`).node();
    g.__xy = xy;
    g.setAttribute('transform', `translate(${xy[0]},${xy[1]}) scale(${this._inv()})`);
    return g;
  }

  addMarker(lonlat, { cls = '', r = 5, label = null } = {}) {
    const xy = this.projection(lonlat);
    if (!xy) return null;
    const g = this._scaledGroup(xy, `marker ${cls}`);
    d3.select(g).append('circle').attr('r', r);
    if (label) {
      d3.select(g).append('text').attr('class', 'marker-label-halo').attr('x', r + 4).attr('y', 4).text(label);
      d3.select(g).append('text').attr('class', 'marker-label').attr('x', r + 4).attr('y', 4).text(label);
    }
    return g;
  }

  addLabel(id, text, { cls = '' } = {}) {
    const x = this.base.byId.get(id);
    if (!x || !x.xy) return null;
    const g = this._scaledGroup(x.xy, `map-label ${cls}`);
    d3.select(g).append('text').attr('class', 'label-halo').attr('text-anchor', 'middle').attr('y', 4).text(text);
    d3.select(g).append('text').attr('class', 'label-text').attr('text-anchor', 'middle').attr('y', 4).text(text);
    return g;
  }

  addLine(a, b, { cls = '' } = {}) {
    return this.overlay.append('path')
      .attr('class', `map-line ${cls}`)
      .attr('d', this.path({ type: 'LineString', coordinates: [a, b] }))
      .node();
  }

  /**
   * Draw a GeoJSON geometry (a border or coastline from pairGeometry(), any LineString/MultiLineString) in the lines
   * layer, above the countries. Points become a small dot that keeps its size when zooming. Returns the element.
   */
  addPath(geometry, { cls = '' } = {}) {
    if (!geometry) return null;
    if (geometry.type === 'Point') {
      const xy = this.projection(geometry.coordinates);
      if (!xy) return null;
      const node = this.lines.append('g').attr('class', `scaled map-path-dot ${cls}`).node();
      node.__xy = xy;
      node.setAttribute('transform', `translate(${xy[0]},${xy[1]}) scale(${this._inv()})`);
      d3.select(node).append('circle').attr('r', 3.2);
      return node;
    }
    return this.lines.append('path').attr('class', `map-path ${cls}`).attr('d', this.path(geometry)).node();
  }

  clearPaths() {
    this.lines.selectAll('*').remove();
  }

  /** Draw country `id` with another GeoJSON geometry on this map only (e.g. leaving far islands out); null restores it. */
  setShape(id, geometry) {
    const el = this.paths.get(id);
    if (!el) return;
    el.setAttribute('d', (geometry && this.path(geometry)) || this.base.byId.get(id).d);
  }

  /** Expanding rings at a country (id) or point ([lon, lat]). Auto-removed. */
  pulse(target, { cls = '', duration = 2400 } = {}) {
    let xy;
    if (typeof target === 'string') xy = this.base.byId.get(target)?.xy;
    else xy = this.projection(target);
    if (!xy) return null;
    const g = this._scaledGroup(xy, `pulse ${cls}`);
    d3.select(g).append('circle').attr('r', 14);
    d3.select(g).append('circle').attr('r', 14).attr('class', 'pulse-2');
    const t = setTimeout(() => {
      g.remove();
      this._timers.delete(t);
    }, duration);
    this._timers.add(t);
    return g;
  }

  clearOverlay() {
    this.overlay.selectAll('*').remove();
  }

  destroy() {
    this._ro?.disconnect();
    for (const t of this._timers) clearTimeout(t);
    this._timers.clear();
    this.svg.interrupt();
    this.svg.on('.zoom', null).on('click', null).on('pointermove', null).on('pointerleave', null);
    this.root.remove();
  }
}
