#!/usr/bin/env python3
"""
Build Borderline Curious's geography dataset from open data sources.

Usage:
    python3 -I tools/build_data.py --fetch RAW_DIR          # download sources into RAW_DIR (must be empty/new)
    python3 -I tools/build_data.py --build RAW_DIR .        # build data/ files into project root "."
    python3 -I tools/build_data.py --flags .                # download flag SVGs into assets/flags/

Sources (all open licences):
    world-atlas@2.0.2 countries-50m.json   Natural Earth 1:50m admin-0 shapes (public domain), TopoJSON by Mike Bostock (ISC)
    world-countries@5.1.0 countries.json   mledoze/countries – names, capitals, borders, languages... (ODbL)
    World Bank API SP.POP.TOTL             Population, most recent non-empty value (CC BY 4.0)
    Natural Earth 50m populated places     Capital city coordinates (public domain)
    flag-icons@7.5.0 flags/4x3/*.svg       Flag images (MIT)

Outputs:
    data/countries.json   curated country records (see CLAUDE.md for the schema)
    data/world.topo.json  TopoJSON; every geometry id is a country id (cca3) or "T:<name>" for territories
"""
import json
import os
import re
import sys
import unicodedata
import urllib.request

SOURCES = {
    "countries-50m.json": "https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json",
    "world-countries.json": "https://cdn.jsdelivr.net/npm/world-countries@5.1.0/countries.json",
    "wb-pop.json": "https://api.worldbank.org/v2/country/all/indicator/SP.POP.TOTL?format=json&mrnev=1&per_page=500",
    "ne-places.geojson": "https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson/ne_50m_populated_places_simple.geojson",
}
FLAG_URL = "https://cdn.jsdelivr.net/npm/flag-icons@7.5.0/flags/4x3/{code}.svg"

# 193 UN members (world-countries wrongly marks VAT as a member too) + observers / partially recognised states.
EXTRA_STATES = {"PSE", "UNK", "TWN", "VAT"}

# ---------------------------------------------------------------- curated overrides
DISPLAY_NAME = {
    "TUR": "Turkey",
    "TLS": "East Timor",
}

