/**
 * View: quiz creator. #/create (new) · #/create/:id (edit one of your quizzes)
 *
 * Title + description, quiz type (Name them all / Find on the map / Flags / Capitals), answer style, optional
 * timer (only when the play route supports it), countries picked by forgiving search (comma-separated lists
 * work too), whole-continent presets or clicks on the map. Save keeps it on this device via the community
 * backend; Share link encodes the whole quiz into #/quiz/s.<code>; Play now launches the matching engine.
 */
import { h, fmtTime } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { geo, REGIONS, countriesIn, flagUrl } from '../core/data.js';
import { WorldMap } from '../map/worldmap.js';
import { navigate } from '../core/router.js';
import { toast, confirmDialog } from '../core/fx.js';
import { backend, LIMITS, MIN_COUNTRIES, QUIZ_TYPE_KEYS } from '../community/backend.js';
import { QUIZ_TYPES, MODE_NAMES, playHash, timerSupported, counterFor, countLabel, openShareDialog, showError } from './userquiz.js';

const TIMERS = [null, 60, 120, 180, 300, 600];

function notice(root, title, text) {
  root.replaceChildren(h('div.page.create-page', h('div.empty-state',
    icon('compass', { size: 40 }), h('h2', title), h('p.muted', text),
    h('div.row.gap-2.wrap.center',
      h('a.btn.btn-primary', { href: '#/create' }, icon('plus', { size: 16 }), 'Make a new quiz'),
      h('a.btn.btn-ghost', { href: '#/social/mine' }, 'My quizzes')))));
  return { destroy() {} };
}

