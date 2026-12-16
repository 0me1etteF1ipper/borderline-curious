/**
 * QuizSession — shared quiz chrome (HUD, timer, in-a-row counter, pause, give up) and scoring.
 * (No XP, levels, stars or day streak: removed at the user's request; personal bests and achievements remain.)
 * Engines never touch the store directly for answers; they call the session:
 *
 *   session.begin({ total, timeLimit, onTimeUp, showCombo, scoreLabel })
 *   session.correct({ id, skill, anchor })          → records the answer (+ review schedule when skill+id);
 *                                                     a legacy `points` field is accepted and ignored
 *   session.wrong({ id, skill, anchor })
 *   session.setScore(score, total?)                    → updates the HUD progress
 *   session.setStatus('Attempt 2 of 3')                → small line under the HUD title
 *   session.finish({ score, total, gaveUp, missed, metric, mapStates, details })
 *   session.isPaused / session.elapsedMs / session.remainingMs
 *   session.stopClock()              freeze the time now (e.g. while showing the final map before the results)
 *   session.onGiveUp = () => {...}   (optional override; default finishes with gaveUp)
 */
import { h, fmtTime } from '../core/dom.js';
import { icon } from '../core/icons.js';
import * as store from '../core/store.js';
import { sfx } from '../core/sound.js';
import { floatText, toast } from '../core/fx.js';
import { regionOf } from '../core/data.js';
import { MODE_LABELS } from './registry.js';
import { fullRun } from '../core/achievements.js';

const comboLevel = (c) => (c >= 20 ? 3 : c >= 10 ? 2 : c >= 5 ? 1 : 0);

export class QuizSession {
  constructor({ quiz, config, hud, stage, onFinish, onQuit }) {
    this.quiz = quiz;
    this.config = config;
    this.hud = hud;
    this.stage = stage;
    this.onFinish = onFinish;
    this.onQuit = onQuit;
    this.total = 0;
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.correctCount = 0;
    this.wrongCount = 0;
    this.started = false;
    this.finished = false;
    this.isPaused = false;
    this.timeLimit = null;
    this._acc = 0;
    this._t0 = 0;
    this._timer = null;
    this.onGiveUp = null;
    this.titleOverride = config.title || null;
    this._onKey = (e) => this._key(e);
  }

  /* ---------------------------------------------------------------- lifecycle */

  begin({ total = 0, timeLimit = null, onTimeUp = null, showCombo = true, scoreLabel = null, showScore = true } = {}) {
    this.total = total;
    this.timeLimit = timeLimit ? timeLimit * 1000 : null;
    this.onTimeUp = onTimeUp;
    this.showCombo = showCombo;
    this.scoreLabel = scoreLabel;
    this.showScore = showScore;
    this._renderHUD();
    this.started = true;
    this._t0 = performance.now();
    this._timer = setInterval(() => this._tick(), 200);
    this._tick();
    window.addEventListener('keydown', this._onKey);
  }

  get elapsedMs() {
    if (!this.started) return 0;
    return this._acc + (this.isPaused || this.finished || this._frozen ? 0 : performance.now() - this._t0);
  }

  get remainingMs() {
    return this.timeLimit == null ? null : Math.max(0, this.timeLimit - this.elapsedMs);
  }

  _tick() {
    if (!this.els) return;
    const rem = this.remainingMs;
    this.els.time.textContent = fmtTime(rem == null ? this.elapsedMs : rem);
    if (rem != null) {
      this.els.timer.classList.toggle('is-low', rem <= 10000);
      if (rem <= 0 && !this.finished && !this.isPaused) {
        this._stopClock();
        sfx.reveal();
        if (this.onTimeUp) this.onTimeUp();
        else this.finish({ score: this.score, total: this.total, gaveUp: false });
      }
    }
  }

