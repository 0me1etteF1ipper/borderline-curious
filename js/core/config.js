/**
 * The community server (Supabase). While SUPABASE_URL is empty, Borderline Curious runs in local-only mode: no
 * accounts, and the community keeps its data on the device (js/community/backend.js LocalBackend).
 *
 * To connect: create a Supabase project, run supabase/schema.sql in its SQL editor, then paste the Project URL
 * and the anon public key here (Project Settings → API). The anon key is public by design: every table has Row
 * Level Security. Never put the service_role key in the website. docs/COMMUNITY.md has the full checklist.
 */
export const SUPABASE_URL = '';
export const SUPABASE_ANON_KEY = '';

/** Where sign-up confirmation and password-reset emails send people back to. */
export const SITE_URL = 'https://0me1ettef1ipper.github.io/borderline-curious/';

/**
 * Local testing only: on localhost, a server set in localStorage['orbis.dev.server'] = '{"url":…,"key":…}' wins
 * (tools/mock_supabase.py prints the line to paste). Ignored on the real site.
 */
function devServer() {
  try {
    if (!/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return null;
    const dev = JSON.parse(localStorage.getItem('orbis.dev.server') || 'null');
    return dev && dev.url && dev.key ? dev : null;
  } catch {
    return null;
  }
}

const dev = devServer();
export const SERVER = dev
  ? { url: dev.url.replace(/\/+$/, ''), key: dev.key, site: location.origin + location.pathname }
  : SUPABASE_URL && SUPABASE_ANON_KEY
    ? { url: SUPABASE_URL.replace(/\/+$/, ''), key: SUPABASE_ANON_KEY, site: SITE_URL }
    : null;
