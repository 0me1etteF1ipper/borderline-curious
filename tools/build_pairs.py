#!/usr/bin/env python3
"""
Build data/pairs.json for Grow the Map: every border you can name, and the line it draws.

  python3 -I tools/build_pairs.py [--report]

Reads data/world.topo.json + data/countries.json (no downloads) and writes data/pairs.json:

  waters: the bodies of water you can name (5 oceans + the Caspian Sea), with accepted names and label spots
          (label = world view; labels[region] = a spot inside that region's view)
  land:   [a, b, [arc, ...]]                  two neighbouring countries and the topology arcs of their border
  touch:  [a, b, [lon, lat]]                  neighbours whose border is too small to draw (a dot instead)
  coast:  [country, water, [[arc, i0, i1]]]   a country's coastline on one water body (arc vertex ranges)
  dot:    [country, water, [lon, lat]]        coastal countries with no drawable coastline (Tuvalu)

Coastline = arcs used by one shape only. Every coastline vertex is sorted into an ocean by the region polygons
below (lon/lat, planar point-in-polygon; order: Caspian, Southern, Arctic, Indian, Pacific, else Atlantic).
Lake shores (holes in the merged land shape) are not coasts, except the Caspian Sea. Small far-away islands
(less than 4% of the main landmass and more than 2500 km from it: Hawaii, Réunion…) are left out.

  far:    [country, geometry index, polygon index, [lon, lat]]   a country's outlying parts: polygons not chained to
          its main landmass by the silhouette rules of tools/build_shapes.py (the Canaries, the Azores, French Guiana,
          Alaska). Grow the Map hides one when it lies outside the quiz region's view.
"""
import json
import math
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_shapes  # noqa: E402  (same island rules as the silhouettes)

WATERS = [
    {'id': 'ATL', 'name': 'Atlantic Ocean', 'short': 'Atlantic', 'label': [-38, 28], 'labels': {'africa': [-17, 2], 'asia': [32, 34], 'europe': [-15, 46], 'north-america': [-60, 30], 'south-america': [-38, -25]},
     'aliases': ['Atlantic', 'Atlantic Ocean', 'North Atlantic', 'South Atlantic', 'Atlantic Sea'],
     'seas': ['Mediterranean', 'Mediterranean Sea', 'Caribbean', 'Caribbean Sea', 'Gulf of Mexico', 'Black Sea',
              'Baltic', 'Baltic Sea', 'North Sea', 'Adriatic', 'Adriatic Sea', 'Aegean', 'Aegean Sea', 'Ionian Sea',
              'Tyrrhenian Sea', 'Irish Sea', 'English Channel', 'Bay of Biscay', 'Gulf of Guinea', 'Sea of Marmara',
              'Labrador Sea', 'Hudson Bay', 'Sea of Azov', 'Ligurian Sea', 'Celtic Sea', 'Gulf of Bothnia',
              'Gulf of Finland', 'Gulf of Saint Lawrence', 'Bay of Fundy', 'Sargasso Sea']},
    {'id': 'PAC', 'name': 'Pacific Ocean', 'short': 'Pacific', 'label': [-145, 8], 'labels': {'asia': [135, 15], 'north-america': [-130, 25], 'south-america': [-80, -28], 'oceania': [178, 5]},
     'aliases': ['Pacific', 'Pacific Ocean', 'North Pacific', 'South Pacific'],
     'seas': ['South China Sea', 'East China Sea', 'Yellow Sea', 'Sea of Japan', 'East Sea', 'Philippine Sea',
              'Coral Sea', 'Tasman Sea', 'Bering Sea', 'Sea of Okhotsk', 'Gulf of Thailand', 'Java Sea',
              'Celebes Sea', 'Sulu Sea', 'Banda Sea', 'Arafura Sea', 'Gulf of California', 'Sea of Cortez',
              'Gulf of Alaska', 'Gulf of Tonkin', 'Bohai Sea', 'Solomon Sea', 'Bismarck Sea', 'Gulf of Carpentaria',
              'Molucca Sea', 'Flores Sea', 'Gulf of Panama']},
    {'id': 'IND', 'name': 'Indian Ocean', 'short': 'Indian', 'label': [78, -18], 'labels': {'africa': [52, -12], 'asia': [75, 0], 'oceania': [112, -32]},
     'aliases': ['Indian', 'Indian Ocean'],
     'seas': ['Arabian Sea', 'Bay of Bengal', 'Red Sea', 'Persian Gulf', 'Arabian Gulf', 'Gulf of Aden',
              'Gulf of Oman', 'Andaman Sea', 'Mozambique Channel', 'Timor Sea', 'Laccadive Sea', 'Strait of Malacca',
              'Great Australian Bight', 'Gulf of Aqaba', 'Gulf of Suez', 'Gulf of Mannar']},
    {'id': 'ARC', 'name': 'Arctic Ocean', 'short': 'Arctic', 'label': [40, 80], 'labels': {'europe': [20, 71.5], 'north-america': [-140, 72]},
     'aliases': ['Arctic', 'Arctic Ocean'],
     'seas': ['Barents Sea', 'Kara Sea', 'Laptev Sea', 'Beaufort Sea', 'Chukchi Sea', 'East Siberian Sea',
              'Greenland Sea', 'Norwegian Sea', 'White Sea', 'Baffin Bay', 'Pechora Sea', 'Lincoln Sea']},
    {'id': 'SOU', 'name': 'Southern Ocean', 'short': 'Southern', 'label': [20, -63],
     'aliases': ['Southern', 'Southern Ocean', 'Antarctic Ocean', 'Antarctic'],
     'seas': ['Weddell Sea', 'Ross Sea', 'Amundsen Sea', 'Bellingshausen Sea', 'Scotia Sea']},
    {'id': 'CAS', 'name': 'Caspian Sea', 'short': 'Caspian', 'label': [51, 42], 'labels': {'europe': [50.5, 41.5], 'asia': [51, 42]},
     'aliases': ['Caspian', 'Caspian Sea'], 'seas': []},
]