ALIASES = {
    "USA": ["USA", "US", "U.S.", "U.S.A.", "United States of America", "The States", "America"],
    "GBR": ["UK", "U.K.", "GB", "G.B.", "Great Britain", "Britain", "United Kingdom of Great Britain and Northern Ireland"],
    "ARE": ["UAE", "U.A.E.", "Emirates"],
    "COD": ["Democratic Republic of the Congo", "Democratic Republic of Congo", "DRC", "D.R.C.", "DR of the Congo",
            "Congo-Kinshasa", "Congo Kinshasa", "Congo DR", "Zaire", "Congo"],
    # "Congo" and "Korea" are deliberately shared by two countries: the app asks which one (or picks the one
    # still open), see Matcher.matchAll / js/quiz/answer-input.js.
    "COG": ["Congo-Brazzaville", "Congo Brazzaville", "Republic of Congo", "Congo Republic", "Congo"],
    "CIV": ["Côte d'Ivoire", "Cote d'Ivoire", "Cote dIvoire"],
    "CZE": ["Czech Republic", "Czech"],
    "TLS": ["Timor-Leste", "Timor Leste"],
    "TUR": ["Türkiye", "Turkiye"],
    "STP": ["Sao Tome and Principe", "São Tomé", "Sao Tome"],
    "VAT": ["Vatican", "Holy See", "The Vatican"],
    "FSM": ["Federated States of Micronesia", "FSM"],
    "PSE": ["State of Palestine", "Palestinian Territories"],
    "MKD": ["Macedonia", "N. Macedonia", "Republic of North Macedonia", "FYROM"],
    "SWZ": ["Swaziland"],
    "MMR": ["Burma"],
    "CPV": ["Cabo Verde"],
    "KOR": ["Korea, South", "Republic of Korea", "S. Korea", "S Korea", "ROK", "Korea"],
    "PRK": ["Korea, North", "DPRK", "N. Korea", "N Korea", "Democratic People's Republic of Korea", "Korea"],
    "ZAF": ["RSA"],
    "SVK": ["Slovak Republic"],
    "GMB": ["The Gambia"],
    "BHS": ["The Bahamas"],
    "NLD": ["Holland", "The Netherlands"],
    "LAO": ["Lao", "Lao PDR"],
    "RUS": ["Russian Federation"],
    "SYR": ["Syrian Arab Republic"],
    "IRN": ["Persia", "Islamic Republic of Iran"],
    "VNM": ["Viet Nam"],
    "BRN": ["Brunei Darussalam"],
    "KNA": ["St Kitts and Nevis", "Saint Kitts", "St Kitts"],
    "LCA": ["St Lucia"],
    "VCT": ["St Vincent and the Grenadines", "Saint Vincent", "St Vincent"],
    "ATG": ["Antigua"],
    "TTO": ["Trinidad"],
    "BIH": ["Bosnia", "Bosnia-Herzegovina", "BiH"],
    "CAF": ["CAR", "C.A.R."],
    "GNB": ["Guinea Bissau"],
    "GNQ": ["Eq. Guinea"],
    "PNG": ["PNG"],
    "SLB": ["Solomons"],
    "DOM": ["Dominican Rep.", "Dom. Rep."],
    "MDA": ["Republic of Moldova", "Moldavia"],
    "TZA": ["United Republic of Tanzania"],
    "KGZ": ["Kyrgyz Republic", "Kirghizia", "Kyrgyz"],
    "TWN": ["ROC", "Chinese Taipei", "Formosa"],
    "CHN": ["People's Republic of China", "PRC"],
    "LKA": ["Ceylon"],
    "NZL": ["NZ", "Aotearoa"],
    "SAU": ["Saudi", "KSA"],
    "PHL": ["The Philippines"],
    "MDV": ["The Maldives"],
    "SYC": ["The Seychelles"],
    "DEU": ["Deutschland"],
    "UNK": ["Republic of Kosovo"],
    "BLR": ["Byelorussia"],
    "IRL": ["Eire", "ROI"],
    "THA": ["Siam"],
    "ETH": ["Abyssinia"],
    "BEN": ["Dahomey"],
    "BFA": ["Upper Volta"],
    "ZWE": ["Rhodesia"],
    "GHA": ["Gold Coast"],
    "KHM": ["Kampuchea"],
    "BWA": ["Bechuanaland"],
    "LSO": ["Basutoland"],
    "MWI": ["Nyasaland"],
    "SUR": ["Dutch Guiana"],
    "BLZ": ["British Honduras"],
    "VUT": ["New Hebrides"],
    "TUV": ["Ellice Islands"],
    "KIR": ["Gilbert Islands"],
    "WSM": ["Western Samoa"],
    "IDN": ["Dutch East Indies"],
    "BGD": ["East Pakistan"],
    "ESP": ["España"],
    "ITA": ["Italia"],
}

# Auto-included altSpellings that would wrongly match another place or a generic word (removed from the output).
ALIAS_DROP = {
    "ISL": ["Island"],          # German for Iceland, but an ordinary English word
    "PRT": ["Portuguesa"],      # also a Venezuelan state
    "MEX": ["Mexicanos"],       # a demonym, not a name
    "TWN": ["Republic of China"],  # ambiguous with pre-1949 mainland China
    "TLS": ["Timor"],           # ambiguous with the island of Timor (shared with Indonesia)
}

