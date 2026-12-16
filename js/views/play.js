/**
 * #/play/:id?region=&mode=&n=&timed=&ids=&skill=&seed=
 * Builds the quiz config, creates the QuizSession + engine, and swaps in the results screen on finish.
 */
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { getQuiz, loadEngine, isPlayable } from '../quiz/registry.js';
import { QuizSession } from '../quiz/session.js';
import { showResults } from '../quiz/results.js';
import { navigate } from '../core/router.js';
import * as store from '../core/store.js';
import { countriesIn, geo } from '../core/data.js';
import { newSeed } from '../core/rng.js';

/**
 * config = { region, mode, count (number|'all'), ids (explicit country ids|null), timed, timeLimit (s|null),
 *            skill, seed, variant }
 */
export function buildConfig(quiz, query = {}) {
  const region = quiz.regions ? query.region || store.setting('region') || 'world' : 'world';
  const pref = store.setting('answerMode');
  const mode = quiz.modes.includes(query.mode) ? query.mode : quiz.modes.includes(pref) ? pref : quiz.modes[0];
  const count = query.n === 'all' ? 'all' : query.n ? Number(query.n) : quiz.lengths ? quiz.lengths[0] : 'all';
  const ids = query.ids ? query.ids.split(',').filter((id) => geo.byId.has(id)) : null;
  // Quizzes without a built-in timer can still be timed by their link (user-made quizzes: &timed=1&time=<seconds>).
  const customTimer = query.timed === '1' && Number(query.time) > 0;
  const timed = quiz.timer ? (query.timed != null ? query.timed !== '0' : quiz.timer.default) : customTimer;
  const timeLimit = timed ? Number(query.time) || quiz.timer.seconds(countriesIn(region).length, region) : null;
  return {
    region, mode, count, ids, timed, timeLimit,
    skill: query.skill || quiz.skill || null,
    seed: Number(query.seed) || newSeed(),
    variant: quiz.variant || null,
    list: query.list || (query.cq ? `custom:${query.cq}` : null), // bests key: community list or user-made quiz
    title: query.title || null, // shown in the HUD/results (user-made quizzes)
  };
}

export async function mountPlay(root, { id }, query) {
  const quiz = getQuiz(id);
  if (!quiz) {
    navigate('#/');
    return null;
  }
  if (!isPlayable(id)) {
    root.replaceChildren(h('div.page', h('div.empty-state',
      h(`div.hud-icon.hue-${quiz.hue}`, icon(quiz.icon, { size: 22 })),
      h('h2', `${quiz.title} is coming soon`),
      h('p.muted', `${quiz.tagline} This mode is still being built.`),
      h('a.btn.btn-primary', { href: '#/' }, icon('home', { size: 16 }), 'Back to quizzes'))));
    return null;
  }
  let ctl = null;
  let session = null;
  let resultsCtl = null;
  let alive = true;

  const cleanup = () => {
    try {
      ctl && ctl.destroy && ctl.destroy();
    } catch (e) {
      console.error('[play] engine destroy failed', e);
    }
    ctl = null;
    session && session.destroy();
    session = null;
    resultsCtl && resultsCtl.destroy && resultsCtl.destroy();
    resultsCtl = null;
  };

  const run = async () => {
    cleanup();
    const config = buildConfig(quiz, query);
    const hud = h('div.quiz-hud');
    const stage = h('div.quiz-stage');
    root.replaceChildren(h('div.quiz-shell', hud, stage));
    session = new QuizSession({
      quiz, config, hud, stage,
      onQuit: () => navigate('#/'),
      onFinish: (payload) => {
        const engineCtl = ctl;
        ctl = null;
        try {
          engineCtl && engineCtl.destroy && engineCtl.destroy();
        } catch (e) {
          console.error('[play] engine destroy failed', e);
        }
        window.scrollTo(0, 0);
        resultsCtl = showResults(root, payload, {
          quiz,
          onRetry: run,
          onHome: () => navigate('#/'),
        });
      },
    });
    try {
      const engine = await loadEngine(quiz.engine);
      if (!alive) return;
      ctl = engine.start(stage, { quiz, config, session }) || null;
    } catch (e) {
      console.error('[play] engine failed', e);
      stage.replaceChildren(h('div.empty-state',
        icon('info', { size: 32 }),
        h('h2', 'This quiz could not start'),
        h('p.muted', String(e.message || e)),
        h('a.btn.btn-primary', { href: '#/' }, 'Back home')));
    }
  };

  await run();
  return {
    destroy() {
      alive = false;
      cleanup();
    },
  };
}
