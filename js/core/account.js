/**
 * Accounts: email + password sign-in on the community server (Supabase Auth, plain fetch: no library).
 *
 *   import { account } from './account.js';
 *   account.available          false in local-only mode (no server configured in js/core/config.js)
 *   account.user               { id, email } | null
 *   account.on('change', fn)   signed in / out / refreshed (also from another tab) → unsubscribe fn
 *   await account.signUp({ email, password, name })  → { confirm: true } when the email must be confirmed first
 *   await account.signIn({ email, password })
 *   await account.signOut()
 *   await account.sendPasswordReset(email)           → email with a link back to the site (#/account, reset form)
 *   await account.updatePassword(password)
 *   await account.deleteAccount()
 *   await account.rest('quizzes?select=*', { method, body, prefer })  authenticated REST call (PostgREST)
 *   await account.rpc('name', args)
 *
 * The session (access + refresh token) is kept in localStorage 'orbis.session.v1' and refreshed shortly before it
 * expires. Email links come back as '#access_token=…&type=signup|recovery'; consumeRedirect() turns them into a
 * session before the router starts (main.js). Errors are AccountError with a friendly message and a `code`:
 * 'invalid' | 'auth' | 'forbidden' | 'not-found' | 'offline' | 'rate' | 'server'.
 */
import { SERVER } from './config.js';

const KEY = 'orbis.session.v1';
const listeners = new Set();
let session = load();
let refreshing = null;

export class AccountError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = 'AccountError';
    this.code = code;
    this.status = status;
  }
}

function load() {
  if (!SERVER) return null;
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    return s && s.access_token && s.refresh_token && s.user?.id ? s : null;
  } catch {
    return null;
  }
}

function store(s) {
  session = s;
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode: the session lasts for this page only */
  }
  emit();
}

function emit() {
  for (const fn of listeners) {
    try {
      fn(account.user);
    } catch (e) {
      console.error('[account] listener failed', e);
    }
  }
}

/** Session from a token response ({ access_token, refresh_token, expires_in|expires_at, user }). */
function fromTokens(t) {
  const expiresAt = t.expires_at ? Number(t.expires_at) : Math.floor(Date.now() / 1000) + Number(t.expires_in || 3600);
  return {
    access_token: t.access_token,
    refresh_token: t.refresh_token,
    expires_at: expiresAt,
    user: { id: t.user?.id, email: t.user?.email || '' },
  };
}

/* ------------------------------------------------------------------ HTTP */

const FRIENDLY = [
  [/invalid login credentials/i, 'invalid', 'That email and password don’t match. Check them, or reset your password.'],
  [/already (been )?registered|already exists/i, 'invalid', 'There’s already an account with that email. Sign in instead.'],
  [/email not confirmed/i, 'auth', 'Confirm your email first: open the link we sent you.'],
  [/password.*(at least|short|weak)|weak.*password/i, 'invalid', 'Pick a longer password: at least 8 characters.'],
  [/unable to validate email|invalid.*email|email.*invalid/i, 'invalid', 'That doesn’t look like an email address.'],
  [/rate limit|too many|security purposes/i, 'rate', 'Too many tries. Wait a minute, then try again.'],
  [/jwt expired|invalid jwt|not authenticated|sign in first/i, 'auth', 'Your sign-in expired. Please sign in again.'],
  [/row-level security|permission denied|violates row/i, 'forbidden', 'You can’t do that here.'],
  [/new password should be different/i, 'invalid', 'That’s your current password. Pick a new one.'],
];

function friendly(message, status) {
  for (const [re, code, text] of FRIENDLY) if (re.test(message)) return new AccountError(code, text, status);
  if (status === 401) return new AccountError('auth', 'Please sign in again.', status);
  if (status === 403) return new AccountError('forbidden', 'You can’t do that here.', status);
  if (status === 404) return new AccountError('not-found', 'That no longer exists.', status);
  if (status === 429) return new AccountError('rate', 'Too many tries. Wait a minute, then try again.', status);
  if (status >= 500) return new AccountError('server', 'The server had a problem. Try again in a moment.', status);
  return new AccountError(status >= 400 && status < 500 ? 'invalid' : 'server', message || 'Something went wrong.', status);
}