# West of the Americas' divide (Pacific side), from the Bering Strait to Cape Horn.
PAC_W = [(-180, 66), (-141, 66), (-130, 60), (-122, 54), (-116, 48), (-112, 40), (-108, 33), (-104, 28), (-103, 23),
         (-101, 20.3), (-99, 18.6), (-96.5, 17.6), (-94.4, 17.3), (-92.5, 16.6), (-91.2, 15.6), (-89.3, 14.9),
         (-87.3, 14.4), (-85.9, 13.4), (-85.3, 12.2), (-84.5, 11.0), (-84.0, 10.0), (-83.1, 9.0), (-82.3, 8.75),
         (-81.0, 8.55), (-80.0, 8.75), (-79.65, 9.15), (-79.0, 9.05), (-78.3, 8.85), (-77.6, 8.2), (-77.2, 7.6),
         (-76.6, 6.9), (-75.6, 3.0), (-76.0, -3.0), (-75.0, -10.0), (-69.0, -18.0), (-69.0, -30.0), (-70.2, -40.0),
         (-70.9, -50.0), (-68.6, -52.2), (-68.6, -54.9), (-67.3, -55.25), (-67.3, -60), (-180, -60)]

# The Indian Ocean: east Africa (Cape Agulhas meridian) to the Red Sea, the Persian Gulf, south Asia, the Andaman
# Sea, the Strait of Malacca, south of Java and Timor, and Australia west of 131.8°E / South East Cape (146.85°E).
IND = [(20, -60), (20, -34.83), (24, -30), (29, -22), (31, -12), (33, -2), (34.5, 6), (35, 12), (34.5, 18),
       (32.5, 22), (31.5, 26), (31.8, 29), (32.25, 30.15), (33.6, 30.3), (35.3, 30.3), (40, 30.3), (46, 30.3),
       (47.9, 30.9), (50.5, 30.9), (56, 30.9), (61.5, 30), (66, 28), (68, 27), (72, 26), (80, 26), (86, 25.5),
       (89.5, 25), (92.5, 24), (94.5, 21.5), (95.2, 18), (96.5, 17.5), (97.8, 17), (98.4, 15), (99.05, 13),
       (99.1, 11), (98.95, 10), (99.4, 8.6), (100.1, 7.2), (100.6, 6.4), (101.4, 4.4), (102.6, 2.6), (103.45, 1.6),
       (103.5, 1.25), (104.6, -1.5), (105.6, -5.8), (105.9, -6.4), (106.5, -6.6), (108, -7.0), (110, -7.2),
       (112, -7.6), (114.4, -8.15), (115.2, -8.35), (116.4, -8.55), (118, -8.55), (120, -8.6), (122.5, -8.6),
       (124, -9.6), (125.5, -8.95), (127.2, -8.5), (128.5, -8.5), (129.8, -9.5), (131.8, -11.3), (132, -20),
       (136, -26), (141, -31), (146.85, -37.5), (146.85, -60)]