export async function mount(root, params) {
  const editId = params.id || null;
  let quiz = editId ? await backend.getQuiz(editId) : null;
  if (editId && !quiz) return notice(root, 'Quiz not found', 'It may have been deleted, or it was made on another device.');
  if (quiz && !quiz.isMine) return notice(root, 'This quiz is not yours', 'Only its author can edit it. You can still play it, or make your own.');

  const draft = quiz
    ? { title: quiz.title, description: quiz.description, type: quiz.type, timer: quiz.timer, ids: new Set(quiz.ids) }
    : { title: '', description: '', type: 'find', timer: null, ids: new Set() };
  const data = () => ({
    title: draft.title, description: draft.description, type: draft.type,
    timer: timerSupported(draft.type) ? draft.timer : null, ids: [...draft.ids],
  });
  const snapshot = () => JSON.stringify({ ...data(), ids: [...draft.ids].sort() });
  let saved = quiz ? snapshot() : null;
  let showErrors = false;
  let alive = true;
  const timers = new Set();
  const later = (fn, ms) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
  };

  /* ---------------------------------------------------------------- details */
  const titleInput = h('input.create-input#create-title', { type: 'text', maxlength: LIMITS.title, placeholder: 'e.g. Countries of the Balkans', value: draft.title, autocomplete: 'off', 'aria-describedby': 'create-title-err' });
  const titleErr = h('p.create-err#create-title-err', { 'aria-live': 'polite' });
  const descInput = h('textarea.create-input.create-textarea#create-desc', { rows: 3, maxlength: LIMITS.description, placeholder: 'What is it about? A tip for players? (optional)' });
  descInput.value = draft.description;
  titleInput.addEventListener('input', () => {
    draft.title = titleInput.value;
    refresh();
  });
  descInput.addEventListener('input', () => {
    draft.description = descInput.value;
    refresh();
  });

  /* ---------------------------------------------------------------- type, answer style, timer */
  const typeGroup = h('div.create-types', { role: 'radiogroup', 'aria-labelledby': 'create-type-label' },
    QUIZ_TYPE_KEYS.map((key) => {
      const t = QUIZ_TYPES[key];
      const radio = h('input.create-type-radio', { type: 'radio', name: 'create-type', value: key, checked: draft.type === key });
      radio.addEventListener('change', () => {
        draft.type = key;
        refresh();
      });
      return h('label.create-type',
        radio,
        h(`span.hud-icon.create-type-icon.hue-${t.hue}`, icon(t.icon, { size: 20 })),
        h('span.create-type-text', h('b', t.label), h('span.small.muted', t.blurb)));
    }));

  const timerSlot = h('div.create-field.create-sub');
  const seg = (label, options, value, onPick) => h('div.segmented', { role: 'group', 'aria-label': label },
    options.map((o) => h(`button.seg${o.value === value ? '.active' : ''}`, {
      type: 'button', 'aria-pressed': String(o.value === value),
      onclick: () => {
        onPick(o.value);
        refresh();
      },
    }, o.icon ? icon(o.icon, { size: 15 }) : null, o.label)));

  function renderOptions() {
    const canTime = timerSupported(draft.type);
    timerSlot.hidden = !canTime;
    if (canTime) {
      timerSlot.replaceChildren(
        h('span.create-label', 'Timer'),
        seg('Timer', TIMERS.map((s) => ({ value: s, label: s ? fmtTime(s * 1000) : 'Off', icon: s ? null : 'sparkles' })), draft.timer, (v) => (draft.timer = v)));
    }
  }

  /* ---------------------------------------------------------------- country search */
  let items = [];
  let active = -1;
  const searchInput = h('input.create-search-input#create-search', {
    type: 'text', placeholder: 'Type a country, or paste a list: France, Spain…', autocomplete: 'off', autocorrect: 'off',
    autocapitalize: 'off', spellcheck: false, role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false',
    'aria-controls': 'create-suggest', 'aria-describedby': 'create-pick-err',
  });
  const suggest = h('ul.create-suggest#create-suggest', { role: 'listbox', 'aria-label': 'Matching countries', hidden: true });
  const pickFeedback = h('p.create-feedback', { 'aria-live': 'polite' });
  const pickErr = h('p.create-err#create-pick-err', { 'aria-live': 'polite' });

  function findIds(text) {
    const q = text.trim();
    if (!q) return [];
    const m = geo.countryMatcher;
    const ids = [];
    const add = (id) => id && !ids.includes(id) && ids.push(id);
    m.matchAll(q).forEach(add);
    m.suggest(q, null, 8).forEach(add);
    if (!ids.length && q.length >= 4) {
      const f = m.fuzzy(q);
      if (f) add(f.id);
    }
    return ids.slice(0, 8);
  }

  const isList = (text) => /[,;\n]/.test(text) && text.split(/[,;\n]+/).filter((s) => s.trim()).length > 1;

  function renderSuggest() {
    const text = searchInput.value;
    if (!text.trim()) return closeSuggest();
    if (isList(text)) {
      const n = text.split(/[,;\n]+/).filter((s) => s.trim()).length;
      items = [];
      active = -1;
      suggest.replaceChildren(h('li.create-suggest-note', { role: 'presentation' }, icon('plus', { size: 14 }), `Press Enter to add these ${n} names`));
    } else {
      items = findIds(text);
      if (active >= items.length) active = items.length - 1;
      if (active < 0 && items.length) active = 0;
      suggest.replaceChildren(...(items.length
        ? items.map((id, i) => {
            const c = geo.byId.get(id);
            const on = draft.ids.has(id);
            return h(`li.create-opt${i === active ? '.is-active' : ''}${on ? '.is-on' : ''}`, {
              id: `create-opt-${i}`, role: 'option', 'aria-selected': String(i === active),
              onmousedown: (e) => e.preventDefault(),
              onclick: () => choose(id),
            },
            h('img.flag-xs', { src: flagUrl(c), alt: '' }),
            h('span.create-opt-name', c.name),
            h('span.create-opt-meta', on ? h('span.create-opt-on', icon('check', { size: 13 }), 'Added · remove') : c.continent));
          })
        : [h('li.create-suggest-note', { role: 'presentation' }, `No country called “${text.trim()}”. Check the spelling?`)]));
    }
    suggest.hidden = false;
    searchInput.setAttribute('aria-expanded', 'true');
    if (active >= 0) searchInput.setAttribute('aria-activedescendant', `create-opt-${active}`);
    else searchInput.removeAttribute('aria-activedescendant');
  }

  function closeSuggest() {
    items = [];
    active = -1;
    suggest.hidden = true;
    suggest.replaceChildren();
    searchInput.setAttribute('aria-expanded', 'false');
    searchInput.removeAttribute('aria-activedescendant');
  }

  function say(node, cls = '') {
    pickFeedback.className = `create-feedback ${cls}`;
    pickFeedback.replaceChildren(node);
  }

  function choose(id) {
    const c = geo.byId.get(id);
    if (draft.ids.has(id)) {
      removeId(id);
      say(h('span', `Removed ${c.name}.`));
    } else {
      addIds([id]);
      say(h('span', icon('check', { size: 14 }), ` Added ${c.name}.`), 'is-good');
      map.pulse(id, { cls: 'pulse-good' });
    }
    searchInput.value = '';
    closeSuggest();
    searchInput.focus();
  }

  function addList(text) {
    const added = [];
    const already = [];
    const unknown = [];
    for (const part of text.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean)) {
      const id = geo.countryMatcher.match(part) || geo.countryMatcher.fuzzy(part)?.id || null;
      if (!id) unknown.push(part);
      else if (draft.ids.has(id) || added.includes(id)) already.push(id);
      else added.push(id);
    }
    addIds(added);
    searchInput.value = '';
    closeSuggest();
    const bits = [];
    if (added.length) bits.push(`Added ${countLabel(added.length, 'country', 'countries')}.`);
    if (already.length) bits.push(`${countLabel(already.length, 'was', 'were')} already in.`);
    if (unknown.length) bits.push(`Could not find: ${unknown.map((u) => `“${u}”`).join(', ')}.`);
    say(h('span', bits.join(' ')), unknown.length ? 'is-warn' : 'is-good');
  }

  searchInput.addEventListener('input', () => {
    active = -1;
    renderSuggest();
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (suggest.hidden) renderSuggest();
      if (!items.length) return;
      e.preventDefault();
      active = e.key === 'ArrowDown' ? (active + 1) % items.length : (active - 1 + items.length) % items.length;
      renderSuggest();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const text = searchInput.value;
      if (!text.trim()) return;
      if (isList(text)) return addList(text);
      if (!items.length) renderSuggest();
      if (items.length) choose(items[Math.max(0, active)]);
      else {
        say(h('span', `No country called “${text.trim()}”. Check the spelling?`), 'is-warn');
        searchInput.classList.remove('shake');
        void searchInput.offsetWidth;
        searchInput.classList.add('shake');
      }
    } else if (e.key === 'Escape') {
      if (!suggest.hidden) {
        e.preventDefault();
        closeSuggest();
      } else if (searchInput.value) {
        e.preventDefault();
        searchInput.value = '';
      }
    }
  });
  searchInput.addEventListener('blur', () => later(() => alive && document.activeElement !== searchInput && closeSuggest(), 120));

  /* ---------------------------------------------------------------- presets + selection */
  const presetBox = h('div.create-presets', { role: 'group', 'aria-label': 'Add or remove a whole continent' });
  const chipsBox = h('ul.create-chips', { 'aria-label': 'Countries in your quiz' });
  const pickedHead = h('div.create-picked-head');

  function addIds(ids) {
    for (const id of ids) {
      if (draft.ids.has(id)) continue;
      draft.ids.add(id);
      map.setState(id, 'selected');
    }
    refresh();
  }
  function removeId(id) {
    draft.ids.delete(id);
    map.setState(id, null);
    refresh();
  }

  function renderPresets() {
    presetBox.replaceChildren(...REGIONS.filter((r) => r.key !== 'world').map((r) => {
      const ids = countriesIn(r.key).map((c) => c.id);
      const all = ids.every((id) => draft.ids.has(id));
      return h(`button.chip.create-preset${all ? '.is-on' : ''}`, {
        type: 'button', 'aria-pressed': String(all),
        title: all ? `Remove all ${ids.length} countries of ${r.label}` : `Add all ${ids.length} countries of ${r.label}`,
        onclick: () => {
          if (all) {
            ids.forEach((id) => {
              draft.ids.delete(id);
              map.setState(id, null);
            });
            say(h('span', `Removed ${r.label} (${ids.length}).`));
          } else {
            const before = draft.ids.size;
            addIds(ids);
            say(h('span', icon('check', { size: 14 }), ` Added ${draft.ids.size - before} from ${r.label}.`), 'is-good');
          }
          if (r.key !== 'oceania') map.focusRegion(r.key);
          refresh();
        },
      }, icon(all ? 'minus' : 'plus', { size: 13 }), r.short, h('span.create-preset-n', String(ids.length)));
    }));
  }

  function renderChips() {
    const list = [...draft.ids].map((id) => geo.byId.get(id)).sort((a, b) => a.name.localeCompare(b.name));
    const n = list.length;
    pickedHead.replaceChildren(...[
      h('span.create-label', countLabel(n, 'country', 'countries')),
      n ? h('button.btn.btn-ghost.btn-sm', {
        type: 'button',
        onclick: async () => {
          if (n > 5 && !(await confirmDialog({ title: `Remove all ${n} countries?`, message: 'Your title and settings stay as they are.', confirmLabel: 'Clear all', danger: true }))) return;
          for (const id of [...draft.ids]) map.setState(id, null);
          draft.ids.clear();
          say(h('span', 'Cleared. Pick some countries to start again.'));
          refresh();
          searchInput.focus();
        },
      }, icon('x', { size: 14 }), 'Clear all') : null,
    ].filter(Boolean));
    if (!n) {
      chipsBox.replaceChildren(h('li.create-chips-empty', icon('map-pin', { size: 18 }), h('span', `No countries yet. Search above, add a continent, or click the map. You need at least ${MIN_COUNTRIES}.`)));
      return;
    }
    chipsBox.replaceChildren(...list.map((c, i) => h('li.create-chip',
      h('img.flag-xs', { src: flagUrl(c), alt: '' }),
      h('span', c.name),
      h('button.create-chip-x', {
        type: 'button', 'aria-label': `Remove ${c.name}`, title: `Remove ${c.name}`,
        onclick: () => {
          removeId(c.id);
          say(h('span', `Removed ${c.name}.`));
          const next = chipsBox.querySelectorAll('.create-chip-x')[Math.min(i, draft.ids.size - 1)];
          (next || searchInput).focus();
        },
      }, icon('x', { size: 12 })))));
  }

  /* ---------------------------------------------------------------- map */
  const mapBox = h('div.create-map');
  const map = new WorldMap(mapBox, {
    tooltip: (c) => `${c.name} · ${draft.ids.has(c.id) ? 'click to remove' : 'click to add'}`,
    territoryTooltip: (f) => (f ? `${f.properties.name} · ${f.properties.of}` : null),
    onClick: (c) => {
      if (draft.ids.has(c.id)) {
        removeId(c.id);
        say(h('span', `Removed ${c.name}.`));
      } else {
        addIds([c.id]);
        say(h('span', icon('check', { size: 14 }), ` Added ${c.name}.`), 'is-good');
      }
    },
    onTerritoryClick: (f) => {
      if (f) say(h('span', icon('info', { size: 14 }), ` ${f.properties.name} is a territory of ${f.properties.of}, so it cannot be a quiz answer. Add ${f.properties.of} instead?`), 'is-warn');
    },
  });
  map.setStates(Object.fromEntries([...draft.ids].map((id) => [id, 'selected'])));
  if (draft.ids.size) map.fitIds([...draft.ids], { duration: 0, maxScale: 6 });

  /* ---------------------------------------------------------------- summary + actions */
  const summaryTitle = h('h2.create-summary-title');
  const summaryTags = h('div.create-summary-tags');
  const summaryIcon = h('span.hud-icon.create-summary-icon');
  const countLive = h('p.create-count', { 'aria-live': 'polite' });
  const problemsBox = h('ul.create-problems', { 'aria-live': 'polite' });
  const status = h('span.create-status');
  const saveBtn = h('button.btn.btn-primary', { type: 'submit', form: 'create-form' }, icon('check', { size: 16 }), 'Save');
  const playBtn = h('button.btn.btn-secondary', { type: 'button', onclick: () => playNow() }, icon('play', { size: 16 }), 'Play now');
  const shareBtn = h('button.btn.btn-secondary', { type: 'button', onclick: () => share() }, icon('link', { size: 16 }), 'Share link');
  const pageLink = h('a.btn.btn-ghost', { href: '#' }, icon('eye', { size: 16 }), 'Quiz page');
  const deleteBtn = h('button.btn.btn-ghost.create-delete', { type: 'button', onclick: () => remove() }, icon('x', { size: 16 }), 'Delete');

  function problems() {
    const out = [];
    if (!draft.title.trim()) out.push({ field: titleInput, err: titleErr, msg: 'Give your quiz a title.' });
    if (draft.ids.size < MIN_COUNTRIES) out.push({ field: searchInput, err: pickErr, msg: `Pick at least ${MIN_COUNTRIES} countries (you have ${draft.ids.size}).` });
    return out;
  }

  function renderSummary() {
    const t = QUIZ_TYPES[draft.type];
    const n = draft.ids.size;
    summaryIcon.className = `hud-icon create-summary-icon hue-${t.hue}`;
    summaryIcon.replaceChildren(icon(t.icon, { size: 22 }));
    summaryTitle.textContent = draft.title.trim() || 'Untitled quiz';
    summaryTitle.classList.toggle('is-placeholder', !draft.title.trim());
    const mode = t.mode;
    const timed = timerSupported(draft.type) && draft.timer;
    summaryTags.replaceChildren(
      h('span.chip', icon(t.icon, { size: 13 }), t.label),
      h('span.chip', icon(mode === 'type' ? 'keyboard' : 'crosshair', { size: 13 }), MODE_NAMES[mode]),
      h('span.chip', icon('clock', { size: 13 }), timed ? fmtTime(draft.timer * 1000) : 'Untimed'));
    countLive.replaceChildren(h('span', h('b', String(n)), ` ${n === 1 ? 'country' : 'countries'}`,
      n ? h('span.muted', ` · about ${Math.max(1, Math.round((n * (draft.type === 'list' ? 8 : 6)) / 60))} min to play`) : null));
    const list = problems();
    titleErr.textContent = '';
    pickErr.textContent = '';
    titleInput.removeAttribute('aria-invalid');
    searchInput.removeAttribute('aria-invalid');
    if (showErrors) {
      for (const p of list) {
        p.err.textContent = p.msg;
        p.field.setAttribute('aria-invalid', 'true');
      }
    }
    problemsBox.replaceChildren(...(list.length
      ? list.map((p) => h('li', icon('info', { size: 14 }), p.msg))
      : [h('li.is-ok', icon('check', { size: 14 }), 'Ready to save and share.')]));
    const dirty = saved !== snapshot();
    status.textContent = quiz ? (dirty ? 'Unsaved changes' : 'All changes saved') : 'Not saved yet';
    status.classList.toggle('is-dirty', dirty);
    saveBtn.lastChild.textContent = quiz && !dirty ? 'Saved' : 'Save';
    fitBtn.disabled = !n;
    pageLink.hidden = !quiz;
    deleteBtn.hidden = !quiz;
    if (quiz) pageLink.href = `#/quiz/${quiz.id}`;
  }

  function refresh() {
    renderOptions();
    renderPresets();
    renderChips();
    renderSummary();
  }

  /* ---------------------------------------------------------------- save / play / share / delete */
  let busy = false;
  async function save({ quiet = false } = {}) {
    const list = problems();
    if (list.length) {
      showErrors = true;
      renderSummary();
      list[0].field.focus();
      return null;
    }
    if (busy) return null;
    busy = true;
    try {
      const wasNew = !quiz;
      quiz = quiz ? await backend.updateQuiz(quiz.id, data()) : await backend.createQuiz(data());
      if (!alive) return null;
      saved = snapshot();
      if (wasNew) history.replaceState(null, '', `#/create/${quiz.id}`);
      heading.textContent = 'Edit quiz';
      if (!quiet) toast({ title: wasNew ? 'Quiz saved' : 'Changes saved', msg: 'Play it, or share the link with friends.', icon: 'check', kind: 'good' });
      renderSummary();
      return quiz;
    } catch (e) {
      showError(e, 'Could not save');
      return null;
    } finally {
      busy = false;
    }
  }

  async function playNow() {
    const q = await save({ quiet: true });
    if (!q) return;
    backend.recordPlay(q.id).catch((e) => console.warn('[community] play not counted', e));
    navigate(playHash(q));
  }

  async function share() {
    const q = await save({ quiet: true });
    if (q) openShareDialog(q);
  }

  async function remove() {
    if (!quiz) return;
    const ok = await confirmDialog({ title: `Delete “${quiz.title}”?`, message: 'Its comments and ratings go too. Links you already shared keep working.', confirmLabel: 'Delete quiz', danger: true });
    if (!ok) return;
    try {
      await backend.deleteQuiz(quiz.id);
      saved = snapshot(); // nothing left to protect from closing the tab
      toast({ msg: 'Quiz deleted.', icon: 'check', kind: 'good' });
      navigate('#/social/mine');
    } catch (e) {
      showError(e, 'Could not delete');
    }
  }

  /* ---------------------------------------------------------------- layout */
  const heading = h('h1.create-title', quiz ? 'Edit quiz' : 'Create a quiz');
  const section = (n, title, ...body) => h('section.create-section', h('h2.create-section-title', h('span.create-step', String(n)), title), ...body);
  const form = h('form.card.create-form#create-form', {
    novalidate: true,
    onsubmit: (e) => {
      e.preventDefault();
      save();
    },
  },
  section(1, 'The basics',
    h('div.create-field',
      h('label.create-label', { for: 'create-title' }, 'Title'),
      h('div.create-input-wrap', titleInput, counterFor(titleInput, LIMITS.title)),
      titleErr),
    h('div.create-field',
      h('label.create-label', { for: 'create-desc' }, 'Description ', h('span.muted', '(optional)')),
      descInput,
      h('div.create-under', counterFor(descInput, LIMITS.description)))),
  section(2, h('span#create-type-label', 'Quiz type'), typeGroup, timerSlot),
  section(3, 'Countries',
    h('div.create-search',
      h('label.create-search-field', { for: 'create-search' }, icon('search', { size: 18 }), h('span.sr-only', 'Add a country'), searchInput),
      suggest),
    pickFeedback,
    pickErr,
    h('div.create-field',
      h('span.create-label', 'Add a whole continent'),
      presetBox),
    h('div.create-picked', pickedHead, chipsBox)));

  const fitBtn = h('button.btn.btn-ghost.btn-sm.create-fit', {
    type: 'button',
    onclick: () => (draft.ids.size ? map.fitIds([...draft.ids], { maxScale: 6 }) : map.resetZoom()),
  }, icon('target', { size: 14 }), 'Show my countries');
  const side = h('div.create-side',
    h('section.card.create-mapcard',
      h('div.create-mapcard-head',
        h('div.card-kicker', icon('map', { size: 14 }), 'Click countries to add or remove them'),
        h('span.create-legend', h('i.create-swatch'), 'In your quiz'),
        fitBtn),
      mapBox),
    h('section.card.create-summary',
      h('div.create-summary-top', summaryIcon, h('div.create-summary-text', h('div.card-kicker', 'Preview'), summaryTitle)),
      summaryTags,
      countLive,
      problemsBox,
      h('div.create-actions', saveBtn, playBtn, shareBtn),
      h('div.create-actions-2', status, h('span.create-spacer'), pageLink, deleteBtn)));

  root.replaceChildren(h('div.page.create-page',
    h('header.create-head',
      h('a.uq-back', { href: '#/social/mine' }, icon('arrow-left', { size: 16 }), 'My quizzes'),
      heading,
      h('p.muted', 'Make a quiz from any set of countries. It saves on this device, and the share link carries the whole quiz so friends can play it anywhere.')),
    h('div.create-grid', form, side)));
  refresh();
  if (!quiz) later(() => alive && titleInput.focus(), 30);

  /* ---------------------------------------------------------------- keyboard + leave guard */
  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !document.querySelector('.modal-backdrop')) {
      e.preventDefault();
      save();
    }
  };
  const onBeforeUnload = (e) => {
    if ((quiz || draft.ids.size || draft.title.trim()) && saved !== snapshot()) {
      e.preventDefault();
      e.returnValue = '';
    }
  };
  window.addEventListener('keydown', onKey);
  window.addEventListener('beforeunload', onBeforeUnload);

  return {
    destroy() {
      alive = false;
      timers.forEach(clearTimeout);
      timers.clear();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onBeforeUnload);
      map.destroy();
    },
  };
}