async function http(path, { method = 'GET', body, headers = {}, token = null, prefer = null } = {}) {
  if (!SERVER) throw new AccountError('offline', 'Accounts are not switched on yet.');
  const h = { apikey: SERVER.key, Authorization: `Bearer ${token || SERVER.key}`, ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (prefer) h.Prefer = prefer;
  let res;
  try {
    res = await fetch(SERVER.url + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new AccountError('offline', 'You seem to be offline. Check your connection and try again.');
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const msg = (data && (data.msg || data.message || data.error_description || data.error)) || res.statusText;
    const err = friendly(String(msg), res.status);
    err.raw = data;
    throw err;
  }
  return data;
}

/** A valid access token, refreshing it when it is about to expire. Null when signed out. */
async function freshToken(force = false) {
  if (!session) return null;
  if (!force && session.expires_at - 60 > Date.now() / 1000) return session.access_token;
  if (!refreshing) {
    const rt = session.refresh_token;
    refreshing = http('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: rt } })
      .then((t) => {
        store(fromTokens(t));
        return session.access_token;
      })
      .catch((e) => {
        // A refresh token that the server rejects means the session is over (signed out elsewhere, account deleted).
        if (e.code !== 'offline' && e.code !== 'server' && session?.refresh_token === rt) store(null);
        throw e;
      })
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

/* ------------------------------------------------------------------ public API */

export const account = {
  get available() {
    return !!SERVER;
  },
  get user() {
    return session ? { ...session.user } : null;
  },
  get signedIn() {
    return !!session;
  },
  on(evt, fn) {
    if (evt !== 'change') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  async signUp({ email, password, name }) {
    const t = await http('/auth/v1/signup', { method: 'POST', body: { email: String(email).trim(), password, data: { name } } });
    // With "Confirm email" on (Supabase's default), there is no session until the link in the email is opened.
    if (t && t.access_token) {
      store(fromTokens(t));
      return { confirm: false };
    }
    return { confirm: true };
  },

  async signIn({ email, password }) {
    const t = await http('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: String(email).trim(), password } });
    store(fromTokens(t));
    return account.user;
  },

  async signOut() {
    const token = session?.access_token;
    store(null);
    if (token) await http('/auth/v1/logout', { method: 'POST', token }).catch(() => {});
  },

  async sendPasswordReset(email) {
    const redirect = encodeURIComponent(SERVER.site);
    await http(`/auth/v1/recover?redirect_to=${redirect}`, { method: 'POST', body: { email: String(email).trim() } });
    return true;
  },

  async updatePassword(password) {
    const token = await freshToken();
    if (!token) throw new AccountError('auth', 'Please sign in again.');
    await http('/auth/v1/user', { method: 'PUT', body: { password }, token });
    return true;
  },

  async deleteAccount() {
    await account.rpc('delete_my_account', {});
    store(null);
    return true;
  },

  /** Authenticated PostgREST call: path after /rest/v1/ (e.g. 'quizzes?select=*&id=eq.1'). */
  async rest(path, { method = 'GET', body, prefer = null, headers = {} } = {}) {
    const call = async (force) => http(`/rest/v1/${path}`, { method, body, prefer, headers, token: await freshToken(force) });
    try {
      return await call(false);
    } catch (e) {
      // An access token can expire between the check and the request (or the clock is off): refresh once, retry.
      if (e.status === 401 && session) return call(true);
      throw e;
    }
  },

  rpc(name, args = {}) {
    return account.rest(`rpc/${name}`, { method: 'POST', body: args });
  },

  /**
   * At boot, before the router: turn an email link ('#access_token=…&type=signup|recovery|magiclink') into a
   * session. Returns { type } (and puts '#/account' in the address bar) or null when the URL isn't one.
   */
  consumeRedirect() {
    const hash = location.hash.replace(/^#/, '');
    if (!/(^|&)(access_token|error_description|error)=/.test(hash)) return null;
    const p = new URLSearchParams(hash);
    const type = p.get('type') || 'signin';
    const error = p.get('error_description') || p.get('error');
    if (!error && p.get('access_token') && SERVER) {
      store(fromTokens({
        access_token: p.get('access_token'), refresh_token: p.get('refresh_token'),
        expires_in: p.get('expires_in'), expires_at: p.get('expires_at'), user: { id: userIdFrom(p.get('access_token')) },
      }));
      // The email address comes from the server (the token only says who you are).
      http('/auth/v1/user', { token: session.access_token })
        .then((u) => session && store({ ...session, user: { id: u.id, email: u.email || '' } }))
        .catch(() => {});
    }
    history.replaceState(null, '', `${location.pathname}${location.search}#/account${type === 'recovery' && !error ? '?reset=1' : ''}`);
    return { type, error: error ? error.replace(/\+/g, ' ') : null };
  },
};

/** The user id inside an access token (JWT 'sub'), without verifying it: the server does that on every request. */
function userIdFrom(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(part + '='.repeat((4 - (part.length % 4)) % 4))).sub || null;
  } catch {
    return null;
  }
}

// Signed in or out in another tab.
window.addEventListener('storage', (e) => {
  if (e.key !== KEY) return;
  session = load();
  emit();
});