# Known quirks where a strait puts a few km of coast on the "other" ocean (Chile's side of the Strait of Magellan).
OVERRIDES = {'CHL': {'ATL': 'PAC'}, 'ARG': {'PAC': 'ATL'}}
KEEP_AREA = 0.04      # keep islands with at least 4% of the main landmass's area…
KEEP_KM = 2500        # …or within 2500 km of it
MIN_RUN_KM = 30       # coast runs shorter than this merge into the neighbouring water


def pip(lon, lat, poly):
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def water_at(lon, lat):
    if 46 <= lon <= 55.5 and 36 <= lat <= 47.5:
        return 'CAS'
    if lat <= -60:
        return 'SOU'
    if lat >= 66 or (30 <= lon <= 45 and 63.5 <= lat < 66):  # + the White Sea
        return 'ARC'
    if pip(lon, lat, IND):
        return 'IND'
    if lon >= 95 or pip(lon, lat, PAC_W):
        return 'PAC'
    return 'ATL'


def haversine(a, b):
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6371 * math.asin(min(1, math.sqrt(h)))


def unwrap(pts):
    """Keep each longitude within 180° of the previous one, so rings crossing ±180° (Fiji, Chukotka) measure right."""
    out = []
    for lon, lat in pts:
        if out:
            prev = out[-1][0]
            while lon - prev > 180:
                lon -= 360
            while lon - prev < -180:
                lon += 360
        out.append((lon, lat))
    return out


def ring_area_centroid(pts):
    """Approximate area (deg², latitude-corrected) and vertex centroid of a lon/lat ring."""
    if len(pts) < 3:
        return 0.0, pts[0] if pts else (0, 0)
    pts = unwrap(pts)
    lat0 = sum(p[1] for p in pts) / len(pts)
    k = math.cos(math.radians(lat0))
    a = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i - 1]
        x2, y2 = pts[i]
        a += (x1 * k) * y2 - (x2 * k) * y1
    lon0 = (sum(p[0] for p in pts) / len(pts) + 180) % 360 - 180
    return abs(a) / 2, (lon0, lat0)