  _stopClock() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    if (!this.isPaused && !this._frozen) this._acc += performance.now() - this._t0;
    this._t0 = performance.now();
  }

  /** Freeze the clock (the recorded time) now, e.g. while a quiz shows its finished or revealed map. */
  stopClock() {
    if (!this.started || this.finished || this._frozen) return;
    this._stopClock();
    this._frozen = true;
  }

  pause() {
    if (this.isPaused || this.finished || !this.started) return;
    if (!this._frozen) this._acc += performance.now() - this._t0;
    this.isPaused = true;
    this.stage.classList.add('is-paused');
    this._pauseEl = h('div.quiz-pause',
      h('div.quiz-pause-card',
        h('div.quiz-pause-icon', icon('pause', { size: 28 })),
        h('h2', 'Paused'),
        h('p.muted', 'Take a breather. The timer is stopped.'),
        h('div.row.gap-2.center',
          h('button.btn.btn-primary', { type: 'button', onclick: () => this.resume() }, icon('play'), 'Resume'),
          h('button.btn.btn-ghost', { type: 'button', onclick: () => { this.resume(); this.giveUp(true); } }, icon('eye'), 'Give up & see answers'),
          h('button.btn.btn-ghost', { type: 'button', onclick: () => this.quit() }, icon('home'), 'Quit'))));
    this.stage.append(this._pauseEl);
    this.els?.pauseBtn.replaceChildren(icon('play'));
  }

  resume() {
    if (!this.isPaused) return;
    this.isPaused = false;
    this._t0 = performance.now();
    this.stage.classList.remove('is-paused');
    this._pauseEl?.remove();
    this.els?.pauseBtn.replaceChildren(icon('pause'));
    this.stage.querySelector('input:not([disabled])')?.focus();
  }

  togglePause() {
    this.isPaused ? this.resume() : this.pause();
  }

  giveUp(skipConfirm = false) {
    if (this.finished) return;
    const btn = this.els?.giveUpBtn;
    if (!skipConfirm && btn && !btn.classList.contains('is-confirm')) {
      btn.classList.add('is-confirm');
      btn.lastChild.textContent = 'Sure?';
      setTimeout(() => {
        if (!btn.isConnected) return;
        btn.classList.remove('is-confirm');
        btn.lastChild.textContent = 'Give up';
      }, 2600);
      return;
    }
    if (this.onGiveUp) this.onGiveUp();
    else this.finish({ score: this.score, total: this.total, gaveUp: true });
  }

  quit() {
    this.destroy();
    this.onQuit && this.onQuit();
  }

  _key(e) {
    if (document.querySelector('.modal-backdrop')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.togglePause();
    }
  }

  /* ---------------------------------------------------------------- scoring */

  correct({ id = null, skill = null, anchor = null } = {}) {
    this.combo++;
    this.correctCount++;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    if (skill && id) store.recordAnswer(skill, id, true);
    else store.recordPlainAnswer(true);
    sfx.correct();
    if ([5, 10, 20, 50].includes(this.combo)) {
      setTimeout(() => sfx.combo(this.combo), 120);
      toast({ title: `${this.combo} in a row!`, msg: this.combo >= 20 ? 'Unstoppable. Keep it going!' : 'You are on fire. Keep it going!', icon: 'flame', kind: 'gold', timeout: 1800 });
    }
    floatText('✓', anchor || this.els?.combo || this.hud, { cls: 'good' });
    this._updateHUD(true);
    return 0;
  }

  wrong({ id = null, skill = null, anchor = null } = {}) {
    this.wrongCount++;
    const lost = this.combo;
    this.combo = 0;
    if (skill && id) store.recordAnswer(skill, id, false);
    else store.recordPlainAnswer(false);
    sfx.wrong();
    if (anchor) floatText('✗', anchor, { cls: 'bad' });
    if (lost >= 5) toast({ msg: `Your run of ${lost} in a row ended. Fresh start!`, icon: 'flame', kind: 'bad', timeout: 1500 });
    this._updateHUD(false);
  }

  /** Neutral event (skip / hint): resets the combo without recording an answer. */
  breakCombo() {
    this.combo = 0;
    this._updateHUD(false);
  }

  setScore(score, total = this.total) {
    this.score = score;
    this.total = total;
    this._updateHUD();
  }

  /** Retitle the HUD and results (e.g. a community list's name). */
  setTitle(title, sub = null) {
    this.titleOverride = title;
    if (sub != null) this.subOverride = sub;
    if (this.els) {
      this.els.name.textContent = title;
      if (sub != null) this.els.sub.textContent = sub;
    }
  }

  setStatus(text) {
    if (this.els) this.els.status.textContent = text || '';
  }

  /* ---------------------------------------------------------------- finish */

  finish({ score = this.score, total = this.total, gaveUp = false, missed = [], metric = null, mapStates = null, details = null } = {}) {
    if (this.finished) return;
    this._stopClock();
    this.finished = true;
    window.removeEventListener('keydown', this._onKey);
    const timeMs = Math.round(this.elapsedMs);
    const result = {
      // List quizzes keep their bests per list ("list:<key>") instead of per region.
      quizId: this.quiz.id, region: this.config.list ? `list:${this.config.list}` : this.config.region, mode: this.config.mode,
      score, total, timeMs, gaveUp, metric, maxCombo: this.maxCombo, daily: !!this.config.daily,
      full: fullRun(this.quiz.id, this.config), // the whole region: a perfect run finishes it (achievements)
      count: this.config.count, title: this.config.title || null, // for "Jump back in" on home
    };
    const summary = store.recordQuiz(result);
    sfx.finish();
    this.onFinish({ result, summary, missed, mapStates, details, title: this.titleOverride || null });
  }

  destroy() {
    this._stopClock();
    this.finished = true;
    window.removeEventListener('keydown', this._onKey);
  }

  /* ---------------------------------------------------------------- HUD */

  _renderHUD() {
    const q = this.quiz;
    const c = this.config;
    const sub = [q.regions ? regionOf(c.region).label : null, q.modeLabel || (c.mode ? MODE_LABELS[c.mode] : null), c.daily ? 'Today' : null]
      .filter(Boolean).join(' · ');
    const els = {};
    els.time = h('span.hud-time-text', '0:00');
    els.timer = h('div.hud-stat.hud-timer', { title: this.timeLimit ? 'Time left' : 'Time' }, icon('clock', { size: 16 }), els.time);
    els.scoreNum = h('span.hud-score-num', '0');
    els.scoreTotal = h('span.hud-score-total', this.total ? `/ ${this.total}` : '');
    els.bar = h('i');
    els.score = h('div.hud-stat.hud-score', { title: this.scoreLabel || 'Score' },
      h('div.hud-score-line', els.scoreNum, els.scoreTotal),
      h('div.hud-bar', els.bar));
    els.comboCount = h('span.combo-count', '0');
    els.comboMult = h('span.combo-mult', 'in a row');
    els.combo = h('div.hud-stat.hud-combo', { title: 'Combo: answers in a row', dataset: { level: '0' } },
      icon('flame', { size: 16 }), els.comboCount, els.comboMult);
    els.status = h('div.hud-status');
    els.pauseBtn = h('button.btn.btn-icon.btn-ghost', { type: 'button', title: 'Pause (Esc)', 'aria-label': 'Pause', onclick: () => this.togglePause() }, icon('pause'));
    els.giveUpBtn = h('button.btn.btn-ghost.btn-sm.hud-giveup', { type: 'button', onclick: () => this.giveUp() }, icon('eye', { size: 16 }), h('span', 'Give up'));
    this.hud.replaceChildren(
      h('div.hud',
        h('button.btn.btn-icon.btn-ghost.hud-quit', { type: 'button', title: 'Quit to home', 'aria-label': 'Quit', onclick: () => this.quit() }, icon('arrow-left')),
        h('div.hud-title',
          h(`div.hud-icon.hue-${q.hue}`, icon(q.icon, { size: 20 })),
          h('div.hud-title-text', (els.name = h('div.hud-name', this.titleOverride || q.title)), (els.sub = h('div.hud-sub', this.subOverride || sub)), els.status)),
        h('div.hud-stats', els.timer, this.showScore !== false ? els.score : null, this.showCombo ? els.combo : null),
        h('div.hud-actions', els.pauseBtn, els.giveUpBtn)));
    this.els = els;
    this._updateHUD();
  }

  _updateHUD(bump = null) {
    const els = this.els;
    if (!els) return;
    els.scoreNum.textContent = this.score;
    els.scoreTotal.textContent = this.total ? `/ ${this.total}` : '';
    els.bar.style.width = `${this.total ? Math.min(100, (this.score / this.total) * 100) : 0}%`;
    els.comboCount.textContent = this.combo;
    els.combo.dataset.level = comboLevel(this.combo);
    if (bump === true) {
      els.score.classList.remove('bump');
      void els.score.offsetWidth;
      els.score.classList.add('bump');
    } else if (bump === false) {
      els.combo.classList.remove('shake');
      void els.combo.offsetWidth;
      els.combo.classList.add('shake');
    }
  }
}
