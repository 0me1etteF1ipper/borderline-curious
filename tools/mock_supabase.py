#!/usr/bin/env python3
"""
A tiny in-memory stand-in for the Supabase project behind Borderline Curious, for testing accounts, progress sync
and the online community locally without a real server. Python standard library only.

    python3 tools/mock_supabase.py [port]          (default 8771)

Then, on the dev site (http://localhost:8000 or any localhost port), point the app at it once in the console:
    localStorage.setItem('orbis.dev.server', JSON.stringify({url: 'http://localhost:8771', key: 'mock-anon-key'}))
and reload. localStorage.removeItem('orbis.dev.server') goes back to local mode. (js/core/config.js only honours
this on localhost.)

What it mirrors from supabase/schema.sql: the auth endpoints the app uses (signup, password + refresh-token
sign-in, user, logout, recover), the tables and views, the RPCs, and the Row Level Security rules (simplified).
PostgREST subset: select=*, eq/neq/gt/gte/lt/lte/like/ilike/in/is/cs (+ not.), and=(…)/or=(…), order, limit,
offset, on_conflict + Prefer: return=representation / resolution=merge-duplicates|ignore-duplicates.
Everything is lost when it stops. Options: --confirm (sign-ups must open the link printed here first).
Keep it in step with supabase/schema.sql and js/community/online.js.
"""
import base64
import json
import re
import secrets
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qsl, unquote, urlsplit

ANON_KEY = 'mock-anon-key'
CONFIRM = '--confirm' in sys.argv
LOCK = threading.RLock()


def now():
    return datetime.now(timezone.utc).isoformat()


def parse_time(v):
    if not isinstance(v, str) or not re.match(r'^\d{4}-\d{2}-\d{2}T', v):
        return None
    try:
        return datetime.fromisoformat(v.replace('Z', '+00:00'))
    except ValueError:
        return None


class Err(Exception):
    def __init__(self, status, message, code='P0001'):
        super().__init__(message)
        self.status, self.message, self.code = status, message, code


# ------------------------------------------------------------------------------------------- data

USERS = {}      # id → { id, email, password, confirmed, meta }
TOKENS = {}     # access token → (user id, expires at)
REFRESH = {}    # refresh token → user id
DB = {t: [] for t in [
    'profiles', 'progress', 'quizzes', 'ratings', 'comments', 'groups', 'group_members', 'group_messages',
    'group_quizzes', 'conversations', 'conversation_members', 'messages', 'reports', 'blocks']}
KEYS = {  # primary keys (for upserts)
    'profiles': ['id'], 'progress': ['user_id'], 'quizzes': ['id'], 'ratings': ['target', 'user_id'],
    'comments': ['id'], 'groups': ['id'], 'group_members': ['group_id', 'user_id'], 'group_messages': ['id'],
    'group_quizzes': ['group_id', 'quiz_id'], 'conversations': ['id'], 'conversation_members': ['conversation_id', 'user_id'],
    'messages': ['id'], 'reports': ['id'], 'blocks': ['blocker_id', 'blocked_id'],
}


def defaults(table, uid):
    d = {'created_at': now()}
    if 'id' in KEYS[table]:
        d['id'] = str(uuid.uuid4())
    me = {
        'quizzes': {'author_id': uid, 'description': '', 'visibility': 'public', 'plays': 0, 'mode': None, 'timer': None, 'credit': None, 'updated_at': now()},
        'ratings': {'user_id': uid}, 'comments': {'author_id': uid, 'parent_id': None, 'deleted': False, 'body': ''},
        'groups': {'owner_id': uid, 'emoji': '🌍', 'description': '', 'visibility': 'private', 'invite_code': secrets.token_hex(6)},
        'group_members': {'user_id': uid, 'role': 'member', 'joined_at': now(), 'last_read_at': now()},
        'group_messages': {'author_id': uid}, 'group_quizzes': {'shared_by': uid},
        'conversation_members': {'last_read_at': now()}, 'messages': {'author_id': uid},
        'reports': {'reporter_id': uid, 'note': '', 'status': 'open'}, 'blocks': {'blocker_id': uid},
        'progress': {'data': {}, 'updated_at': now()},
    }.get(table, {})
    d.update(me)
    return d


