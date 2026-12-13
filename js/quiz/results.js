/**
 * Results screen shared by every quiz.
 *   showResults(root, payload, { onRetry, onPractice(ids), onHome })
 * payload = what QuizSession.finish() passes to onFinish:
 *   { result, summary, missed: [ids], mapStates: {id: state}|null,
 *     details: [{ id, correct, given, expected, prompt }]|null, title }
 * (No XP, levels or stars: removed at the user's request.)
 */
import { h, fmtTime, pct } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo, regionOf, flagUrl, countriesIn, mapOptionsForRegion } from '../core/data.js';
import { confetti, countUp } from '../core/fx.js';
import { TIER_COLORS } from '../core/achievements.js';
import { WorldMap } from '../map/worldmap.js';
import { MODE_LABELS, FEATURES } from './registry.js';
import { navigate } from '../core/router.js';

export function showResults(root, payload, { quiz, onRetry, onPractice, onHome }) {
  const { result, summary, missed = [], mapStates, details, title } = payload;
  const p = pct(result.score, result.total);
  const region = regionOf(result.region);
  const customId = String(result.region).startsWith('list:custom:') ? String(result.region).slice('list:custom:'.length) : null;
  let reviewMap = null;

  // ---------- hero
  const ring = scoreRing(p);
  const metric = result.metric
    ? h('div.chip.chip-strong', icon('target', { size: 14 }), `${result.metric.label}: ${result.metric.value}`)
    : null;
  let pbLine = null;
  if (summary.newBest) pbLine = h('div.pb-line.is-new', icon('trophy', { size: 16 }), 'New personal best!');
  else if (summary.firstTime) pbLine = h('div.pb-line', icon('sparkles', { size: 16 }), 'First attempt recorded. Now beat it!');
  else if (summary.prev) pbLine = h('div.pb-line', icon('trophy', { size: 16 }), `Personal best: ${summary.prev.score}/${summary.prev.total}${summary.prev.timeMs ? ' in ' + fmtTime(summary.prev.timeMs) : ''}`);

  const headline = result.gaveUp ? 'Good effort. Here is what you missed.' : p === 100 ? 'Flawless!' : p >= 80 ? 'Excellent work!' : p >= 50 ? 'Nice progress!' : 'Every expert started here.';
  const scoreBig = h('span', '0');
  const hero = h('section.card.results-hero',
    h('div.results-head',
      h(`div.hud-icon.hue-${quiz.hue}`, icon(quiz.icon, { size: 22 })),
      h('div', h('div.results-title', title || quiz.title), h('div.muted.small', [quiz.regions && !String(result.region).startsWith('list:') ? region.label : null, quiz.modeLabel || MODE_LABELS[result.mode]].filter(Boolean).join(' · ')))),
    h('div.results-main',
      ring.el,
      h('div.results-score',
        h('div.results-headline', headline),
        h('div.score-big', scoreBig, h('span.score-of', ` / ${result.total}`)),
        h('div.row.gap-2.wrap',
          h('div.chip', icon('clock', { size: 14 }), fmtTime(result.timeMs)),
          result.maxCombo > 1 ? h('div.chip', icon('flame', { size: 14 }), `Best run: ${result.maxCombo} in a row`) : null,
          metric),
        pbLine)),
    h('div.results-actions',
      h('button.btn.btn-primary.btn-lg', { type: 'button', onclick: onRetry, autofocus: true }, icon('refresh'), 'Play again'),
      missed.length && onPractice ? h('button.btn.btn-secondary.btn-lg', { type: 'button', onclick: () => onPractice(missed) }, icon('graduation-cap'), `Practice missed (${missed.length})`) : null,
      h('button.btn.btn-ghost.btn-lg', { type: 'button', onclick: onHome }, icon('home'), 'Home'),
      // User-made quizzes link back to their page; built-in quizzes to their discussion thread.
      customId
        ? h('a.btn.btn-ghost.btn-lg', { href: `#/quiz/${customId}` }, icon('book-open'), 'Quiz page')
        : !String(result.region).startsWith('list:') ? h('a.btn.btn-ghost.btn-lg', { href: `#/quiz/builtin:${quiz.id}` }, icon('users'), 'Discuss') : null));

  const achCard = summary.unlocked && summary.unlocked.length
    ? h('section.card.ach-card',
        h('div.card-kicker', icon('award', { size: 14 }), 'Achievements unlocked'),
        summary.unlocked.map((a) => h('div.ach-row',
          h('div.ach-medal', { style: { '--tier': TIER_COLORS[a.tier] || '#fdd663' } }, icon(a.icon, { size: 20 })),
          h('div', h('div.ach-title', a.title), h('div.small.muted', a.desc)))))
    : null;

  // ---------- review map + missed
  let reviewCard = null;
  if (mapStates) {
    const mapBox = h('div.results-map');
    reviewCard = h('section.card.review-card',
      h('div.card-kicker', icon('map', { size: 14 }), 'Review the map'),
      h('p.small.muted', 'Tap or hover a country to see its name. Red ones are the ones you missed.'),
      mapBox,
      h('div.legend',
        h('span.legend-item', h('i.sw.sw-correct'), 'Found'),
        h('span.legend-item', h('i.sw.sw-missed'), 'Missed')));
    setTimeout(() => {
      if (!mapBox.isConnected) return;
      reviewMap = new WorldMap(mapBox, {
        ...mapOptionsForRegion(result.region),
        interactive: true, tooltipAll: true,
        tooltip: (c) => c.name,
        onClick: FEATURES.atlas ? (c) => navigate(`#/atlas/${c.id}`) : null,
      });
      if (result.region !== 'world') reviewMap.setInPlay(countriesIn(result.region).map((c) => c.id));
      reviewMap.setStates(mapStates);
      reviewMap.focusRegion(result.region, { duration: 0 });
    }, 0);
  }

  let missedCard = null;
  if (missed.length) {
    const byId = new Map((details || []).map((d) => [d.id, d]));
    missedCard = h('section.card.missed-card',
      h('div.card-kicker', icon('lightbulb', { size: 14 }), `To learn (${missed.length})`),
      h('div.missed-grid', missed.map((id) => {
        const c = geo.byId.get(id);
        if (!c) return null;
        const d = byId.get(id);
        const chip = h(FEATURES.atlas ? 'a.missed-chip' : 'span.missed-chip', FEATURES.atlas ? { href: `#/atlas/${id}`, title: `Open ${c.name} in the Atlas` } : { title: `${c.name}, capital ${c.capital}` },
          h('img.flag-sm', { src: flagUrl(c), alt: '', loading: 'lazy' }),
          h('span.missed-name', c.name),
          d && d.expected && d.expected !== c.name ? h('span.missed-extra', d.expected) : null,
          d && d.given ? h('span.missed-given', `you: ${d.given}`) : null);
        chip.addEventListener('mouseenter', () => {
          if (!reviewMap) return;
          reviewMap.pulse(id);
          reviewMap.setState(id, 'target');
        });
        chip.addEventListener('mouseleave', () => reviewMap && reviewMap.setState(id, mapStates?.[id] || null));
        return chip;
      })));
  }

  root.replaceChildren(h('div.page.results',
    hero,
    achCard,
    reviewCard,
    missedCard));

  // ---------- animation (setTimeout, not rAF: must also start in throttled/background windows)
  setTimeout(() => {
    ring.animate();
    countUp(scoreBig, 0, result.score, { duration: 900 });
    if (p >= 80 || summary.newBest) setTimeout(() => confetti(), 250);
  }, 30);

  return {
    destroy() {
      reviewMap && reviewMap.destroy();
    },
  };
}

function scoreRing(percent) {
  const R = 54;
  const C = 2 * Math.PI * R;
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = document.createElementNS(NS, 'svg');
  svgEl.setAttribute('viewBox', '0 0 140 140');
  svgEl.setAttribute('class', 'score-ring-svg');
  svgEl.innerHTML = `
    <defs><linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="var(--accent)"/><stop offset=".55" stop-color="var(--info)"/><stop offset="1" stop-color="var(--accent-2)"/>
    </linearGradient></defs>
    <circle cx="70" cy="70" r="${R}" class="ring-track"/>
    <circle cx="70" cy="70" r="${R}" class="ring-fill" stroke="url(#ringGrad)" stroke-dasharray="${C}" stroke-dashoffset="${C}" transform="rotate(-90 70 70)"/>`;
  const label = h('div.score-ring-label', h('span.ring-pct', '0'), h('span.ring-unit', '%'));
  const el = h('div.score-ring', svgEl, label);
  return {
    el,
    animate() {
      const fill = svgEl.querySelector('.ring-fill');
      fill.style.strokeDashoffset = String(C * (1 - percent / 100));
      countUp(label.querySelector('.ring-pct'), 0, percent, { duration: 1100 });
    },
  };
}