def main():
    report = '--report' in sys.argv
    topo = json.load(open(os.path.join(ROOT, 'data', 'world.topo.json'), encoding='utf-8'))
    meta = json.load(open(os.path.join(ROOT, 'data', 'countries.json'), encoding='utf-8'))
    countries = {c['id']: c for c in meta['countries']}
    (sx, sy), (tx, ty) = topo['transform']['scale'], topo['transform']['translate']

    arcs = []
    for arc in topo['arcs']:
        x = y = 0
        pts = []
        for dx, dy in arc:
            x += dx
            y += dy
            pts.append((round(x * sx + tx, 5), round(y * sy + ty, 5)))
        arcs.append(pts)

    def ring_points(ring):
        out = []
        for a in ring:
            p = arcs[a] if a >= 0 else arcs[~a][::-1]
            out.extend(p if not out else p[1:])
        return out

    def polygons_of(g):
        return [g['arcs']] if g['type'] == 'Polygon' else g['arcs'] if g['type'] == 'MultiPolygon' else []

    # Which shapes use each arc, and which ring/polygon it sits on.
    users = [[] for _ in arcs]
    arc_poly = {}
    polys = {}  # id -> [(area, centroid, poly_key, sampled exterior points)]
    for gi, g in enumerate(topo['objects']['countries']['geometries']):
        gid = g.get('id')
        for pi, poly in enumerate(polygons_of(g)):
            key = (gi, pi)
            ext = ring_points(poly[0])
            area, cen = ring_area_centroid(ext)
            polys.setdefault(gid, []).append((area, cen, key, ext[::max(1, len(ext) // 400)]))
            for ri, ring in enumerate(poly):
                for a in ring:
                    users[a if a >= 0 else ~a].append(gid)
                    arc_poly[a if a >= 0 else ~a] = (key, ri)

    # Lake shores and inland seas: holes in the merged land shape.
    hole_arcs = {}
    for poly in polygons_of(topo['objects']['land']['geometries'][0] if 'geometries' in topo['objects']['land'] else topo['objects']['land']):
        for ring in poly[1:]:
            area, cen = ring_area_centroid(ring_points(ring))
            for a in ring:
                hole_arcs[a if a >= 0 else ~a] = (area, cen)

    # Polygons kept for coastlines (drop small far-away islands).
    kept = set()
    for gid, ps in polys.items():
        main_area, _, main_key, main_pts = max(ps, key=lambda p: p[0])
        for area, cen, key, _pts in ps:
            near = key == main_key or min(haversine(cen, p) for p in main_pts) <= KEEP_KM
            if area >= KEEP_AREA * main_area or near:
                kept.add(key)

    # Outlying parts: polygons the silhouette rules don't chain to the main landmass (no silhouette-only drops).
    far = []
    for gid, ps in polys.items():
        if gid not in countries or len(ps) < 2:
            continue
        parts = []
        for _area, _cen, key, _pts in ps:
            g = topo['objects']['countries']['geometries'][key[0]]
            ring = build_shapes.unwrap(ring_points(polygons_of(g)[key[1]][0]))
            lons = [q[0] for q in ring]
            lats = [q[1] for q in ring]
            parts.append({'key': key, 'outer': ring, 'km2': build_shapes.approx_km2(ring),
                          'center': (((sum(lons) / len(lons)) + 180) % 360 - 180, sum(lats) / len(lats)),
                          'coarse': build_shapes.coarse(ring), 'bbox': (min(lons), min(lats), max(lons), max(lats))})
        _main, chained = build_shapes.select(gid, parts, drops=False)
        keep = {p['key'] for p in chained}
        for p in parts:
            if p['key'] not in keep:
                far.append([gid, p['key'][0], p['key'][1], [round(p['center'][0], 2), round(p['center'][1], 2)]])

    is_country = lambda i: i in countries
    shared = {}
    coast_arcs = {}
    notes = []
    for ai, us in enumerate(users):
        ids = set(us)
        if len(us) == 1 and is_country(us[0]):
            coast_arcs.setdefault(us[0], []).append(ai)
        elif len(ids) == 2 and all(is_country(i) for i in ids):
            shared.setdefault(tuple(sorted(ids)), []).append(ai)

    # Land border pairs (the neighbour lists decide what counts).
    land, touch = [], []
    for cid, c in sorted(countries.items()):
        for nid in c['borders']:
            if cid >= nid or nid not in countries:
                continue
            pair = (cid, nid)
            if pair in shared:
                land.append([cid, nid, sorted(shared[pair])])
            else:
                best = None
                pa = [p for _, _, key, _s in polys.get(cid, []) for p in ring_points(polygons_of(topo['objects']['countries']['geometries'][key[0]])[key[1]][0])]
                pb = [p for _, _, key, _s in polys.get(nid, []) for p in ring_points(polygons_of(topo['objects']['countries']['geometries'][key[0]])[key[1]][0])]
                for p in pa[::3]:
                    for q in pb[::3]:
                        d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2
                        if best is None or d < best[0]:
                            best = (d, ((p[0] + q[0]) / 2, (p[1] + q[1]) / 2))
                point = [round(best[1][0], 3), round(best[1][1], 3)] if best else [round(c['latlng'][1], 3), round(c['latlng'][0], 3)]
                touch.append([cid, nid, point])
                notes.append(f'touch (no shared line): {cid}-{nid}')
    extra = sorted(set(shared) - {tuple(sorted((a, b))) for a, b, _ in land})
    for a, b in extra:
        notes.append(f'shared line but not neighbours (overseas parts): {a}-{b}')

    # Coastlines split by water body.
    coast = {}
    lengths = {}
    for cid, alist in coast_arcs.items():
        landlocked = countries[cid].get('landlocked')
        for ai in alist:
            key, ring_i = arc_poly[ai]
            if key not in kept:
                continue
            if ai in hole_arcs:
                area, cen = hole_arcs[ai]
                if not (46 <= cen[0] <= 55.5 and 36 <= cen[1] <= 47.5):
                    continue  # a lake shore, not a coast
            pts = arcs[ai]
            codes = []
            for lon, lat in pts:
                w = 'CAS' if ai in hole_arcs else water_at(lon, lat)
                w = OVERRIDES.get(cid, {}).get(w, w)
                codes.append(w)
            # runs of the same water
            runs = []
            start = 0
            for i in range(1, len(pts)):
                if codes[i] != codes[start]:
                    runs.append([codes[start], start, i])
                    start = i
            runs.append([codes[start], start, len(pts) - 1])
            # merge very short runs into a neighbour
            def run_km(r):
                return sum(haversine(pts[k], pts[k + 1]) for k in range(r[1], r[2]))
            changed = True
            while changed and len(runs) > 1:
                changed = False
                for i, r in enumerate(runs):
                    if run_km(r) < MIN_RUN_KM:
                        j = i - 1 if i > 0 else i + 1
                        runs[j][1] = min(runs[j][1], r[1])
                        runs[j][2] = max(runs[j][2], r[2])
                        runs.pop(i)
                        changed = True
                        break
                merged = []
                for r in runs:
                    if merged and merged[-1][0] == r[0]:
                        merged[-1][2] = r[2]
                    else:
                        merged.append(r)
                runs = merged
            for w, i0, i1 in runs:
                if w == 'SOU':
                    continue
                if landlocked and w != 'CAS':
                    notes.append(f'landlocked {cid} has a {w} shore at {pts[i0]} (ignored)')
                    continue
                coast.setdefault((cid, w), []).append([ai, i0, i1])
                lengths[(cid, w)] = lengths.get((cid, w), 0) + run_km([w, i0, i1])

    # Coastal countries without any drawable coast (Tuvalu has no shape at all).
    dots = []
    have = {c for c, _ in coast}
    for cid, c in sorted(countries.items()):
        if c.get('landlocked') or cid in have:
            continue
        lon, lat = c['latlng'][1], c['latlng'][0]
        dots.append([cid, water_at(lon, lat), [round(lon, 3), round(lat, 3)]])
        notes.append(f'dot only: {cid} ({water_at(lon, lat)})')

    out = {
        'version': 1,
        'note': 'Generated by tools/build_pairs.py from data/world.topo.json and data/countries.json. Do not hand-edit.',
        'waters': WATERS,
        'land': land,
        'touch': touch,
        'coast': [[c, w, sorted(r)] for (c, w), r in sorted(coast.items())],
        'dot': dots,
        'far': sorted(far),
    }
    path = os.path.join(ROOT, 'data', 'pairs.json')
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print(f'pairs.json: {len(land)} land borders, {len(touch)} touch points, {len(out["coast"])} coasts, '
          f'{len(dots)} dots, {len(far)} outlying parts, {os.path.getsize(path) // 1024} KB')
    if report:
        by_country = {}
        for (c, w), km in sorted(lengths.items()):
            by_country.setdefault(c, []).append(f'{w}:{km:.0f}km')
        for c in sorted(by_country):
            print(f'  {c} {countries[c]["name"]}: ' + ', '.join(by_country[c]))
        for n in notes:
            print('  NOTE', n)
        by = {}
        for cid, _gi, _pi, cen in far:
            by.setdefault(cid, []).append(cen)
        for cid in sorted(by):
            print(f'  FAR {cid} {countries[cid]["name"]}: {len(by[cid])} part(s), e.g. {by[cid][:3]}')


if __name__ == '__main__':
    main()