def rows(table):
    return DB[table]


def one(table, **eq):
    return next((r for r in DB[table] if all(r.get(k) == v for k, v in eq.items())), None)


def profile_row(uid):
    return one('profiles', id=uid)


# ------------------------------------------------------------------------------------------- RLS (mirrors schema.sql)

def is_member(gid, uid):
    return uid is not None and one('group_members', group_id=gid, user_id=uid) is not None


def is_owner(gid, uid):
    g = one('groups', id=gid)
    return g is not None and g['owner_id'] == uid


def in_conv(cid, uid):
    return uid is not None and one('conversation_members', conversation_id=cid, user_id=uid) is not None


def blocked_between(a, b):
    return any((r['blocker_id'] == a and r['blocked_id'] == b) or (r['blocker_id'] == b and r['blocked_id'] == a) for r in DB['blocks'])


def can_read_target(t, uid):
    if t.startswith('builtin:'):
        return True
    if t.startswith('quiz:'):
        q = one('quizzes', id=t[5:])
        return q is not None and can_read_quiz(q, uid)
    return False


def can_read_quiz(q, uid):
    return q['visibility'] != 'private' or q['author_id'] == uid or any(
        gq['quiz_id'] == q['id'] and is_member(gq['group_id'], uid) for gq in DB['group_quizzes'])


READ = {
    'profiles': lambda r, u: True,
    'progress': lambda r, u: r['user_id'] == u,
    'quizzes': lambda r, u: can_read_quiz(r, u),
    'ratings': lambda r, u: can_read_target(r['target'], u),
    'comments': lambda r, u: can_read_target(r['target'], u),
    'groups': lambda r, u: r['visibility'] == 'public' or is_member(r['id'], u),
    'group_members': lambda r, u: is_member(r['group_id'], u) or (one('groups', id=r['group_id']) or {}).get('visibility') == 'public',
    'group_messages': lambda r, u: is_member(r['group_id'], u),
    'group_quizzes': lambda r, u: is_member(r['group_id'], u),
    'conversations': lambda r, u: in_conv(r['id'], u),
    'conversation_members': lambda r, u: in_conv(r['conversation_id'], u),
    'messages': lambda r, u: in_conv(r['conversation_id'], u),
    'reports': lambda r, u: r['reporter_id'] == u,
    'blocks': lambda r, u: r['blocker_id'] == u,
}

INSERT = {
    'progress': lambda r, u: r['user_id'] == u,
    'quizzes': lambda r, u: r['author_id'] == u,
    'ratings': lambda r, u: r['user_id'] == u and can_read_target(r['target'], u),
    'comments': lambda r, u: r['author_id'] == u and not r['deleted'] and can_read_target(r['target'], u),
    'groups': lambda r, u: r['owner_id'] == u,
    'group_members': lambda r, u: r['user_id'] == u and r['role'] == 'member' and (one('groups', id=r['group_id']) or {}).get('visibility') == 'public',
    'group_messages': lambda r, u: r['author_id'] == u and is_member(r['group_id'], u),
    'group_quizzes': lambda r, u: r['shared_by'] == u and is_member(r['group_id'], u),
    'messages': lambda r, u: r['author_id'] == u and in_conv(r['conversation_id'], u) and not any(
        o['conversation_id'] == r['conversation_id'] and o['user_id'] != u and blocked_between(u, o['user_id']) for o in DB['conversation_members']),
    'reports': lambda r, u: r['reporter_id'] == u,
    'blocks': lambda r, u: r['blocker_id'] == u and r['blocked_id'] != u,
}

UPDATE = {
    'profiles': lambda r, u: r['id'] == u,
    'progress': lambda r, u: r['user_id'] == u,
    'quizzes': lambda r, u: r['author_id'] == u,
    'ratings': lambda r, u: r['user_id'] == u,
    'comments': lambda r, u: r['author_id'] == u,
    'groups': lambda r, u: r['owner_id'] == u,
    'group_members': lambda r, u: r['user_id'] == u,
    'conversation_members': lambda r, u: r['user_id'] == u,
}
GUARDED = {'quizzes': ['plays', 'author_id', 'created_at'], 'group_members': ['role', 'joined_at'], 'profiles': ['id'], 'progress': ['user_id']}

