#!/usr/bin/env python3
"""
Build data/shapes.json: one silhouette per country for the Shapes quiz, drawn the way a flat world map shows it.

  python3 -I tools/build_shapes.py --fetch <new_empty_dir>          download the two sources below
  python3 -I tools/build_shapes.py --build <raw_dir> <root> [--report]

Sources (both pinned, same families as tools/build_data.py):
    world-atlas@2.0.2 countries-10m.json   Natural Earth 1:10m admin-0 shapes (public domain), TopoJSON (ISC)
    world-countries@5.1.0 countries.json   ISO numeric codes → our ids (ODbL)

The map itself uses the 1:50m shapes (data/world.topo.json), which are too coarse for a silhouette: small countries
are a handful of points there. Here every country gets the 1:10m outline, then:

  * Pieces Natural Earth keeps apart are merged into one outline: Somaliland → Somalia, Northern Cyprus, the UN
    buffer zone and the UK bases → Cyprus, Baikonur → Kazakhstan, Guantánamo Bay → Cuba, Åland → Finland.
  * Mercator projection (the familiar flat map, as on Google Maps), centred on the country so nothing is sheared.
  * Islands are kept when they sit near the rest of the country (chained, so archipelagos stay whole); far-flung
    ones (Canaries, Galápagos, French Guiana, Hawaii…) are left out. SHAPE_RULES adjusts a few countries.
  * Atoll nations (SPARSE) keep the whole island group and list their tiny islands as dots so the pattern shows.
  * Simplified to about a tenth of a pixel at quiz size, in a box whose longest side is 1000 units.

Output: { "v": 1, "shapes": { "<id>": { "w": int, "h": int, "d": "<SVG path, fill-rule evenodd>",
                                        "dots": [[x, y], ...]?, "sparse": 1? } } }
Countries with no usable outline are left out (the quiz skips them): Vatican City, Monaco, San Marino and Nauru
are only a handful of points even at 1:10m.
"""
import json
import math
import os
import re
import sys
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_data import DROP_IDS, MERGE_BY_ID, MERGE_BY_NAME  # noqa: E402  (same mapping as the map data)

SOURCES = {
    "countries-10m.json": "https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-10m.json",
    "world-countries.json": "https://cdn.jsdelivr.net/npm/world-countries@5.1.0/countries.json",
}

# Extra 1:10m pieces that belong inside one of our countries' outlines (no holes in the silhouette).
MERGE_SHAPE_BY_NAME = {
    "Cyprus U.N. Buffer Zone": "CYP", "Akrotiri": "CYP", "Dhekelia": "CYP",
    "Baikonur": "KAZ", "USNB Guantanamo Bay": "CUB",
}

BOX = 1000          # longest side of every silhouette, in path units
TOLERANCE = 0.8     # Douglas–Peucker tolerance in path units (~0.25 px at 320 px)
MIN_PART = 2.5      # parts and holes smaller than this (bbox, path units) are invisible: dropped
DOT_PART = 14       # in SPARSE countries, parts smaller than this become dots
MIN_POINTS = 20     # outlines with fewer points are blobs, not shapes (Monaco, San Marino, Nauru): left out
EARTH_KM = 6371.0

# Atoll nations: the shape IS the island group.
SPARSE = {"KIR", "MHL", "FSM", "TUV", "MDV", "TON", "SYC"}
SPARSE_GAP_KM = 2500

# Per-country adjustments. drop(lon, lat) → True leaves that part out (tested on the part's centre);
# gap_km overrides how far an island may sit from the rest of the country.
SHAPE_RULES = {
    "USA": {"drop": lambda lon, lat: lon < -127 or lat < 24},      # the contiguous 48 (no Alaska, Hawaii)
    "NOR": {"drop": lambda lon, lat: lat > 71.5 or lon < 4},       # mainland Norway (no Svalbard, Jan Mayen)
    "IND": {"gap_km": 1300},                                         # keeps the Andaman & Nicobar Islands
    "SYC": {"gap_km": 60},                                           # the main (granitic) islands around Mahé
    "NZL": {"drop": lambda lon, lat: lat < -48},                     # no sub-Antarctic islands (Auckland, Campbell)
    "FJI": {"drop": lambda lon, lat: lat < -19.6},                   # no far-south specks (Ono-i-Lau, Vatoa)
}