# Display capital, list of accepted answers, and an optional learning note.
CAPITALS = {
    "LKA": ("Sri Jayawardenepura Kotte", ["Sri Jayawardenepura Kotte", "Kotte", "Colombo"],
            "Colombo is the largest city and commercial capital."),
    "BOL": ("Sucre", ["Sucre", "La Paz"], "Sucre is the constitutional capital; La Paz is the seat of government."),
    "ZAF": ("Pretoria", ["Pretoria", "Cape Town", "Bloemfontein"],
            "South Africa has three capitals: Pretoria (executive), Cape Town (legislative), Bloemfontein (judicial)."),
    "SWZ": ("Mbabane", ["Mbabane", "Lobamba"], "Mbabane is the executive capital; Lobamba is the royal and legislative capital."),
    "NLD": ("Amsterdam", ["Amsterdam"], "The Hague is the seat of government."),
    "BEN": ("Porto-Novo", ["Porto-Novo", "Porto Novo"], "Cotonou is the seat of government and largest city."),
    "CIV": ("Yamoussoukro", ["Yamoussoukro"], "Abidjan is the largest city and economic capital."),
    "MYS": ("Kuala Lumpur", ["Kuala Lumpur", "KL"], "Putrajaya is the administrative centre."),
    "PSE": ("Ramallah", ["Ramallah", "East Jerusalem"],
            "East Jerusalem is the proclaimed capital; Ramallah is the administrative centre."),
    "ISR": ("Jerusalem", ["Jerusalem"], "Its status is disputed; many embassies are in Tel Aviv."),
    "NRU": ("Yaren", ["Yaren"], "Nauru has no official capital; Yaren hosts the government."),
    "KIR": ("South Tarawa", ["South Tarawa", "Tarawa"], None),
    "KAZ": ("Astana", ["Astana", "Nur-Sultan", "Nur Sultan"], "Called Nur-Sultan from 2019 to 2022."),
    "MMR": ("Naypyidaw", ["Naypyidaw", "Nay Pyi Taw", "Naypyitaw", "Nay Pyi Daw"], "Yangon (Rangoon) was the capital until 2006."),
    "UKR": ("Kyiv", ["Kyiv", "Kiev"], None),
    "MNG": ("Ulaanbaatar", ["Ulaanbaatar", "Ulan Bator", "Ulaan Baatar"], None),
    "CHE": ("Bern", ["Bern", "Berne"], "Switzerland has no official capital designation; Bern is the federal city."),
    "BDI": ("Gitega", ["Gitega"], "Bujumbura was the capital until 2019."),
    "TZA": ("Dodoma", ["Dodoma"], "Dar es Salaam is the largest city."),
    "NGA": ("Abuja", ["Abuja"], "Lagos was the capital until 1991."),
    "USA": ("Washington, D.C.", ["Washington, D.C.", "Washington", "Washington DC", "DC"], None),
    "MEX": ("Mexico City", ["Mexico City", "Ciudad de Mexico", "CDMX"], None),
    "KWT": ("Kuwait City", ["Kuwait City", "Kuwait"], None),
    "PAN": ("Panama City", ["Panama City", "Panama"], None),
    "GTM": ("Guatemala City", ["Guatemala City", "Guatemala"], None),
    "VAT": ("Vatican City", ["Vatican City", "Vatican"], None),
    "LUX": ("Luxembourg", ["Luxembourg", "Luxembourg City"], None),
    "DJI": ("Djibouti", ["Djibouti", "Djibouti City"], None),
    "SMR": ("San Marino", ["San Marino", "City of San Marino"], None),
    "TON": ("Nukuʻalofa", ["Nukuʻalofa", "Nukualofa", "Nuku'alofa"], None),
    "TCD": ("N'Djamena", ["N'Djamena", "Ndjamena"], None),
    "YEM": ("Sana'a", ["Sana'a", "Sanaa", "Sana"], "Aden serves as the temporary seat of the recognised government."),
    "MDA": ("Chișinău", ["Chișinău", "Chisinau", "Kishinev"], None),
    "TKM": ("Ashgabat", ["Ashgabat", "Ashkhabad"], None),
    "CUB": ("Havana", ["Havana", "La Habana"], None),
    "CZE": ("Prague", ["Prague", "Praha"], None),
    "ITA": ("Rome", ["Rome", "Roma"], None),
    "UNK": ("Pristina", ["Pristina", "Prishtina"], None),
    "ATG": ("Saint John's", ["Saint John's", "St John's"], None),
    "GRD": ("Saint George's", ["Saint George's", "St George's"], None),
    "IDN": ("Jakarta", ["Jakarta"], "A new capital, Nusantara, is under construction on Borneo."),
    "EGY": ("Cairo", ["Cairo"], "A New Administrative Capital is being built east of Cairo."),
    "MAR": ("Rabat", ["Rabat"], "Casablanca is the largest city."),
    "AUS": ("Canberra", ["Canberra"], "Sydney is the largest city."),
    "CAN": ("Ottawa", ["Ottawa"], "Toronto is the largest city."),
    "BRA": ("Brasília", ["Brasília", "Brasilia"], "Rio de Janeiro was the capital until 1960."),
    "TUR": ("Ankara", ["Ankara"], "Istanbul is the largest city."),
    "PAK": ("Islamabad", ["Islamabad"], "Karachi is the largest city."),
    "NZL": ("Wellington", ["Wellington"], "Auckland is the largest city."),
    "VNM": ("Hanoi", ["Hanoi", "Ha Noi"], "Ho Chi Minh City (Saigon) is the largest city."),
    "MLT": ("Valletta", ["Valletta", "Valetta"], None),
    "TLS": ("Dili", ["Dili"], None),
    "GNQ": ("Ciudad de la Paz", ["Ciudad de la Paz", "La Paz", "Malabo"],
            "It became the capital in January 2026 and is still being built; Malabo, on Bioko island, was the capital before."),
}