DELETE = {
    'quizzes': lambda r, u: r['author_id'] == u,
    'ratings': lambda r, u: r['user_id'] == u,
    'comments': lambda r, u: r['author_id'] == u,
    'groups': lambda r, u: r['owner_id'] == u,
    'group_members': lambda r, u: r['user_id'] == u or is_owner(r['group_id'], u),
    'group_messages': lambda r, u: r['author_id'] == u or is_owner(r['group_id'], u),
    'group_quizzes': lambda r, u: r['shared_by'] == u or is_owner(r['group_id'], u),
    'messages': lambda r, u: r['author_id'] == u,
    'blocks': lambda r, u: r['blocker_id'] == u,
}

# on delete cascade: table → [(child table, child column)]
CASCADE = {
    'profiles': [('progress', 'user_id'), ('quizzes', 'author_id'), ('ratings', 'user_id'), ('comments', 'author_id'),
                 ('groups', 'owner_id'), ('group_members', 'user_id'), ('group_messages', 'author_id'),
                 ('group_quizzes', 'shared_by'), ('conversation_members', 'user_id'), ('messages', 'author_id'),
                 ('reports', 'reporter_id'), ('blocks', 'blocker_id'), ('blocks', 'blocked_id')],
    'quizzes': [('group_quizzes', 'quiz_id')],
    'comments': [('comments', 'parent_id')],
    'groups': [('group_members', 'group_id'), ('group_messages', 'group_id'), ('group_quizzes', 'group_id')],
    'conversations': [('conversation_members', 'conversation_id'), ('messages', 'conversation_id')],
}


def remove(table, row):
    if row in DB[table]:
        DB[table].remove(row)
    if table == 'quizzes':  # trigger quizzes_drop_talk
        t = 'quiz:' + row['id']
        DB['comments'][:] = [c for c in DB['comments'] if c['target'] != t]
        DB['ratings'][:] = [r for r in DB['ratings'] if r['target'] != t]
    for child, col in CASCADE.get(table, []):
        key = 'id' if table != 'profiles' else 'id'
        for r in [r for r in DB[child] if r.get(col) == row[key]]:
            remove(child, r)


# ------------------------------------------------------------------------------------------- views

def view_quiz_feed(uid):
    out = []
    for q in DB['quizzes']:
        if not can_read_quiz(q, uid):
            continue
        p = profile_row(q['author_id']) or {}
        t = 'quiz:' + q['id']
        rs = [r['stars'] for r in DB['ratings'] if r['target'] == t]
        mine = next((r['stars'] for r in DB['ratings'] if r['target'] == t and r['user_id'] == uid), 0)
        out.append({**q, 'author_name': p.get('name'), 'author_avatar': p.get('avatar'), 'author_color': p.get('color'),
                    'rating_avg': round(sum(rs) / len(rs), 2) if rs else 0, 'rating_count': len(rs), 'rating_mine': mine,
                    'comment_count': sum(1 for c in DB['comments'] if c['target'] == t and not c['deleted'])})
    return out


def view_group_cards(uid):
    out = []
    for g in DB['groups']:
        if not READ['groups'](g, uid):
            continue
        me = one('group_members', group_id=g['id'], user_id=uid) if uid else None
        msgs = [m for m in DB['group_messages'] if m['group_id'] == g['id']]
        unread = sum(1 for m in msgs if me and m['author_id'] != uid and parse_time(m['created_at']) > parse_time(me['last_read_at']))
        out.append({**g, 'member_count': sum(1 for m in DB['group_members'] if m['group_id'] == g['id']),
                    'message_count': len(msgs), 'my_role': me['role'] if me else None, 'unread': unread,
                    'last_message_at': max((m['created_at'] for m in msgs), default=None)})
    return out


VIEWS = {'quiz_feed': view_quiz_feed, 'group_cards': view_group_cards}


# ------------------------------------------------------------------------------------------- RPCs

