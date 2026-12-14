/**
 * View: progress — your journey: stats, daily activity, achievements (grouped by continent) and personal bests.
 * (No XP, levels, stars, day streak or "skills mastered": removed at the user's request.)
 * Export shape: mount(root, params, query) → { destroy() }
 */
import { h, fmt, pct, fmtTime } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { regionOf } from '../core/data.js';
import { getQuiz } from '../quiz/registry.js';
import { ACHIEVEMENTS, ACH_GROUPS, CONTINENTS, TIER_COLORS } from '../core/achievements.js';
import { todayKey } from '../core/rng.js';
import { getState, on } from '../core/store.js';

const WEEKS = 52; // a full year, GitHub-style
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const plural = (n, w) => `${fmt(n)} ${w}${n === 1 ? '' : 's'}`;
const dateLabel = (d) => d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const keyOf = (d) => todayKey(d);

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

  /* ---------------------------------------------------------------- activity heatmap (answers per day) */
  function heatmap() {
    const days = state.activity || {};
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const mondayOffset = (today.getDay() + 6) % 7; // Mon=0
    const start = new Date(today);
    start.setDate(start.getDate() - mondayOffset - (WEEKS - 1) * 7);
    const level = (n) => (n <= 0 ? 0 : n < 10 ? 1 : n < 30 ? 2 : n < 60 ? 3 : 4);
    const grid = h('div.prog-heat-grid', { role: 'img', 'aria-label': 'Answers per day over the last year' });
    const months = h('div.prog-heat-months');
    let activeDays = 0, total = 0, lastMonth = -1;
    for (let w = 0; w < WEEKS; w++) {
      const first = new Date(start);
      first.setDate(first.getDate() + w * 7);
      if (first.getMonth() !== lastMonth && (w === 0 || first.getDate() <= 7)) {
        months.append(h('span', { style: `grid-column:${w + 1}` }, MONTHS[first.getMonth()]));
        lastMonth = first.getMonth();
      }
      for (let d = 0; d < 7; d++) {
        const day = new Date(start);
        day.setDate(day.getDate() + w * 7 + d);
        if (day > today) { grid.append(h('i.prog-cell.is-future')); continue; }
        const n = days[keyOf(day)] || 0;
        if (n) { activeDays++; total += n; }
        grid.append(h('i.prog-cell.lv' + level(n) + (keyOf(day) === keyOf(today) ? '.is-today' : ''),
          { title: `${dateLabel(day)}: ${n ? plural(n, 'answer') : 'no activity'}` }));
      }
    }
    const legend = h('div.prog-heat-legend', h('span', 'Less'),
      [0, 1, 2, 3, 4].map((l) => h('i.prog-cell.lv' + l)), h('span', 'More'));
    return h('section.card.prog-heat',
      h('div.prog-head', h('h2', 'Activity'),
        h('span.muted', activeDays ? `${plural(activeDays, 'active day')} · ${plural(total, 'answer')} in the last year` : 'The last 12 months')),
      h('div.prog-heat-scroll', h('div.prog-heat-wrap',
        h('div.prog-heat-days', h('span', 'Mon'), h('span', 'Wed'), h('span', 'Fri')),
        h('div', months, grid))),
      activeDays ? null : h('p.prog-note', 'Every day you play lights up a square. Your first one is waiting.'),
      legend);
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
    page.replaceChildren(header(), heatmap(), achievements(), bests());
    // On narrow screens show the newest weeks (today) rather than the oldest.
    const sc = page.querySelector('.prog-heat-scroll');
    if (sc) sc.scrollLeft = sc.scrollWidth;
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