# Land borders the source data gets wrong (pairs are removed in both directions).
BORDER_DROP = {
    frozenset({"IND", "LKA"}),  # Sri Lanka is an island; Adam's Bridge is a chain of shoals, not a land border
}

# Currencies missing from the source data.
CURRENCY_FIX = {
    "FSM": [{"code": "USD", "name": "United States dollar", "symbol": "$"}],  # Micronesia uses the US dollar
}
# Currencies the source data has out of date (these replace the source's list).
CURRENCY_SET = {
    "BGR": [{"code": "EUR", "name": "Euro", "symbol": "€"}],  # Bulgaria adopted the euro on 1 January 2026
    "SLE": [{"code": "SLE", "name": "Sierra Leonean leone", "symbol": "Le"}],  # redenominated in 2022 (SLL → SLE)
    "ZWE": [{"code": "ZWG", "name": "Zimbabwe Gold (ZiG)", "symbol": "ZiG"},  # introduced April 2024
            {"code": "USD", "name": "United States dollar", "symbol": "$"}],
}
# Official (national) languages the source data gets wrong or has out of date (these replace its list).
LANGUAGE_SET = {
    "AUT": ["German"],                      # not "Austro-Bavarian German"
    "CHE": ["German", "French", "Italian", "Romansh"],  # Standard German, not "Swiss German"
    "IND": ["Hindi", "English"],            # Tamil is official in Tamil Nadu, not nationally
    "CZE": ["Czech"],                       # Slovak is understood but not official
    "MDA": ["Romanian"],                    # the constitution says Romanian since 2023
    "AZE": ["Azerbaijani"], "UZB": ["Uzbek"], "TKM": ["Turkmen"], "TJK": ["Tajik"],  # Russian is not official
    "AFG": ["Dari", "Pashto"],
    "ARG": ["Spanish"],                     # Guaraní is official only in Corrientes province
    "IRQ": ["Arabic", "Kurdish"],           # the two official languages in the constitution
    "ISR": ["Hebrew"],                      # since 2018 Arabic has a "special status"
    "BLZ": ["English"], "JAM": ["English"],  # Creole / Patois are widely spoken, not official
}

# Official names the source data has out of date.
OFFICIAL_NAME = {
    "AFG": "Islamic Emirate of Afghanistan",  # the name used since 2021 (matches the flag in assets/flags/af.svg)
}

# Capitals whose coordinates Natural Earth lacks or names differently.
CAPITAL_COORDS = {
    "AND": [42.507, 1.522], "BDI": [-3.427, 29.925], "DNK": [55.676, 12.568],
    "NRU": [-0.547, 166.921], "PLW": [7.500, 134.624],
    "GNQ": [1.592, 10.822],  # Ciudad de la Paz (Wikidata Q1140136)
}

TERRITORY_SOVEREIGN = {
    "304": "Denmark", "234": "Denmark", "238": "United Kingdom (claimed by Argentina)", "239": "United Kingdom",
    "260": "France", "540": "France", "258": "France", "876": "France", "666": "France", "652": "France", "663": "France",
    "630": "United States", "850": "United States", "316": "United States", "580": "United States", "016": "United States",
    "092": "United Kingdom", "136": "United Kingdom", "796": "United Kingdom", "060": "United Kingdom", "500": "United Kingdom",
    "660": "United Kingdom", "654": "United Kingdom", "612": "United Kingdom", "086": "United Kingdom", "833": "United Kingdom",
    "831": "United Kingdom", "832": "United Kingdom", "533": "Netherlands", "531": "Netherlands", "534": "Netherlands",
    "344": "China", "446": "China", "334": "Australia", "574": "Australia", "570": "New Zealand (free association)",
    "184": "New Zealand (free association)", "732": "Disputed (Morocco / Sahrawi Republic)",
}
# Natural Earth pieces that belong to one of our countries.
MERGE_BY_NAME = {"Somaliland": "SOM", "N. Cyprus": "CYP", "Kosovo": "UNK"}
MERGE_BY_ID = {"248": "FIN"}  # Åland
DROP_IDS = {"010"}  # Antarctica


def norm(s):
    s = unicodedata.normalize("NFD", s or "")
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = s.lower().replace("&", " and ").replace("ʻ", "").replace("'", "").replace("’", "")
    s = re.sub(r"[.\-,()/]", " ", s)
    s = re.sub(r"\bst\b", "saint", s)
    s = re.sub(r"^the\s+", "", s.strip())
    return re.sub(r"\s+", " ", s).strip()