def rpc(name, a, uid):
    if name == 'record_play':
        q = one('quizzes', id=a.get('quiz'))
        if not q or q['visibility'] == 'private':
            return None
        q['plays'] += 1
        return q['plays']
    if name == 'comment_counts':
        out = {}
        for c in DB['comments']:
            if c['target'] in a.get('targets', []) and not c['deleted'] and can_read_target(c['target'], uid) and not one('blocks', blocker_id=uid, blocked_id=c['author_id']):
                out[c['target']] = out.get(c['target'], 0) + 1
        return [{'target': t, 'n': n} for t, n in out.items()]
    if name == 'rating_of':
        rs = [r for r in DB['ratings'] if r['target'] == a.get('t')]
        return {'avg': round(sum(r['stars'] for r in rs) / len(rs), 2) if rs else 0, 'count': len(rs),
                'mine': next((r['stars'] for r in rs if r['user_id'] == uid), 0)}
    if name == 'profile_stats':
        u = a.get('uid')
        return {'quizzes': sum(1 for q in DB['quizzes'] if q['author_id'] == u and (q['visibility'] == 'public' or u == uid)),
                'comments': sum(1 for c in DB['comments'] if c['author_id'] == u and not c['deleted']),
                'groups': sum(1 for m in DB['group_members'] if m['user_id'] == u and ((one('groups', id=m['group_id']) or {}).get('visibility') == 'public' or u == uid)),
                'posts': sum(1 for m in DB['group_messages'] if m['author_id'] == u and u == uid),
                'ratings': sum(1 for r in DB['ratings'] if r['user_id'] == u)}
    if name == 'join_group':
        if not uid:
            raise Err(401, 'sign in first', '42501')
        g = one('groups', invite_code=a['code']) if a.get('code') else next((g for g in DB['groups'] if g['id'] == a.get('gid') and g['visibility'] == 'public'), None)
        if not g:
            raise Err(400, 'That invite link does not work any more.', 'P0002')
        if not one('group_members', group_id=g['id'], user_id=uid):
            DB['group_members'].append({**defaults('group_members', uid), 'group_id': g['id']})
        return g['id']
    if name == 'leave_group':
        gid = a.get('gid')
        m = one('group_members', group_id=gid, user_id=uid)
        if m:
            DB['group_members'].remove(m)
        rest = sorted([m for m in DB['group_members'] if m['group_id'] == gid], key=lambda m: m['joined_at'])
        g = one('groups', id=gid)
        if not rest:
            if g:
                remove('groups', g)
            return True
        if g and g['owner_id'] == uid:
            g['owner_id'] = rest[0]['user_id']
            rest[0]['role'] = 'owner'
        return False
    if name == 'group_invite':
        g = one('groups', id=a.get('gid'))
        return g['invite_code'] if g and is_member(g['id'], uid) else None
    if name == 'group_roster':
        gid = a.get('gid')
        g = one('groups', id=gid)
        if not g or not (g['visibility'] == 'public' or is_member(gid, uid)):
            return []
        out = []
        for m in sorted([m for m in DB['group_members'] if m['group_id'] == gid], key=lambda m: m['joined_at']):
            p = profile_row(m['user_id'])
            out.append({'id': p['id'], 'name': p['name'], 'avatar': p['avatar'], 'color': p['color'], 'country': p.get('country'),
                        'summary': p['summary'] if p['show_progress'] else {}, 'role': m['role'], 'joined_at': m['joined_at']})
        return out
    if name == 'start_conversation':
        other = a.get('other')
        if not uid:
            raise Err(401, 'sign in first', '42501')
        if other == uid:
            raise Err(400, 'You cannot message yourself.')
        if blocked_between(uid, other):
            raise Err(400, 'You cannot message this player.')
        mine = {m['conversation_id'] for m in DB['conversation_members'] if m['user_id'] == uid}
        cid = next((m['conversation_id'] for m in DB['conversation_members'] if m['user_id'] == other and m['conversation_id'] in mine), None)
        if not cid:
            cid = str(uuid.uuid4())
            DB['conversations'].append({'id': cid, 'created_at': now()})
            for u in (uid, other):
                DB['conversation_members'].append({'conversation_id': cid, 'user_id': u, 'last_read_at': now()})
        return cid
    if name == 'my_conversations':
        out = []
        for me in [m for m in DB['conversation_members'] if m['user_id'] == uid]:
            cid = me['conversation_id']
            c = one('conversations', id=cid)
            o = next((m for m in DB['conversation_members'] if m['conversation_id'] == cid and m['user_id'] != uid), None)
            if not c or not o:
                continue
            p = profile_row(o['user_id'])
            msgs = sorted([m for m in DB['messages'] if m['conversation_id'] == cid], key=lambda m: m['created_at'])
            last = msgs[-1] if msgs else None
            out.append({'id': cid, 'created_at': c['created_at'],
                        'other': {'id': p['id'], 'name': p['name'], 'avatar': p['avatar'], 'color': p['color']},
                        'last': {k: last[k] for k in ('id', 'author_id', 'body', 'created_at')} if last else None,
                        'unread': sum(1 for m in msgs if m['author_id'] != uid and parse_time(m['created_at']) > parse_time(me['last_read_at'])),
                        'blocked': one('blocks', blocker_id=uid, blocked_id=p['id']) is not None,
                        'sort_at': last['created_at'] if last else c['created_at']})
        out.sort(key=lambda x: x['sort_at'], reverse=True)
        return out
    if name == 'unread_summary':
        msgs = 0
        for me in [m for m in DB['conversation_members'] if m['user_id'] == uid]:
            msgs += sum(1 for m in DB['messages'] if m['conversation_id'] == me['conversation_id'] and m['author_id'] != uid
                        and parse_time(m['created_at']) > parse_time(me['last_read_at']) and not one('blocks', blocker_id=uid, blocked_id=m['author_id']))
        grp = 0
        for me in [m for m in DB['group_members'] if m['user_id'] == uid]:
            grp += sum(1 for m in DB['group_messages'] if m['group_id'] == me['group_id'] and m['author_id'] != uid
                       and parse_time(m['created_at']) > parse_time(me['last_read_at']) and not one('blocks', blocker_id=uid, blocked_id=m['author_id']))
        return {'messages': msgs, 'groups': grp}
    if name == 'delete_my_account':
        if not uid:
            raise Err(401, 'sign in first', '42501')
        p = profile_row(uid)
        if p:
            remove('profiles', p)
        USERS.pop(uid, None)
        for t in [t for t, (u, _) in TOKENS.items() if u == uid]:
            TOKENS.pop(t, None)
        return True
    raise Err(404, f'Could not find the function public.{name}', 'PGRST202')


