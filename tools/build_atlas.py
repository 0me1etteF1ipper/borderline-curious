#!/usr/bin/env python3
"""
Build data/atlas.json: the extra reading for the Atlas (loaded only when the Atlas opens).

Usage:
    python3 -I tools/build_atlas.py --fetch RAW_DIR        # download Wikidata facts + Wikipedia summaries (re-run to resume)
    python3 -I tools/build_atlas.py --build RAW_DIR .      # write data/atlas.json into project root "."
    python3 -I tools/build_atlas.py --check RAW_DIR .      # list capitals where Wikidata disagrees with data/countries.json

Sources:
    Wikidata (CC0)                 languages (official + also spoken), calling code, web domain, driving side,
                                   anthem, highest point, the capital's population / elevation / founding,
                                   Wikipedia / Wikivoyage / OpenStreetMap links
    Wikipedia REST summaries       a short "About" for every country and capital (CC BY-SA 4.0: credited in the app)
    tools/atlas_facts.json         hand-written fun facts per country and capital (curated, edit freely)

Run tools/build_data.py first: countries come from data/countries.json (ids, capitals).
Uses Wikidata's entity API (wbgetentities, 50 items a call), not the query service. Read-only, a few hundred
requests: a generic User-Agent and a pause between calls (Wikimedia's API etiquette).
"""
import json
import os
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request

UA = 'geography-atlas-build/1.0 (educational open-source project)'
SUMMARY = 'https://en.wikipedia.org/api/rest_v1/page/summary/'
# Countries without an ISO 3166-1 alpha-3 code on Wikidata (Kosovo uses the user-assigned XKX).
EXTRA_ITEMS = {'UNK': 'Q1246'}
# Wikipedia titles where the app's short name is a different page (a US state, a region, a disambiguation page).
TITLE = {
    'GEO': 'Georgia (country)', 'FSM': 'Federated States of Micronesia', 'PSE': 'State of Palestine',
    'IRL': 'Republic of Ireland', 'COG': 'Republic of the Congo', 'COD': 'Democratic Republic of the Congo',
    'GMB': 'The Gambia', 'BHS': 'The Bahamas', 'VAT': 'Vatican City', 'TLS': 'East Timor', 'CIV': 'Ivory Coast',
}
# Anthem names where Wikidata's English label is odd.
ANTHEM = {'ZAF': 'National Anthem of South Africa'}
MAX_OTHER_LANGS = 40  # "also spoken" languages kept per country (sorted by speakers when Wikidata knows them)


# ---------------------------------------------------------------- helpers

def get(url, accept='application/json', tries=6):
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': accept})
            with urllib.request.urlopen(req, timeout=90) as r:
                return json.loads(r.read().decode('utf-8'))
        except Exception as e:  # noqa: BLE001 (network: retry politely)
            code = getattr(e, 'code', None)
            if code == 404:
                return None
            if attempt == tries - 1:
                raise
            wait = 3 * (attempt + 1)
            if code == 429:  # rate limited: wait as long as the server asks
                try:
                    wait = max(wait, int(e.headers.get('Retry-After', 0)))
                except (TypeError, ValueError):
                    wait = max(wait, 20)
                wait = max(wait, 15)
                print(f'  rate limited, waiting {wait}s')
            time.sleep(wait)
    return None


def load_countries(root):
    d = json.load(open(os.path.join(root, 'data', 'countries.json'), encoding='utf-8'))
    return d['countries'] if isinstance(d, dict) else d


# ---------------------------------------------------------------- fetch (Wikidata entity API + Wikipedia summaries)

API = 'https://www.wikidata.org/w/api.php'
REF_PROPS = ['P37', 'P2936', 'P78', 'P1622', 'P85', 'P610', 'P36']  # properties whose values are items we need