def load(raw, name):
    with open(os.path.join(raw, name), encoding="utf-8") as f:
        return json.load(f)


def fetch(url, dest):
    req = urllib.request.Request(url, headers={"User-Agent": "orbis-geo-builder/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r, open(dest, "wb") as f:
        f.write(r.read())


def cmd_fetch(raw):
    os.makedirs(raw, exist_ok=True)
    for name, url in SOURCES.items():
        print("fetch", url)
        fetch(url, os.path.join(raw, name))


def cmd_flags(root):
    data = json.load(open(os.path.join(root, "data", "countries.json"), encoding="utf-8"))
    out = os.path.join(root, "assets", "flags")
    os.makedirs(out, exist_ok=True)
    for c in data["countries"]:
        code = c["iso2"].lower()
        dest = os.path.join(out, code + ".svg")
        if not os.path.exists(dest):
            fetch(FLAG_URL.format(code=code), dest)
    print("flags:", len(os.listdir(out)))


def cmd_build(raw, root):
    wc = load(raw, "world-countries.json")
    topo = load(raw, "countries-50m.json")
    wb = load(raw, "wb-pop.json")
    places = load(raw, "ne-places.geojson")["features"]

    by3 = {c["cca3"]: c for c in wc}
    by_ccn3 = {c.get("ccn3"): c for c in wc if c.get("ccn3")}
    ours = [c for c in wc if c.get("unMember") or c["cca3"] in EXTRA_STATES]
    ids = {c["cca3"] for c in ours}
    assert len(ours) == 197, len(ours)

    # ---------- population (World Bank)
    pop = {}
    for row in wb[1]:
        if row.get("value") is not None:
            pop[row["countryiso3code"]] = int(row["value"])
    pop["UNK"] = pop.get("XKX", 1_600_000)
    pop.setdefault("TWN", 23_400_000)   # Taiwan is absent from World Bank data (2024 estimate)
    pop.setdefault("VAT", 882)          # Vatican City (2023 estimate)

    # ---------- capitals coordinates (Natural Earth populated places)
    capfeats = [f for f in places if (f["properties"].get("featurecla") or "").startswith("Admin-0")]
    allfeats = places

    def capital_point(c, accepted):
        acc = {norm(a) for a in accepted}
        iso2 = c["cca2"]
        for pool in (capfeats, allfeats):
            for f in pool:
                p = f["properties"]
                if (p.get("iso_a2") == iso2 or p.get("adm0_a3") == c["cca3"]) and (
                        norm(p.get("name")) in acc or norm(p.get("nameascii")) in acc or norm(p.get("namealt")) in acc):
                    return [round(p["latitude"], 3), round(p["longitude"], 3)]
        for f in capfeats:  # name-only match as a last resort
            p = f["properties"]
            if norm(p.get("name")) in acc:
                return [round(p["latitude"], 3), round(p["longitude"], 3)]
        return None

    # ---------- geometry assignment
    geoms = topo["objects"]["countries"]["geometries"]
    kept, territories, unassigned = [], [], []
    ccn3_to_ours = {c["ccn3"]: c["cca3"] for c in ours if c.get("ccn3")}
    for g in geoms:
        gid = g.get("id")
        name = g.get("properties", {}).get("name")
        if gid in DROP_IDS:
            continue
        if gid in ccn3_to_ours:
            owner = ccn3_to_ours[gid]
        elif name in MERGE_BY_NAME:
            owner = MERGE_BY_NAME[name]
        elif gid in MERGE_BY_ID:
            owner = MERGE_BY_ID[gid]
        else:
            owner = None
        if owner:
            kept.append({"type": g["type"], "arcs": g["arcs"], "id": owner})
        else:
            tw = by_ccn3.get(gid)
            tname = tw["name"]["common"] if tw else name
            sov = TERRITORY_SOVEREIGN.get(gid)
            if name == "Indian Ocean Ter.":
                sov, tname = "Australia", "Christmas & Cocos Islands"
            if name == "Siachen Glacier":
                sov = "Disputed (India / Pakistan)"
            props = {"name": tname}
            if sov:
                props["of"] = sov
            kept.append({"type": g["type"], "arcs": g["arcs"], "id": "T:" + tname, "properties": props})
            territories.append((gid, name, tname, sov))
    topo["objects"]["countries"]["geometries"] = kept
    have_geo = {g["id"] for g in kept}

    # ---------- country records
    out = []
    for c in sorted(ours, key=lambda c: c["name"]["common"]):
        cid = c["cca3"]
        name = DISPLAY_NAME.get(cid, c["name"]["common"])
        aliases = [name, c["name"]["common"], c["name"]["official"]] + ALIASES.get(cid, [])
        aliases += [a for a in c.get("altSpellings", []) if len(a) > 3 and a.isascii() and not a.isupper()]
        seen, alias_out = set(), []
        for a in aliases:
            if norm(a) and norm(a) not in seen:
                seen.add(norm(a))
                alias_out.append(a)
        drop = {norm(x) for x in ALIAS_DROP.get(cid, [])}
        alias_out = [a for a in alias_out if norm(a) not in drop]
        if cid in CAPITALS:
            cap, accepted, note = CAPITALS[cid]
        else:
            caps = c.get("capital") or []
            cap, accepted, note = (caps[0] if caps else ""), list(caps), None
        borders = sorted(b for b in c.get("borders", []) if b in ids and frozenset({cid, b}) not in BORDER_DROP)
        cont = c["region"]
        if cont == "Americas":
            cont = "South America" if c["subregion"] == "South America" else "North America"
        langs = LANGUAGE_SET.get(cid) or list((c.get("languages") or {}).values())
        curr = [{"code": k, "name": v.get("name"), "symbol": v.get("symbol")} for k, v in (c.get("currencies") or {}).items()]
        curr = CURRENCY_SET.get(cid) or curr or CURRENCY_FIX.get(cid, [])
        dem = ((c.get("demonyms") or {}).get("eng") or {}).get("m")
        rec = {
            "id": cid,
            "iso2": c["cca2"],
            "name": name,
            "official": OFFICIAL_NAME.get(cid, c["name"]["official"]),
            "aliases": alias_out,
            "capital": cap,
            "capitals": accepted,
            "capitalNote": note,
            "capitalLatLng": CAPITAL_COORDS.get(cid) or (capital_point(c, accepted) if cap else None),
            "continent": cont,
            "subregion": c["subregion"],
            "latlng": c.get("latlng"),
            "area": c.get("area"),
            "population": pop.get(cid),
            "landlocked": bool(c.get("landlocked")),
            "borders": borders,
            "languages": langs,
            "currencies": curr,
            "demonym": dem,
            "un": cid not in EXTRA_STATES,  # Vatican & Palestine are UN observers; Kosovo & Taiwan are not members
            "hasShape": cid in have_geo,
        }
        out.append(rec)

    # symmetrise borders
    byid = {r["id"]: r for r in out}
    fixed = []
    for r in out:
        for b in r["borders"]:
            if frozenset({r["id"], b}) in BORDER_DROP:
                continue
            if r["id"] not in byid[b]["borders"]:
                byid[b]["borders"].append(r["id"])
                byid[b]["borders"].sort()
                fixed.append((b, r["id"]))

    data = {
        "version": 1,
        "sources": {k: v for k, v in SOURCES.items()},
        "continents": ["Africa", "Asia", "Europe", "North America", "South America", "Oceania"],
        "countries": out,
    }
    os.makedirs(os.path.join(root, "data"), exist_ok=True)
    with open(os.path.join(root, "data", "countries.json"), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(root, "data", "world.topo.json"), "w", encoding="utf-8") as f:
        json.dump(topo, f, ensure_ascii=False, separators=(",", ":"))

    # ---------- report
    print("countries:", len(out))
    print("no shape (marker only):", [r["name"] for r in out if not r["hasShape"]])
    print("missing population:", [r["name"] for r in out if not r["population"]])
    print("missing capital coords:", [(r["name"], r["capital"]) for r in out if r["capital"] and not r["capitalLatLng"]])
    print("border asymmetries fixed:", fixed)
    print("territories:", len(territories))
    for t in territories:
        print("   ", t)
    from collections import Counter
    print("continents:", Counter(r["continent"] for r in out))


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "--fetch":
        cmd_fetch(sys.argv[2])
    elif len(sys.argv) >= 4 and sys.argv[1] == "--build":
        cmd_build(sys.argv[2], sys.argv[3])
    elif len(sys.argv) >= 3 and sys.argv[1] == "--flags":
        cmd_flags(sys.argv[2])
    else:
        print(__doc__)
        sys.exit(1)