# ------------------------------------------------------------------------------------------- PostgREST filters

def split_top(s):
    """Split 'a,b(c,d),e' on commas outside parentheses and braces."""
    out, depth, cur = [], 0, ''
    for ch in s:
        if ch in '({':
            depth += 1
        elif ch in ')}':
            depth -= 1
        if ch == ',' and depth == 0:
            out.append(cur)
            cur = ''
        else:
            cur += ch
    if cur:
        out.append(cur)
    return out


def compare(a, b):
    ta, tb = parse_time(a), parse_time(b)
    if ta and tb:
        return (ta > tb) - (ta < tb)
    if isinstance(a, (int, float)) and not isinstance(a, bool):
        try:
            b = float(b)
        except (TypeError, ValueError):
            pass
    try:
        return (a > b) - (a < b)
    except TypeError:
        return (str(a) > str(b)) - (str(a) < str(b))


def like(value, pattern, ci):
    rx = '^' + re.escape(pattern).replace(r'\*', '.*').replace('%', '.*') + '$'
    return re.match(rx, str(value or ''), re.I if ci else 0) is not None


def test(row, col, expr):
    neg = expr.startswith('not.')
    if neg:
        expr = expr[4:]
    op, _, val = expr.partition('.')
    v = row.get(col)
    if op == 'eq':
        ok = str(v).lower() == val if isinstance(v, bool) else (v is not None and compare(v, val) == 0)
    elif op == 'neq':
        ok = v is not None and str(v) != val
    elif op in ('gt', 'gte', 'lt', 'lte'):
        if v is None:
            ok = False
        else:
            c = compare(v, val)
            ok = {'gt': c > 0, 'gte': c >= 0, 'lt': c < 0, 'lte': c <= 0}[op]
    elif op in ('like', 'ilike'):
        ok = like(v, val, op == 'ilike')
    elif op == 'in':
        items = [x.strip().strip('"') for x in split_top(val.strip('()'))]
        ok = v is not None and str(v) in items
    elif op == 'is':
        ok = (v is None) if val == 'null' else (v is (val == 'true'))
    elif op == 'cs':
        items = [x.strip().strip('"') for x in val.strip('{}').split(',') if x.strip()]
        ok = isinstance(v, list) and all(i in v for i in items)
    else:
        raise Err(400, f'unsupported operator {op}', 'PGRST100')
    return not ok if neg else ok