def entities(ids, props='labels|claims|sitelinks', size=50):
    """wbgetentities in batches (the Action API, not the query service). Big items can make the API truncate a
    response (its result-size limit), so whatever comes back missing is asked for again in smaller batches."""
    out = {}
    ids = sorted(set(ids))
    for i in range(0, len(ids), size):
        batch = ids[i:i + size]
        q = urllib.parse.urlencode({'action': 'wbgetentities', 'ids': '|'.join(batch), 'props': props,
                                    'languages': 'en', 'sitefilter': 'enwiki|enwikivoyage', 'format': 'json'})
        for attempt in range(5):
            data = get(f'{API}?{q}') or {}
            if 'error' not in data:
                break
            print('  wikidata says:', data['error'].get('info', data['error']))
            time.sleep(10 * (attempt + 1))
        else:
            sys.exit('Wikidata keeps refusing: try again later')
        got = {k: v for k, v in data.get('entities', {}).items() if 'missing' not in v and ('claims' in v or 'labels' in v)}
        out.update(got)
        time.sleep(1.5)
    left = [x for x in ids if x not in out]
    if left and size > 1:
        print(f'  {len(left)} items were cut from a response: asking again {max(1, size // 5)} at a time')
        out.update(entities(left, props, max(1, size // 5)))
    return out


def item_values(ent, prop, keep_ended=True):
    """Item ids of a property's best statements (preferred if any, else normal; never deprecated)."""
    sts = [s for s in ent.get('claims', {}).get(prop, []) if s.get('rank') != 'deprecated']
    if not keep_ended:
        sts = [s for s in sts if 'P582' not in s.get('qualifiers', {})]
    pref = [s for s in sts if s.get('rank') == 'preferred']
    out = []
    for s in pref or sts:
        v = s.get('mainsnak', {}).get('datavalue', {}).get('value')
        if isinstance(v, dict) and v.get('id'):
            out.append(v['id'])
    return out


def load_raw(raw, name, default):
    path = os.path.join(raw, name)
    return json.load(open(path)) if os.path.exists(path) else default


def cmd_fetch(raw, root):
    """Download into RAW_DIR. Run it again on the same directory to fill in whatever is missing (it resumes)."""
    os.makedirs(os.path.join(raw, 'wiki'), exist_ok=True)
    countries = load_countries(root)
    isos = [c['id'] for c in countries if c['id'] not in EXTRA_ITEMS]
    have_items = load_raw(raw, 'items.json', {})
    if all(c['id'] in have_items for c in countries):
        items = have_items
        print('wikidata: country items (from the earlier run)')
    else:
        items = fetch_items(countries, isos)
    json.dump(items, open(os.path.join(raw, 'items.json'), 'w'), indent=1)
    ents = load_raw(raw, 'countries.json', {})
    want = [q for q in items.values() if q not in ents]
    if want:
        print(f'wikidata: {len(want)} countries')
        ents.update(entities(want, size=10))
        json.dump(ents, open(os.path.join(raw, 'countries.json'), 'w'))
    for x in isos:
        e = ents.get(items.get(x), {})
        codes = [s['mainsnak'].get('datavalue', {}).get('value') for s in e.get('claims', {}).get('P298', [])]
        if codes and x not in codes:
            print(f'  {x}: {items[x]} has ISO {codes}, not {x}')
    print('  countries still missing:', [x for x, q in items.items() if q not in ents])

    refs = load_raw(raw, 'refs.json', {})
    wanted = set()
    for e in ents.values():
        for p in REF_PROPS:
            wanted.update(item_values(e, p))
    want = sorted(wanted - set(refs))
    if want:
        print(f'wikidata: {len(want)} languages, capitals, anthems, peaks…')
        refs.update(entities(want))
        json.dump(refs, open(os.path.join(raw, 'refs.json'), 'w'))
    print('  references still missing:', len(wanted - set(refs)))

    titles = set()
    for e in list(ents.values()) + [refs[c] for e in ents.values() for c in item_values(e, 'P36', keep_ended=False) if c in refs]:
        t = e.get('sitelinks', {}).get('enwiki', {}).get('title')
        if t:
            titles.add(t)
    # A capital whose Wikidata item has no English article (a newer duplicate item): try the article by its name.
    for c in countries:
        caps = [refs.get(x, {}) for x in item_values(ents.get(items.get(c['id']), {}), 'P36', keep_ended=False)]
        if c.get('capital') and caps and not any(x.get('sitelinks', {}).get('enwiki') for x in caps):
            titles.add(c['capital'])
    todo = [t for t in sorted(titles) if not os.path.exists(summary_path(raw, t))]
    print(f'wikipedia: {len(todo)} summaries to fetch ({len(titles) - len(todo)} already here)')
    for i, t in enumerate(todo):
        data = get(SUMMARY + urllib.parse.quote(t.replace(' ', '_'), safe=''))
        if data:
            keep = {k: data.get(k) for k in ('title', 'extract', 'description')}
            json.dump(keep, open(summary_path(raw, t), 'w'), ensure_ascii=False)
        if i % 50 == 0:
            print(f'  {i}/{len(todo)}')
        time.sleep(0.3)
    print('done')


def summary_path(raw, title):
    return os.path.join(raw, 'wiki', re.sub(r'[^A-Za-z0-9]+', '_', title)[:80] + '.json')


def fetch_items(countries, isos):

    # ISO 3166 alpha-3 → item: Wikipedia knows the country articles' items; resolve titles in one go.
    print('wikidata: country items')
    items = dict(EXTRA_ITEMS)
    titles = {c['id']: TITLE.get(c['id'], c['name']) for c in countries}
    for i in range(0, len(isos), 50):
        batch = isos[i:i + 50]
        q = urllib.parse.urlencode({'action': 'query', 'prop': 'pageprops', 'ppprop': 'wikibase_item', 'redirects': 1,
                                    'titles': '|'.join(titles[x] for x in batch), 'format': 'json'})
        data = get(f'https://en.wikipedia.org/w/api.php?{q}')
        pages = data.get('query', {}).get('pages', {})
        by_title = {p['title']: p.get('pageprops', {}).get('wikibase_item') for p in pages.values()}
        for r in data.get('query', {}).get('redirects', []) + data.get('query', {}).get('normalized', []):
            by_title[r['from']] = by_title.get(r['to'])
        for x in batch:
            if by_title.get(titles[x]):
                items[x] = by_title[titles[x]]
        time.sleep(1.5)
    return items


# ---------------------------------------------------------------- build

def label(ents, q):
    return (ents.get(q, {}).get('labels', {}).get('en') or {}).get('value')


def amount(st):
    v = st.get('mainsnak', {}).get('datavalue', {}).get('value')
    return float(v['amount']) if isinstance(v, dict) and 'amount' in v else None


def qual_time(st, p):
    for q in st.get('qualifiers', {}).get(p, []):
        v = q.get('datavalue', {}).get('value')
        if isinstance(v, dict) and v.get('time'):
            return v['time']
    return None


def strings(ent, prop):
    out = []
    for s in ent.get('claims', {}).get(prop, []):
        if s.get('rank') == 'deprecated':
            continue
        v = s.get('mainsnak', {}).get('datavalue', {}).get('value')
        if isinstance(v, str):
            out.append(v)
        elif isinstance(v, dict) and 'text' in v:
            out.append(v['text'])
    return out


def latest_population(ent):
    best = None
    for s in ent.get('claims', {}).get('P1082', []):
        if s.get('rank') == 'deprecated':
            continue
        n = amount(s)
        t = qual_time(s, 'P585') or ''
        if n is not None and (best is None or (s.get('rank') == 'preferred', t) > best[0]):
            best = ((s.get('rank') == 'preferred', t), n, t)
    return (int(best[1]), year_of(best[2].lstrip('+'))) if best else (None, None)


def wiki_summary(raw, title):
    if not title:
        return None
    fn = summary_path(raw, title)
    if not os.path.exists(fn):
        return None
    return json.load(open(fn, encoding='utf-8'))


def first_sentences(text, limit=420):
    """The first sentences of a summary, up to about `limit` characters (whole sentences only)."""
    text = re.sub(r'\s+', ' ', (text or '').replace('​', '')).strip()
    text = re.sub(r'\s*\([^()]*\)', '', text)  # pronunciations, other names: (French: …; /ˈfrɑːns/)
    text = re.sub(r'\s+([,.;])', r'\1', text)
    text = re.sub(r'\b(k?m|mi)2\b', r'\1²', text)  # "10,887 km2" → km²
    out = ''
    for s in re.split(r'(?<=[.!?])\s+(?=[A-Z])', text):
        if out and len(out) + len(s) > limit:
            break
        out = f'{out} {s}'.strip()
    return out


def name_key(s):
    """Compare place names loosely: accents, apostrophes, "St." / "Saint", punctuation."""
    s = unicodedata.normalize('NFD', s or '')
    s = ''.join(ch for ch in s if unicodedata.category(ch) != 'Mn').lower()
    s = re.sub(r"['’ʻ`]", '', s)
    s = re.sub(r'\bst\.?\s', 'saint ', s)
    return re.sub(r'[^a-z0-9]+', ' ', s).strip()


def clean_lang(name):
    name = re.sub(r'\s+(language|languages)$', '', name or '').strip()
    return name[:1].upper() + name[1:] if name else name


def year_of(date):
    m = re.match(r'^\+?(-?)0*(\d+)-', date or '')
    if not m:
        return None
    y = int(m.group(2))
    return -y if m.group(1) else y


def cmd_build(raw, root):
    countries = load_countries(root)
    items = json.load(open(os.path.join(raw, 'items.json')))
    ents = json.load(open(os.path.join(raw, 'countries.json')))
    refs = json.load(open(os.path.join(raw, 'refs.json')))
    curated = json.load(open(os.path.join(root, 'tools', 'atlas_facts.json'), encoding='utf-8'))

    out = {}
    for c in countries:
        cid, q = c['id'], items.get(c['id'])
        qid = q
        e = ents.get(q)
        if not e:
            continue
        rec = {}
        sl = e.get('sitelinks', {})
        wiki_title = sl.get('enwiki', {}).get('title')
        osm = strings(e, 'P402')
        rec['links'] = {k: v for k, v in {
            'wikipedia': wiki_title,
            'wikivoyage': sl.get('enwikivoyage', {}).get('title'),
            'osm': osm[0] if osm else None,
            'wikidata': q,
        }.items() if v}
        s = wiki_summary(raw, wiki_title)
        if s and s.get('extract'):
            rec['about'] = first_sentences(s['extract'])

        # Languages: the official ones come from data/countries.json (the national list the quizzes use; Wikidata's
        # mixes in regional ones). "Also spoken" = Wikidata's official + spoken languages not in that list, biggest
        # first: one score per language, the larger of its speakers in this country (when Wikidata says) and its
        # speakers worldwide, where a language not native to the country ("indigenous to" / country) counts 1/100.
        off = list(c.get('languages') or [])
        off_keys = {name_key(x) for x in off}
        others = {}

        def consider(q, local=0.0):
            n = clean_lang(label(refs, q))
            if not n or re.match(r'^Q\d+$', n):
                return
            k = name_key(n)
            if k in off_keys or any(k.endswith(' ' + o) or k == 'standard ' + o for o in off_keys):
                return  # "Standard French" next to French
            lang = refs.get(q, {})
            world = max([amount(st) or 0 for st in lang.get('claims', {}).get('P1098', []) if st.get('rank') != 'deprecated'] or [0])
            # native: "indigenous to" this country, or listed for this country among at most five (French lists
            # dozens of countries, so its "country" field says little about any one of them)
            lang_countries = item_values(lang, 'P17')
            native = qid in item_values(lang, 'P2341') or (qid in lang_countries and len(lang_countries) <= 5)
            score = max(local, world if native else world / 100)
            others[n] = max(others.get(n, 0), score)

        for l in item_values(e, 'P37'):
            consider(l)
        for st in e.get('claims', {}).get('P2936', []):
            if st.get('rank') == 'deprecated':
                continue
            v = st.get('mainsnak', {}).get('datavalue', {}).get('value')
            if not (isinstance(v, dict) and v.get('id')):
                continue
            local = 0.0
            for qq in st.get('qualifiers', {}).get('P1098', []):
                a = qq.get('datavalue', {}).get('value')
                if isinstance(a, dict) and 'amount' in a:
                    local = max(local, float(a['amount']))
            consider(v['id'], local)
        other = sorted(others, key=lambda n: (-others[n], n))
        rec['languages'] = {'official': off, 'other': other[:MAX_OTHER_LANGS], 'otherTotal': len(other)}

        quick = {}
        codes = sorted({re.sub(r'[\s-]+', '', x) for x in strings(e, 'P474')}, key=len)
        if codes:
            code = '+' + codes[0].lstrip('+')
            quick['calling'] = f'+1 {code[2:]}' if code.startswith('+1') and len(code) == 5 else code  # +1 268 (NANP)
        tlds = sorted({label(refs, x) for x in item_values(e, 'P78') if (label(refs, x) or '').startswith('.')},
                      key=lambda t: (not t.isascii(), len(t)))  # .ru before .рф
        if tlds:
            quick['tld'] = tlds[0]
        sides = ' '.join(label(refs, x) or '' for x in item_values(e, 'P1622'))
        if sides:
            quick['drives'] = 'left' if 'left' in sides else 'right'
        # (No time zones or mottos: Wikidata's counts of time zones and its "motto" statements, which mix in tourism
        # slogans, are too unreliable to show.)
        anth = [label(refs, x) for x in item_values(e, 'P85')]
        anth = [a for a in anth if a]
        if anth:
            quick['anthem'] = ANTHEM.get(cid) or anth[0][:1].upper() + anth[0][1:]
        peaks = []
        for x in item_values(e, 'P610'):
            n = label(refs, x)
            if not n:
                continue
            el = [amount(s) for s in refs.get(x, {}).get('claims', {}).get('P2044', []) if s.get('rank') != 'deprecated']
            el = [v for v in el if v is not None]
            peaks.append((max(el) if el else 0, n))
        if peaks:
            m, n = max(peaks)
            quick['highest'] = {'name': n, 'm': round(m) if m else None}
        rec['quick'] = quick

        # the capital: our display capital, matched to Wikidata's current one(s) by name
        mine = name_key(c.get('capital'))
        cap_ids = item_values(e, 'P36', keep_ended=False)
        match = [x for x in cap_ids if name_key(label(refs, x)) == mine] or \
                [x for x in cap_ids if mine and mine.split(' ')[0] in name_key(label(refs, x))]
        cur = curated.get(cid, {})
        if match:
            ce = refs.get(match[0], {})
            cap = {'name': c['capital']}
            t = ce.get('sitelinks', {}).get('enwiki', {}).get('title')
            if not t and wiki_summary(raw, c['capital']):
                t = c['capital']  # the item has no English article: use the one found by name
            if t:
                cap['wikipedia'] = t
                cs = wiki_summary(raw, t)
                if cs and cs.get('extract'):
                    cap['about'] = first_sentences(cs['extract'], 320)
            pop, yr = latest_population(ce)
            if pop:
                cap['population'] = pop
                if yr:
                    cap['popYear'] = yr
            el = [amount(s) for s in ce.get('claims', {}).get('P2044', []) if s.get('rank') != 'deprecated']
            el = [v for v in el if v is not None]
            if el:
                cap['elevation'] = round(max(el))
            yrs = []
            for s in ce.get('claims', {}).get('P571', []):
                v = s.get('mainsnak', {}).get('datavalue', {}).get('value')
                if isinstance(v, dict) and v.get('time') and v.get('precision', 0) >= 9:
                    yrs.append(year_of(v['time']))
            yrs = [y for y in yrs if y is not None]
            if yrs:
                cap['founded'] = min(yrs)
            cap['facts'] = cur.get('capital', [])
            rec['capital'] = cap
        elif cur.get('capital'):
            rec['capital'] = {'name': c.get('capital'), 'facts': cur['capital']}
        rec['facts'] = cur.get('facts', [])
        out[cid] = rec

    doc = {
        'version': 1,
        'built': time.strftime('%Y-%m-%d'),
        'credits': {
            'wikidata': 'Facts and languages: Wikidata (CC0)',
            'wikipedia': 'Summaries: Wikipedia (CC BY-SA 4.0)',
        },
        'countries': out,
    }
    path = os.path.join(root, 'data', 'atlas.json')
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(doc, f, ensure_ascii=False, separators=(',', ':'))
    print(f'wrote {path}: {len(out)} countries, {os.path.getsize(path) // 1024} KB')
    print('  no country summary:', [k for k, v in out.items() if not v.get('about')])
    print('  no capital summary:', [k for k, v in out.items() if not v.get('capital', {}).get('about')])
    print('  no curated facts:', len([k for k, v in out.items() if not v.get('facts')]))


def cmd_check(raw, root):
    """Capitals where Wikidata's current statements and data/countries.json disagree."""
    countries = load_countries(root)
    items = json.load(open(os.path.join(raw, 'items.json')))
    ents = json.load(open(os.path.join(raw, 'countries.json')))
    refs = json.load(open(os.path.join(raw, 'refs.json')))
    for c in countries:
        e = ents.get(items.get(c['id']), {})
        names = sorted({label(refs, x) or x for x in item_values(e, 'P36', keep_ended=False)})
        mine = name_key(c.get('capital'))
        if not any(mine and name_key(n).startswith(mine.split(' ')[0]) for n in names):
            print(f"{c['id']} {c['name']}: ours {c.get('capital')!r} · Wikidata {names}")


if __name__ == '__main__':
    if len(sys.argv) < 3 or sys.argv[1] not in ('--fetch', '--build', '--check'):
        sys.exit(__doc__)
    root = sys.argv[3] if len(sys.argv) > 3 else '.'
    {'--fetch': cmd_fetch, '--build': cmd_build, '--check': cmd_check}[sys.argv[1]](sys.argv[2], root)
