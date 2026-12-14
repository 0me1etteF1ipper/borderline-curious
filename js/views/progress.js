/**
 * View: progress — your journey: stats, achievements (grouped by continent) and personal bests. (The activity
 * heatmap was removed at the user's request, 2026-12-15; store.activity is still counted.)
 * (No XP, levels, stars, day streak or "skills mastered": removed at the user's request.)
 * Export shape: mount(root, params, query) → { destroy() }
 */
import { h, fmt, pct, fmtTime } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { regionOf } from '../core/data.js';
import { getQuiz } from '../quiz/registry.js';
import { ACHIEVEMENTS, ACH_GROUPS, CONTINENTS, TIER_COLORS } from '../core/achievements.js';
import { account } from '../core/account.js';
import { getState, on } from '../core/store.js';

const plural = (n, w) => `${fmt(n)} ${w}${n === 1 ? '' : 's'}`;

export function mount(root) {
  let state = getState();
  let pending = null;
  const offs = [];

  const page = h('div.page.prog');
  const narrow = window.matchMedia('(max-width: 600px)');
  const groupOpen = new Map(); // achievement group key → open
  root.append(page);

  /* ---------------------------------------------------------------- header */
  function header() {
    const s = state.stats;
    const mastered = CONTINENTS.filter((c) => state.achievements[`master-${c.key}`]).length;
    const acc = s.answered ? pct(s.correct, s.answered) : null;
    const unlocked = Object.keys(state.achievements).filter((id) => ACHIEVEMENTS.some((a) => a.id === id)).length;
    const name = (state.settings.name || '').trim();
    const since = state.createdAt ? new Date(state.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : null;

    const tile = (ic, label, value, sub, cls = '') =>
      h('div.prog-tile' + (cls ? '.' + cls : ''),
        h('span.prog-tile-icon', icon(ic, { size: 18 })),
        h('div', h('div.prog-tile-val', value), h('div.prog-tile-lab', label), sub ? h('div.prog-tile-sub', sub) : null));

    return h('section.card.prog-hero',
      h('div.prog-hero-top',
        h('div.prog-hero-main',
          h('div.prog-kicker', name ? `${name}'s journey` : 'Your journey'),
          h('h1.prog-title', s.answered ? `${plural(s.answered, 'answer')} and counting` : 'Your map starts here'),
          h('div.prog-hero-sub.muted', s.quizzes
            ? `${fmt(s.quizzes)} ${s.quizzes === 1 ? 'quiz' : 'quizzes'} played${since ? ` since ${since}` : ''}. Finish every mode in a continent to master it.`
            : 'Play any quiz and your activity, achievements and best scores will show up here.'))),
      h('div.prog-tiles',
        tile('globe', 'Continents mastered', `${mastered}/${CONTINENTS.length}`, null, mastered ? 'is-hot' : ''),
        tile('play', 'Quizzes played', fmt(s.quizzes), s.perfect ? `${fmt(s.perfect)} perfect` : null),
        tile('target', 'Accuracy', acc == null ? '—' : acc + '%', s.answered ? `${fmt(s.correct)} of ${fmt(s.answered)} answers` : 'Answer to start'),
        tile('trophy', 'Achievements', `${unlocked}/${ACHIEVEMENTS.length}`, null)));
  }

  /* ---------------------------------------------------------------- account nudge (accounts on, signed out) */
  function accountNudge() {
    if (!account.available || account.signedIn) return null;
    return h('section.card.prog-account',
      h('span.prog-tile-icon', icon('refresh', { size: 18 })),
      h('div', h('b', 'Keep your progress safe'), h('p.small.muted', 'Sign in and your achievements and personal bests follow you to every device.')),
      h('a.btn.btn-primary.btn-sm', { href: '#/account' }, 'Sign in'));
  }

  /* ---------------------------------------------------------------- achievements (by continent) */
  function achievements() {
    const got = state.achievements;
    const n = ACHIEVEMENTS.filter((a) => got[a.id]).length;
    const medal = (a) => {
      const on = !!got[a.id];
      const color = TIER_COLORS[a.tier] || TIER_COLORS.bronze;
      return h('div.prog-medal' + (on ? '.is-on' : '.is-locked') + (a.tier === 'godlike' ? '.is-godlike' : ''), { style: `--tier:${color}`, title: `${a.title}: ${a.desc}` },
        h('div.prog-medal-disc', icon(on ? a.icon : 'lock', { size: 22 })),
        h('div.prog-medal-txt',
          h('b', a.short || a.title),
          h('span', on ? new Date(got[a.id]).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : a.desc),
          h('em.prog-tier', a.tier)));
    };
    // Each group folds open/closed: all open on wide screens, folded on phones (75 medals in one column is a lot).
    // The choice survives re-renders while the page is open.
    const groups = ACH_GROUPS.map((g) => {
      const items = ACHIEVEMENTS.filter((a) => a.group === g.key);
      const done = items.filter((a) => got[a.id]).length;
      if (!groupOpen.has(g.key)) groupOpen.set(g.key, !narrow.matches);
      return h('details.prog-ach-group', { open: groupOpen.get(g.key), ontoggle: (e) => groupOpen.set(g.key, e.currentTarget.open) },
        h('summary.prog-ach-group-head',
          h('h3', g.label),
          h('span.muted', `${done} / ${items.length}`),
          h('div.progress.prog-ach-bar', h('i', { style: `width:${items.length ? (done / items.length) * 100 : 0}%` })),
          icon('chevron-down', { size: 18 })),
        h('div.prog-ach-grid', items.map(medal)));
    });
    return h('section.card.prog-ach',
      h('div.prog-head', h('h2', 'Achievements'), h('span.muted', `${n} of ${ACHIEVEMENTS.length} unlocked`)),
      h('p.prog-ach-rule', 'To finish a mode in a continent, play all of it (Length: All) and get every answer right in one run. Mystery Country just needs solving.'),
      groups);
  }

  /* ---------------------------------------------------------------- personal bests */
  function bests() {
    const rows = Object.entries(state.bests || {}).map(([k, v]) => {
      const [qid, region, mode] = k.split('|');
      return { qid, region, mode, v, q: getQuiz(qid) };
    }).filter((r) => r.q).sort((a, b) => (b.v.pct || 0) - (a.v.pct || 0) || (b.v.at || 0) - (a.v.at || 0));
    const regionCell = (r) => {
      if (r.region.startsWith('list:')) return r.region.startsWith('list:custom:') ? 'Your quiz' : 'Community list';
      return r.q.regions ? regionOf(r.region).label : '—';
    };
    const body = rows.length
      ? h('div.prog-table-wrap', h('table.prog-table',
        h('thead', h('tr', ['Quiz', 'Region', 'Score', 'Time'].map((t, i) => h('th' + (i > 1 ? '.num' : ''), t)))),
        h('tbody', rows.map((r) => h('tr',
          h('td', h('span.prog-q', h('span.prog-q-ic.hue-' + (r.q.hue || 'teal'), icon(r.q.icon, { size: 15 })), h('span', r.q.title, r.mode ? h('small', r.mode) : null))),
          h('td', regionCell(r)),
          h('td.num', scoreText(r.v)),
          h('td.num', r.v.timeMs ? fmtTime(r.v.timeMs) : '—'))))))
      : h('div.prog-empty', icon('trophy', { size: 22 }), h('p', 'Finish a quiz and your best run lands here.'),
        h('a.btn.btn-sm.btn-primary', { href: '#/' }, 'Pick a quiz'));
    return h('section.card.prog-bests', h('div.prog-head', h('h2', 'Personal bests'), rows.length ? h('span.muted', plural(rows.length, 'record')) : null), body);
  }
  function scoreText(v) {
    const base = `${fmt(v.score)}/${fmt(v.total)} · ${Math.round((v.pct || 0) * 100)}%`;
    const m = v.metric;
    if (!m || m.value == null) return base;
    const metric = `${fmt(m.value)} ${m.label.toLowerCase()}`;
    return v.total > 1 ? `${base} · ${metric}` : metric;
  }

  /* ---------------------------------------------------------------- assemble */
  function render() {
    state = getState();
    page.replaceChildren(...[header(), accountNudge(), achievements(), bests()].filter(Boolean));
  }
  render();
  // Any store change while this page is open (reset, theme, name) → re-render, batched.
  offs.push(on('change', () => {
    clearTimeout(pending);
    pending = setTimeout(render, 80);
  }));

  return {
    destroy() {
      clearTimeout(pending);
      offs.forEach((f) => f());
    },
  };
}