def logic(row, kind, body):
    parts = split_top(body.strip()[1:-1])
    results = []
    for p in parts:
        m = re.match(r'^(not\.)?(and|or)(\(.*\))$', p)
        if m:
            r = logic(row, m.group(2), m.group(3))
            results.append(not r if m.group(1) else r)
        else:
            col, _, expr = p.partition('.')
            results.append(test(row, col, expr))
    return all(results) if kind == 'and' else any(results)


def apply_filters(data, params):
    out = []
    for r in data:
        ok = True
        for k, v in params:
            if k in ('select', 'order', 'limit', 'offset', 'on_conflict', 'columns'):
                continue
            if k in ('and', 'or'):
                ok = logic(r, k, v)
            else:
                ok = test(r, k, v)
            if not ok:
                break
        if ok:
            out.append(r)
    return out


def apply_order(data, params):
    order = dict(params).get('order')
    if not order:
        return data
    for term in reversed(order.split(',')):
        bits = term.split('.')
        col, desc = bits[0], 'desc' in bits[1:]
        nullslast = 'nullslast' in bits[1:] or (not desc and 'nullsfirst' not in bits[1:])
        present = [r for r in data if r.get(col) is not None]
        nulls = [r for r in data if r.get(col) is None]
        present.sort(key=lambda r: (parse_time(r[col]) or r[col]) if not isinstance(r[col], (int, float)) else r[col], reverse=desc)
        data = present + nulls if nullslast else nulls + present
    return data


def project(rowset, params):
    sel = dict(params).get('select', '*')
    if sel == '*':
        return [dict(r) for r in rowset]
    cols = [c.strip() for c in sel.split(',')]
    return [{c: r.get(c) for c in cols} for r in rowset]


# ------------------------------------------------------------------------------------------- auth

def b64(d):
    return base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip('=')


def issue(user):
    exp = int(time.time()) + 3600
    token = f"{b64({'alg': 'none', 'typ': 'JWT'})}.{b64({'sub': user['id'], 'email': user['email'], 'exp': exp, 'role': 'authenticated'})}.{secrets.token_hex(8)}"
    refresh = secrets.token_hex(16)
    TOKENS[token] = (user['id'], exp)
    REFRESH[refresh] = user['id']
    return {'access_token': token, 'token_type': 'bearer', 'expires_in': 3600, 'expires_at': exp, 'refresh_token': refresh,
            'user': {'id': user['id'], 'email': user['email']}}


def uid_from(headers):
    auth = headers.get('Authorization', '')
    tok = auth[7:] if auth.startswith('Bearer ') else ''
    if not tok or tok == ANON_KEY:
        return None
    hit = TOKENS.get(tok)
    if not hit:
        raise Err(401, 'invalid JWT', 'PGRST301')
    if hit[1] < time.time():
        raise Err(401, 'JWT expired', 'PGRST303')
    return hit[0]


