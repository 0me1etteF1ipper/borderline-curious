/**
 * Visual feedback: toasts, modals, confetti, floating "+XP" text.
 */
import { h, clear, prefersReducedMotion } from './dom.js';
import { icon } from './icons.js';

/* ------------------------------------------------------------------ toasts */

/**
 * toast('Saved')  ·  toast({ title, msg, icon, kind: 'info'|'good'|'bad'|'gold', timeout })
 */
export function toast(opts) {
  if (typeof opts === 'string') opts = { msg: opts };
  const { title = null, msg = '', icon: ic = null, kind = 'info', timeout = 3200 } = opts;
  const root = document.getElementById('toasts');
  // Keep at most 3 toasts on screen: drop the oldest immediately.
  const live = [...root.querySelectorAll('.toast:not(.out)')];
  for (const old of live.slice(0, Math.max(0, live.length - 2))) {
    old.classList.add('out');
    setTimeout(() => old.remove(), 300);
  }
  const el = h(`div.toast.toast-${kind}`,
    ic ? h('div.toast-icon', icon(ic, { size: 20 })) : null,
    h('div.toast-body', title ? h('div.toast-title', title) : null, msg ? h('div.toast-msg', msg) : null));
  root.append(el);
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => {
    el.classList.remove('in');
    el.classList.add('out');
    setTimeout(() => el.remove(), 400);
  }, timeout);
  return el;
}

/* ------------------------------------------------------------------ modal */

/**
 * modal({ title, body: Node|string, actions: [{ label, kind: 'primary'|'ghost'|'danger', onClick, autofocus }], onClose, wide })
 * onClick may return false to keep the modal open. Returns { close, el }.
 */
export function modal({ title = '', body = null, actions = [], onClose = null, wide = false, className = '' } = {}) {
  const root = document.getElementById('modal-root');
  const prevFocus = document.activeElement;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    wrap.classList.remove('in');
    document.removeEventListener('keydown', onKey, true);
    setTimeout(() => wrap.remove(), 200);
    onClose && onClose();
    if (prevFocus && prevFocus.focus) prevFocus.focus();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      close();
    }
  };
  const footer = actions.length
    ? h('div.modal-actions', actions.map((a) => {
        const b = h(`button.btn.btn-${a.kind || 'ghost'}`, { type: 'button' }, a.icon ? icon(a.icon) : null, a.label);
        b.addEventListener('click', () => {
          const r = a.onClick ? a.onClick() : undefined;
          if (r !== false) close();
        });
        if (a.autofocus) setTimeout(() => b.focus(), 30);
        return b;
      }))
    : null;
  const card = h(`div.modal${wide ? '.modal-wide' : ''}`, { role: 'dialog', 'aria-modal': 'true', 'aria-label': title || 'Dialog', class: className },
    h('div.modal-head',
      h('h2.modal-title', title),
      h('button.btn.btn-icon.btn-ghost.modal-x', { type: 'button', 'aria-label': 'Close', onclick: close }, icon('x'))),
    h('div.modal-body', body),
    footer);
  const wrap = h('div.modal-backdrop', { onmousedown: (e) => { if (e.target === wrap) close(); } }, card);
  root.append(wrap);
  document.addEventListener('keydown', onKey, true);
  requestAnimationFrame(() => wrap.classList.add('in'));
  return { close, el: card };
}

/** Promise-based confirm built on modal(). Resolves true/false. */
export function confirmDialog({ title = 'Are you sure?', message = '', confirmLabel = 'Confirm', danger = false } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    modal({
      title,
      body: h('p.muted', message),
      actions: [
        { label: 'Cancel', kind: 'ghost', onClick: () => { answered = true; resolve(false); } },
        { label: confirmLabel, kind: danger ? 'danger' : 'primary', autofocus: true, onClick: () => { answered = true; resolve(true); } },
      ],
      onClose: () => { if (!answered) resolve(false); },
    });
  });
}

/* ------------------------------------------------------------------ floating text */

/** Float a short label (e.g. "+15 XP") upward from a point (client coords) or from an element. */
export function floatText(text, at, { cls = 'xp' } = {}) {
  const layer = document.getElementById('fx-layer');
  let x;
  let y;
  if (at instanceof Element) {
    const r = at.getBoundingClientRect();
    x = r.left + r.width / 2;
    y = r.top + r.height / 3;
  } else {
    [x, y] = at;
  }
  const el = h(`div.float-text.float-${cls}`, { style: { left: `${x}px`, top: `${y}px` } }, text);
  layer.append(el);
  setTimeout(() => el.remove(), 1300);
}

/* ------------------------------------------------------------------ confetti */

const CONFETTI_COLORS = ['#4285f4', '#34a853', '#fbbc04', '#ea4335', '#a8c7fa', '#81c995'];

export function confetti({ count = 150, duration = 2800, origin = null } = {}) {
  if (prefersReducedMotion()) return;
  const canvas = h('canvas.confetti');
  document.getElementById('fx-layer').append(canvas);
  const dpr = window.devicePixelRatio || 1;
  const W = (canvas.width = innerWidth * dpr);
  const H = (canvas.height = innerHeight * dpr);
  canvas.style.width = innerWidth + 'px';
  canvas.style.height = innerHeight + 'px';
  const g = canvas.getContext('2d');
  const ox = (origin ? origin[0] : innerWidth / 2) * dpr;
  const oy = (origin ? origin[1] : innerHeight * 0.35) * dpr;
  const parts = Array.from({ length: count }, () => {
    const a = Math.random() * Math.PI * 2;
    const v = (4 + Math.random() * 9) * dpr;
    return {
      x: ox, y: oy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 6 * dpr,
      w: (5 + Math.random() * 6) * dpr, h: (8 + Math.random() * 8) * dpr,
      r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
      c: CONFETTI_COLORS[(Math.random() * CONFETTI_COLORS.length) | 0],
    };
  });
  const t0 = performance.now();
  (function frame(t) {
    const life = (t - t0) / duration;
    g.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.vy += 0.32 * dpr;
      p.vx *= 0.99;
      p.x += p.vx;
      p.y += p.vy;
      p.r += p.vr;
      g.save();
      g.globalAlpha = Math.max(0, 1 - life);
      g.translate(p.x, p.y);
      g.rotate(p.r);
      g.fillStyle = p.c;
      g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)));
      g.restore();
    }
    if (life < 1) requestAnimationFrame(frame);
    else canvas.remove();
  })(t0);
}

/** Animate a number inside an element from a to b. */
export function countUp(el, from, to, { duration = 900, format = (n) => Math.round(n).toLocaleString('en-US') } = {}) {
  if (prefersReducedMotion() || from === to) {
    el.textContent = format(to);
    return;
  }
  const t0 = performance.now();
  (function frame(t) {
    const k = Math.min(1, (t - t0) / duration);
    const e = 1 - Math.pow(1 - k, 3);
    el.textContent = format(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(frame);
  })(t0);
  // Guarantee the final value even if rAF is throttled (background/occluded windows).
  setTimeout(() => {
    el.textContent = format(to);
  }, duration + 120);
}

export { clear };