def fetch(url, dest):
    req = urllib.request.Request(url, headers={"User-Agent": "geo-shapes-build/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r, open(dest, "wb") as f:
        f.write(r.read())


def cmd_fetch(raw):
    os.makedirs(raw, exist_ok=True)
    if os.listdir(raw):
        sys.exit(f"{raw} is not empty: give --fetch a new, empty folder")
    for name, url in SOURCES.items():
        print("fetch", url)
        fetch(url, os.path.join(raw, name))


# ---------------------------------------------------------------- TopoJSON

def decode_arcs(topo):
    t = topo.get("transform")
    out = []
    for arc in topo["arcs"]:
        if t:
            (sx, sy), (tx, ty) = t["scale"], t["translate"]
            x = y = 0
            pts = []
            for p in arc:
                x += p[0]
                y += p[1]
                pts.append((x, y, x * sx + tx, y * sy + ty))  # quantized ints (for exact joins) + lon/lat
            out.append(pts)
        else:
            out.append([(p[0], p[1], p[0], p[1]) for p in arc])
    return out


def polygons_of(g):
    if g["type"] == "Polygon":
        return [g["arcs"]]
    if g["type"] == "MultiPolygon":
        return g["arcs"]
    return []


def unwrap(ring):
    """Make longitudes continuous along a ring that crosses the 180° line (Fiji: 179.9 → -179.9 becomes 180.1)."""
    out = [ring[0]]
    for lon, lat in ring[1:]:
        prev = out[-1][0]
        while lon - prev > 180:
            lon -= 360
        while lon - prev < -180:
            lon += 360
        out.append((lon, lat))
    return out


def ring_points(ring, arcs):
    pts = []
    for a in ring:
        seg = arcs[a] if a >= 0 else arcs[~a][::-1]
        pts.extend(seg[1:] if pts else seg)
    return [(p[2], p[3]) for p in pts]


def merged_rings(geoms, arcs):
    """Outline of a country from its Natural Earth pieces: [[arc ring, ...] per piece]. One piece decodes as is;
    for several (Somalia + Somaliland), arcs shared by two different pieces cancel out and the rest are stitched
    into rings (the same idea as topojson.merge). Returns rings as lists of (lon, lat)."""
    if len(geoms) == 1:
        return [r for r in (ring_points(ring, arcs) for ring in geoms[0]) if len(r) >= 4]
    owners = {}
    for gi, rings in enumerate(geoms):
        for ring in rings:
            for a in ring:
                owners.setdefault(a if a >= 0 else ~a, set()).add(gi)
    pieces = []
    for rings in geoms:
        for ring in rings:
            for a in ring:
                if len(owners[a if a >= 0 else ~a]) == 1:
                    pieces.append(arcs[a] if a >= 0 else arcs[~a][::-1])
    by_start = {}
    for i, p in enumerate(pieces):
        by_start.setdefault(p[0][:2], []).append(i)
    used = set()
    rings = []
    for i in range(len(pieces)):
        if i in used:
            continue
        used.add(i)
        ring = list(pieces[i])
        start = ring[0][:2]
        while ring[-1][:2] != start:
            nxt = [j for j in by_start.get(ring[-1][:2], []) if j not in used]
            if not nxt:
                break
            used.add(nxt[0])
            ring.extend(pieces[nxt[0]][1:])
        if ring[-1][:2] == start and len(ring) >= 4:
            rings.append([(p[2], p[3]) for p in ring])
    return rings


# ---------------------------------------------------------------- geometry helpers

def planar_area(ring):
    s = 0.0
    for (x0, y0), (x1, y1) in zip(ring, ring[1:]):
        s += x0 * y1 - x1 * y0
    return s / 2


def approx_km2(ring):
    lat0 = sum(p[1] for p in ring) / len(ring)
    k = 111.32
    return abs(planar_area([(x * k * math.cos(math.radians(lat0)), y * k) for x, y in ring]))


def centroid(ring):
    return (sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring))


def inside(pt, ring):
    x, y = pt
    c = False
    for (x0, y0), (x1, y1) in zip(ring, ring[1:]):
        if (y0 > y) != (y1 > y) and x < (x1 - x0) * (y - y0) / (y1 - y0) + x0:
            c = not c
    return c


def haversine(a, b):
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_KM * math.asin(min(1, math.sqrt(h)))


def dp(points, tol):
    """Douglas–Peucker on a closed ring (first == last), iterative."""
    if len(points) < 5:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    # split a closed ring at its farthest point from the start so both halves are proper polylines
    far = max(range(len(points)), key=lambda i: (points[i][0] - points[0][0]) ** 2 + (points[i][1] - points[0][1]) ** 2)
    keep[far] = True
    stack = [(0, far), (far, len(points) - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        (x0, y0), (x1, y1) = points[i], points[j]
        dx, dy = x1 - x0, y1 - y0
        n2 = dx * dx + dy * dy
        best, bi = -1.0, -1
        for k in range(i + 1, j):
            px, py = points[k]
            if n2 == 0:
                d = math.hypot(px - x0, py - y0)
            else:
                t = max(0, min(1, ((px - x0) * dx + (py - y0) * dy) / n2))
                d = math.hypot(px - (x0 + t * dx), py - (y0 + t * dy))
            if d > best:
                best, bi = d, k
        if best > tol:
            keep[bi] = True
            stack.append((i, bi))
            stack.append((bi, j))
    return [p for p, k in zip(points, keep) if k]


def coarse(ring, step=0.08):
    """A light version of a ring for distance checks (every vertex ≥ step degrees from the last)."""
    out = [ring[0]]
    for p in ring[1:]:
        if abs(p[0] - out[-1][0]) + abs(p[1] - out[-1][1]) >= step:
            out.append(p)
    return out


class PointGrid:
    """Outline points of the parts kept so far, bucketed by whole degree, for 'is anything within N km?' queries."""

    def __init__(self):
        self.cells = {}

    def add(self, pts):
        for p in pts:
            self.cells.setdefault((math.floor(p[0]), math.floor(p[1])), []).append(p)

    def near(self, pts, km):
        lats = [p[1] for p in pts]
        lons = [p[0] for p in pts]
        dlat = km / 111.0
        top = min(89.0, max(abs(min(lats)), abs(max(lats))) + dlat)
        dlon = min(180.0, km / (111.0 * max(0.02, math.cos(math.radians(top)))))
        cand = []
        for cx in range(math.floor(min(lons) - dlon), math.floor(max(lons) + dlon) + 1):
            for cy in range(math.floor(min(lats) - dlat), math.floor(max(lats) + dlat) + 1):
                cand.extend(self.cells.get((cx, cy), ()))
        return any(haversine(a, b) <= km for a in pts for b in cand)


# ---------------------------------------------------------------- build

def country_rings(raw):
    topo = json.load(open(os.path.join(raw, "countries-10m.json"), encoding="utf-8"))
    wc = json.load(open(os.path.join(raw, "world-countries.json"), encoding="utf-8"))
    arcs = decode_arcs(topo)
    ccn3_to_id = {c["ccn3"]: c["cca3"] for c in wc if c.get("ccn3")}
    groups = {}
    for g in topo["objects"]["countries"]["geometries"]:
        gid, name = g.get("id"), (g.get("properties") or {}).get("name")
        if gid in DROP_IDS:
            continue
        owner = (MERGE_BY_NAME.get(name) or MERGE_SHAPE_BY_NAME.get(name) or MERGE_BY_ID.get(gid)
                 or ccn3_to_id.get(gid))
        if owner:
            groups.setdefault(owner, []).append([ring for poly in polygons_of(g) for ring in poly])
    return {cid: merged_rings(geoms, arcs) for cid, geoms in groups.items()}


def parts_of(rings):
    """Rings → parts {outer, holes, km2, center}. The biggest ring is an outer ring; its winding tells the rest."""
    if not rings:
        return []
    rings = [unwrap(r) for r in rings]
    biggest = max(rings, key=lambda r: abs(planar_area(r)))
    outer_sign = planar_area(biggest) > 0
    outers = [r for r in rings if (planar_area(r) > 0) == outer_sign]
    holes = [r for r in rings if (planar_area(r) > 0) != outer_sign]
    def center(r):
        lon, lat = centroid(r)
        return (((lon + 180) % 360) - 180, lat)

    parts = [{"outer": r, "holes": [], "km2": approx_km2(r), "center": center(r)} for r in outers]
    for hole in holes:
        for p in sorted(parts, key=lambda p: p["km2"]):
            if inside(hole[0], p["outer"]):
                p["holes"].append(hole)
                break
    for p in parts:
        p["coarse"] = coarse(p["outer"])
        lons = [q[0] for q in p["outer"]]
        lats = [q[1] for q in p["outer"]]
        p["bbox"] = (min(lons), min(lats), max(lons), max(lats))
    return parts


def select(cid, parts, drops=True):
    """The parts that make up the recognisable silhouette: the main landmass plus every part chained to it by gaps of
    at most the country's limit. drops=False skips the silhouette-only drop rules (tools/build_pairs.py uses this to
    find a country's outlying parts on the map, where Alaska and Svalbard belong)."""
    rules = SHAPE_RULES.get(cid, {})
    drop = rules.get("drop") if drops else None
    if drop:
        parts = [p for p in parts if not drop(*p["center"])]
    main = max(parts, key=lambda p: p["km2"])
    x0, y0, x1, y1 = main["bbox"]
    extent = haversine((x0, y0), (x1, y1))
    limit = rules.get("gap_km") or (SPARSE_GAP_KM if cid in SPARSE else max(150, min(800, 0.3 * extent)))
    # Longitudes relative to the main part, so countries across the 180° line (Russia, Fiji, Kiribati) stay whole.
    lon0 = main["center"][0]
    for p in parts:
        p["rel"] = [(((x - lon0 + 540) % 360) - 180, y) for x, y in p["coarse"]]
    grid = PointGrid()
    grid.add(main["rel"])
    kept = [main]
    rest = [p for p in parts if p is not main]
    grew = True
    while grew and rest:
        grew = False
        for p in list(rest):
            if grid.near(p["rel"], limit):
                kept.append(p)
                rest.remove(p)
                grid.add(p["rel"])
                grew = True
    return main, kept


def project(cid, main, kept):
    lon0 = main["center"][0]

    def merc(lon, lat):
        lam = ((lon - lon0 + 540) % 360) - 180
        phi = max(-85, min(85, lat))
        return math.radians(lam), -math.log(math.tan(math.pi / 4 + math.radians(phi) / 2))

    proj = [{"outer": [merc(*q) for q in p["outer"]], "holes": [[merc(*q) for q in h] for h in p["holes"]]} for p in kept]
    xs = [x for p in proj for x, _ in p["outer"]]
    ys = [y for p in proj for _, y in p["outer"]]
    minx, miny = min(xs), min(ys)
    s = BOX / max(max(xs) - minx, max(ys) - miny)
    w, h = round((max(xs) - minx) * s), round((max(ys) - miny) * s)

    def fit(ring):
        return [((x - minx) * s, (y - miny) * s) for x, y in ring]

    def size(ring):
        xs_, ys_ = [p[0] for p in ring], [p[1] for p in ring]
        return max(max(xs_) - min(xs_), max(ys_) - min(ys_))

    sparse = cid in SPARSE
    rings, dots = [], []
    for p in proj:
        outer = fit(p["outer"])
        sz = size(outer)
        if sparse and sz < DOT_PART:
            cx, cy = centroid(outer)
            dots.append([round(cx), round(cy)])
            continue
        if sz < MIN_PART:
            continue
        rings.append(outer)
        rings.extend(fit(hl) for hl in p["holes"] if size(fit(hl)) >= MIN_PART)
    return w, h, rings, dots


def path_of(rings):
    out = []
    for ring in rings:
        pts = dp(ring, TOLERANCE)
        ints = []
        for x, y in pts:
            q = (round(x), round(y))
            if not ints or q != ints[-1]:
                ints.append(q)
        if len(ints) > 1 and ints[0] == ints[-1]:
            ints.pop()
        if len(ints) < 3:
            continue
        seg = [f"M{ints[0][0]} {ints[0][1]}l"]
        deltas = []
        for (ax, ay), (bx, by) in zip(ints, ints[1:]):
            deltas.append(f"{bx - ax} {by - ay}")
        seg.append(" ".join(deltas).replace(" -", "-"))
        seg.append("z")
        out.append("".join(seg))
    return "".join(out)


def cmd_build(raw, root, report=False):
    ours = [c["id"] for c in json.load(open(os.path.join(root, "data", "countries.json"), encoding="utf-8"))["countries"]]
    rings = country_rings(raw)
    shapes, missing = {}, []
    for cid in ours:
        parts = parts_of(rings.get(cid, []))
        if not parts:
            missing.append(cid)
            continue
        main, kept = select(cid, parts)
        w, h, prs, dots = project(cid, main, kept)
        d = path_of(prs)
        if (not d and not dots) or (cid not in SPARSE and len(re.findall(r"-?\d+", d)) // 2 < MIN_POINTS):
            missing.append(cid)
            continue
        entry = {"w": w, "h": h, "d": d}
        if dots:
            entry["dots"] = dots
        if cid in SPARSE:
            entry["sparse"] = 1
        shapes[cid] = entry
        if report:
            print(f"{cid}: {len(kept)}/{len(parts)} parts, {len(prs)} rings, {len(dots)} dots, {len(d)} chars, {w}x{h}")
    out = {"v": 1, "source": "Natural Earth 1:10m via world-atlas@2.0.2; built by tools/build_shapes.py", "shapes": shapes}
    dest = os.path.join(root, "data", "shapes.json")
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"shapes: {len(shapes)} countries, {os.path.getsize(dest) // 1024} KB; no outline: {missing}")


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "--fetch":
        cmd_fetch(sys.argv[2])
    elif len(sys.argv) >= 4 and sys.argv[1] == "--build":
        cmd_build(sys.argv[2], sys.argv[3], "--report" in sys.argv)
    else:
        print(__doc__)
        sys.exit(1)