def auth(method, path, query, body, headers):
    if path == '/auth/v1/signup' and method == 'POST':
        email, pw = (body.get('email') or '').strip().lower(), body.get('password') or ''
        if not re.match(r'^[^@\s]+@[^@\s]+\.[^@\s]+$', email):
            raise Err(400, 'Unable to validate email address: invalid format')
        if len(pw) < 6:
            raise Err(422, 'Password should be at least 6 characters.')
        if any(u['email'] == email for u in USERS.values()):
            raise Err(422, 'User already registered')
        u = {'id': str(uuid.uuid4()), 'email': email, 'password': pw, 'confirmed': not CONFIRM, 'meta': body.get('data') or {}}
        USERS[u['id']] = u
        name = (u['meta'].get('name') or '').strip()[:30] or 'Explorer'
        DB['profiles'].append({'id': u['id'], 'name': name, 'avatar': '🧭', 'color': 'teal', 'bio': '', 'country': None,
                               'show_progress': True, 'summary': {}, 'created_at': now(), 'updated_at': now()})
        if CONFIRM:
            t = issue(u)
            print(f"[mock] confirm {email}: {query.get('redirect_to', 'http://localhost:8000/')}#access_token={t['access_token']}&refresh_token={t['refresh_token']}&expires_in=3600&type=signup", flush=True)
            return 200, {'id': u['id'], 'email': email}
        return 200, issue(u)
    if path == '/auth/v1/token' and method == 'POST':
        grant = query.get('grant_type')
        if grant == 'password':
            email = (body.get('email') or '').strip().lower()
            u = next((u for u in USERS.values() if u['email'] == email and u['password'] == body.get('password')), None)
            if not u:
                raise Err(400, 'Invalid login credentials')
            if not u['confirmed']:
                raise Err(400, 'Email not confirmed')
            return 200, issue(u)
        if grant == 'refresh_token':
            uid = REFRESH.pop(body.get('refresh_token'), None)
            if not uid or uid not in USERS:
                raise Err(400, 'Invalid Refresh Token: Refresh Token Not Found')
            return 200, issue(USERS[uid])
        raise Err(400, 'unsupported grant type')
    if path == '/auth/v1/user':
        uid = uid_from(headers)
        if not uid:
            raise Err(401, 'not authenticated')
        u = USERS[uid]
        if method == 'PUT':
            if body.get('password'):
                if len(body['password']) < 6:
                    raise Err(422, 'Password should be at least 6 characters.')
                if body['password'] == u['password']:
                    raise Err(422, 'New password should be different from the old password.')
                u['password'] = body['password']
        return 200, {'id': u['id'], 'email': u['email']}
    if path == '/auth/v1/logout' and method == 'POST':
        return 204, None
    if path == '/auth/v1/recover' and method == 'POST':
        email = (body.get('email') or '').strip().lower()
        u = next((u for u in USERS.values() if u['email'] == email), None)
        if u:
            t = issue(u)
            print(f"[mock] reset {email}: {query.get('redirect_to', 'http://localhost:8000/')}#access_token={t['access_token']}&refresh_token={t['refresh_token']}&expires_in=3600&type=recovery", flush=True)
        return 200, {}
    raise Err(404, 'not found')


# ------------------------------------------------------------------------------------------- REST

def rest(method, table, params, body, headers):
    uid = uid_from(headers)
    prefer = headers.get('Prefer', '')
    if table.startswith('rpc/'):
        return 200, rpc(table[4:], body or {}, uid)
    if table in VIEWS:
        if method != 'GET':
            raise Err(405, 'views are read-only')
        data = VIEWS[table](uid)
        data = apply_order(apply_filters(data, params), params)
    elif table in DB:
        if method == 'GET':
            data = [r for r in DB[table] if READ[table](r, uid)]
            data = apply_order(apply_filters(data, params), params)
        elif method == 'POST':
            return insert(table, body, uid, prefer, dict(params).get('on_conflict'))
        elif method == 'PATCH':
            targets = [r for r in apply_filters([r for r in DB[table] if READ[table](r, uid)], params) if UPDATE.get(table, lambda r, u: False)(r, uid)]
            for r in targets:
                for k, v in (body or {}).items():
                    if k not in GUARDED.get(table, []):
                        r[k] = v
                if 'updated_at' in r:
                    r['updated_at'] = now()
            return (200, project(targets, params)) if 'return=representation' in prefer else (204, None)
        elif method == 'DELETE':
            for r in [r for r in apply_filters([r for r in DB[table] if READ[table](r, uid)], params) if DELETE.get(table, lambda r, u: False)(r, uid)]:
                remove(table, r)
            return 204, None
        else:
            raise Err(405, 'method not allowed')
    else:
        raise Err(404, f'relation "public.{table}" does not exist', '42P01')
    p = dict(params)
    off, lim = int(p.get('offset', 0)), p.get('limit')
    data = data[off:off + int(lim)] if lim else data[off:]
    return 200, project(data, params)


def insert(table, body, uid, prefer, on_conflict):
    if uid is None:
        raise Err(401, 'new row violates row-level security policy (not signed in)', '42501')
    items = body if isinstance(body, list) else [body]
    out = []
    keys = on_conflict.split(',') if on_conflict else KEYS[table]
    for item in items:
        row = {**defaults(table, uid), **item}
        existing = next((r for r in DB[table] if all(r.get(k) == row.get(k) for k in keys)), None) if all(row.get(k) is not None for k in keys) else None
        if existing:
            if 'ignore-duplicates' in prefer:
                continue
            if 'merge-duplicates' not in prefer:
                raise Err(409, f'duplicate key value violates unique constraint "{table}_pkey"', '23505')
            if not UPDATE.get(table, lambda r, u: False)(existing, uid):
                raise Err(403, f'new row violates row-level security policy for table "{table}"', '42501')
            for k, v in item.items():
                if k not in GUARDED.get(table, []):
                    existing[k] = v
            if 'updated_at' in existing:
                existing['updated_at'] = now()
            out.append(existing)
            continue
        if not INSERT.get(table, lambda r, u: False)(row, uid):
            raise Err(403, f'new row violates row-level security policy for table "{table}"', '42501')
        if table == 'comments' and row.get('parent_id'):
            p = one('comments', id=row['parent_id'])
            if not p or p['target'] != row['target'] or p['parent_id']:
                raise Err(400, 'replies must point at a top-level comment on the same target')
        DB[table].append(row)
        if table == 'groups':  # trigger: the owner is a member
            DB['group_members'].append({**defaults('group_members', uid), 'group_id': row['id'], 'user_id': row['owner_id'], 'role': 'owner'})
        out.append(row)
    return (201, [dict(r) for r in out]) if 'return=representation' in prefer else (201, None)


# ------------------------------------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        if '--verbose' in sys.argv:
            sys.stderr.write('[mock] ' + fmt % args + '\n')

    def cors(self):
        self.send_header('Access-Control-Allow-Origin', self.headers.get('Origin') or '*')
        self.send_header('Access-Control-Allow-Headers', 'authorization, apikey, content-type, prefer, range, x-client-info')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS')
        self.send_header('Access-Control-Expose-Headers', 'content-range')

    def send(self, status, data):
        raw = b'' if data is None else json.dumps(data).encode()
        self.send_response(status)
        self.cors()
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def handle_any(self, method):
        url = urlsplit(self.path)
        params = parse_qsl(url.query, keep_blank_values=True)
        n = int(self.headers.get('Content-Length') or 0)
        body = json.loads(self.rfile.read(n) or b'null') if n else None
        if self.headers.get('apikey') != ANON_KEY:
            return self.send(401, {'message': 'Invalid API key'})
        try:
            with LOCK:
                if url.path.startswith('/auth/v1/'):
                    status, data = auth(method, url.path, dict(params), body or {}, self.headers)
                elif url.path.startswith('/rest/v1/'):
                    status, data = rest(method, unquote(url.path[len('/rest/v1/'):]), params, body, self.headers)
                else:
                    status, data = 404, {'message': 'not found'}
            self.send(status, data)
        except Err as e:
            if url.path.startswith('/auth/'):
                self.send(e.status, {'error': 'mock', 'msg': e.message, 'error_description': e.message})
            else:
                self.send(e.status, {'code': e.code, 'message': e.message, 'details': None, 'hint': None})

    def do_GET(self):
        self.handle_any('GET')

    def do_POST(self):
        self.handle_any('POST')

    def do_PATCH(self):
        self.handle_any('PATCH')

    def do_PUT(self):
        self.handle_any('PUT')

    def do_DELETE(self):
        self.handle_any('DELETE')


if __name__ == '__main__':
    port = int(next((a for a in sys.argv[1:] if a.isdigit()), 8771))
    print(f"[mock] Supabase stand-in on http://localhost:{port} (anon key: {ANON_KEY}){' · sign-ups need confirming' if CONFIRM else ''}")
    print(f"[mock] in the app's console: localStorage.setItem('orbis.dev.server', JSON.stringify({{url: 'http://localhost:{port}', key: '{ANON_KEY}'}}))", flush=True)
    ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
