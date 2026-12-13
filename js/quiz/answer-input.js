/**
 * Friendly type-to-answer box for list quizzes (typeall, borders, and any future typing mode).
 * Engines decide what to *say*; this module decides *when* an answer counts:
 *
 *  - Exact names (and the forgiving forms in js/core/match.js: "newzealand", "S Korea", "Bosnia Herzegovina",
 *    "Dem Rep Congo", UK, USA, DRC, UAE…) are accepted instantly, no Enter needed. That includes names that are
 *    the start of a longer one: "UK" counts as the United Kingdom at once, "Niger" as Niger.
 *  - After an early accept ("Czech", "Saudi", "Bosnia", "United States"), the rest of the same name you keep typing
 *    ("…Republic", "…Arabia", "…and Herzegovina", "…of America") is quietly absorbed instead of piling up in the box.
 *  - Likewise, if you keep typing into a longer name that starts the same way ("UK" + "raine", "Niger" + "ia",
 *    "Dominica" + "n Republic"), what you type carries on from the accepted text, so Ukraine / Nigeria count too.
 *  - One name for two open answers ("Congo", "Korea") → onShared() so the engine can ask which one.
 *  - Enter on a near-miss spelling ("Columbia") → accepted as 'fuzzy' when exactly one country is clearly closest.
 *
 * attachAnswerInput(input, {
 *   pool: Set(ids),                answers that count in this round
 *   isOpen(id) → bool,             still answerable (not found / not used yet)
 *   isActive() → bool,             false while paused or after the end
 *   onAccept(id, { how, text }),   how = 'exact' | 'fuzzy'  (input is already cleared)
 *   onAlready(id, text),           a pool answer that's already done (input cleared)
 *   onOutside(id, text),           a real country that isn't part of this round (input cleared)
 *   onShared(ids, text),           a name shared by several open answers (input kept so they can add detail)
 *   onNote(message, text),         Enter on a well-known non-country ("England", "Greenland", "Yugoslavia"):
 *                                  a one-line explanation (input cleared). Defaults to onUnknown.
 *   onUnknown(text, near),         Enter on something unrecognised; `near` = up to 3 "did you mean" ids
 *   matcher = geo.countryMatcher,
 * }) → { check(force), destroy() }
 */
import { norm } from '../core/match.js';
import { geo } from '../core/data.js';

export const ANSWER_WAIT_MS = 1200; // pause that confirms an answer which could still grow
const GRACE_MS = 1600; // how long the rest of an already-accepted name keeps being absorbed

export function attachAnswerInput(input, opts) {
  const o = {
    matcher: geo.countryMatcher,
    isActive: () => true,
    onAlready: () => {},
    onOutside: () => {},
    onShared: () => {},
    onUnknown: () => {},
    ...opts,
  };
  if (!o.onNote) o.onNote = (msg, text) => o.onUnknown(text);
  const m = o.matcher;
  let waitTimer = null;
  // The name just accepted, while more of it may still be typed: { id, typed, longer }. `longer` = other answers
  // whose name starts with what was accepted ("UK" → Ukraine), so typing on into them carries over.
  let grace = null;
  let graceTimer = null;

  const clearWait = () => {
    clearTimeout(waitTimer);
    waitTimer = null;
  };
  const waitThenCheck = () => {
    clearWait();
    waitTimer = setTimeout(() => check(true, true), ANSWER_WAIT_MS);
  };
  const endGrace = (clearText) => {
    clearTimeout(graceTimer);
    graceTimer = null;
    if (clearText && grace) input.value = '';
    grace = null;
    input.classList.remove('is-continuing');
  };
  /** Part of a longer name that starts like the accepted one ("UK" + "rai" → Ukraine), or null. */
  const longerOf = (combined) => grace?.longer.find((id) => m.continuation(combined, id)) || null;
  const refreshGrace = () => {
    clearTimeout(graceTimer);
    graceTimer = setTimeout(() => {
      // A pause mid-way through a longer name ("UK" + "rai"): put the whole text back so they can finish it.
      const combined = grace ? grace.typed + input.value : '';
      if (grace && input.value && !m.continuation(combined, grace.id) && longerOf(combined)) {
        endGrace(false);
        input.value = combined;
      } else endGrace(true);
    }, GRACE_MS);
  };

  /**
   * Clear the box. If `text` is the start of a longer name of `id` ("Czech"), absorb the rest as it's typed; with
   * `carry`, typing on into a different, longer answer ("UK" → "Ukraine") continues from `text`.
   */
  function settle(id, text, exact, carry = false) {
    clearWait();
    endGrace(false);
    input.value = '';
    if (!exact) return;
    const longer = carry && !/\s$/.test(text) ? m.extensions(text, o.pool, id) : [];
    if (longer.length || m.canContinue(text, id)) {
      grace = { id, typed: text, longer };
      refreshGrace();
    }
  }

  function accept(id, how, text, carry = false) {
    settle(id, text, how === 'exact', carry);
    o.onAccept(id, { how, text });
  }

  /** Is the box currently holding the rest of the name we just accepted (or of a longer one that starts the same)? */
  function absorb(force) {
    if (!grace) return false;
    const combined = grace.typed + input.value;
    const state = m.continuation(combined, grace.id);
    if (!state && longerOf(combined)) {
      // "UK" + "raine": once it's a whole name, or on Enter, judge the full text as a normal answer.
      if (force || m.continuation(combined, longerOf(combined)) === 'complete') {
        endGrace(false);
        input.value = combined;
        return false;
      }
      input.classList.add('is-continuing');
      refreshGrace();
      return true;
    }
    if (!state) {
      // They've moved on to the next answer: keep only what follows the longest complete name
      // ("Vatican" + " CitySa" → "Sa", "Czech" + " RepS" → "S").
      const v = input.value;
      let cut = 0;
      for (let i = v.length - 1; i > 0; i--) {
        if (m.continuation(grace.typed + v.slice(0, i), grace.id) === 'complete') {
          cut = i;
          break;
        }
      }
      endGrace(false);
      input.value = v.slice(cut);
      return false;
    }
    if (force || (state === 'complete' && !m.canContinue(combined, grace.id))) {
      endGrace(true);
      return true;
    }
    input.classList.add('is-continuing');
    refreshGrace();
    return true;
  }

  function check(force = false, fromTimer = false) {
    if (!o.isActive()) return;
    if (absorb(force)) return;
    const text = input.value;
    if (!norm(text)) {
      clearWait();
      if (text && !text.trim()) input.value = ''; // stray spaces after an answer: keep the box clean
      return;
    }

    const ids = m.matchAll(text);
    const inPool = ids.filter((id) => o.pool.has(id));
    if (inPool.length) {
      const open = inPool.filter((id) => o.isOpen(id));
      if (!open.length) {
        if (force || !m.isAmbiguous(text, inPool[0], o.pool)) {
          settle(inPool[0], text, true);
          o.onAlready(inPool[0], text);
        } else waitThenCheck();
        return;
      }
      if (open.length > 1) {
        if (force) {
          clearWait();
          o.onShared(open, text);
        } else waitThenCheck();
        return;
      }
      // Accept at once, even when a longer answer starts the same way ("UK" / Ukraine): carry = keep listening
      // in case they're typing that longer name. Enter means "this one", so nothing carries then.
      accept(open[0], 'exact', text, !force);
      return;
    }

    if (ids.length) {
      // A real country, just not in this round. Report it once they pause or press Enter, unless the text
      // could still grow into a pool answer (then only Enter reports it).
      const couldGrow = m.isAmbiguous(text, ids[0], o.pool);
      if (force && (!couldGrow || !fromTimer)) {
        clearWait();
        input.value = '';
        o.onOutside(ids[0], text);
      } else if (!force && !couldGrow) waitThenCheck();
      return;
    }

    if (!force || fromTimer) return; // still typing: unknown text is only judged on Enter
    clearWait();
    const note = explainNonCountry(text);
    if (note) {
      input.value = '';
      o.onNote(note, text);
      return;
    }
    const near = m.fuzzy(text);
    if (near) {
      if (o.pool.has(near.id)) {
        if (o.isOpen(near.id)) accept(near.id, 'fuzzy', text);
        else {
          input.value = '';
          o.onAlready(near.id, text);
        }
      } else {
        input.value = '';
        o.onOutside(near.id, text);
      }
      return;
    }
    o.onUnknown(text, m.near(text));
  }

  const onInput = () => {
    clearWait();
    check(false);
  };
  const onKeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      check(true);
    }
  };
  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onKeydown);

  return {
    check,
    destroy() {
      clearWait();
      clearTimeout(graceTimer);
      input.removeEventListener('input', onInput);
      input.removeEventListener('keydown', onKeydown);
    },
  };
}

/** "A or B", "A, B or C" with display names. */
export function orList(ids) {
  const names = ids.map((id) => geo.byId.get(id)?.name || id);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names[0] || '';
}

/* ------------------------------------------------------------------ "that's not a country" explanations */

const UK_PART = (n) => `${n} is part of the United Kingdom. Try “United Kingdom” or “UK”.`;
const NOT_COUNTRIES = new Map(Object.entries({
  england: UK_PART('England'), scotland: UK_PART('Scotland'), wales: UK_PART('Wales'),
  'northern ireland': UK_PART('Northern Ireland'),
  hawaii: 'Hawaii is a US state, part of the United States.',
  alaska: 'Alaska is a US state, part of the United States.',
  tibet: 'Tibet is a region of China.',
  catalonia: 'Catalonia is a region of Spain.',
  somaliland: 'Somaliland governs itself but is internationally recognised as part of Somalia.',
  'northern cyprus': 'Northern Cyprus is recognised only by Turkey. It counts as part of Cyprus.',
  transnistria: 'Transnistria is a breakaway region of Moldova.',
  abkhazia: 'Abkhazia is a breakaway region of Georgia.',
  'south ossetia': 'South Ossetia is a breakaway region of Georgia.',
  antarctica: 'Antarctica is a continent, not a country.',
  africa: 'Africa is a continent. Name one of its 54 countries!',
  asia: 'Asia is a continent. Name one of its countries!',
  europe: 'Europe is a continent. Name one of its countries!',
  'north america': 'North America is a continent. Name one of its countries!',
  'south america': 'South America is a continent. Name one of its 12 countries!',
  oceania: 'Oceania is a region. Name one of its 14 countries!',
  ussr: 'The Soviet Union broke up in 1991 into 15 countries, including Russia, Ukraine and Kazakhstan.',
  'soviet union': 'The Soviet Union broke up in 1991 into 15 countries, including Russia, Ukraine and Kazakhstan.',
  yugoslavia: 'Yugoslavia broke up into 7 countries: Slovenia, Croatia, Bosnia and Herzegovina, Serbia, Montenegro, North Macedonia and Kosovo.',
  czechoslovakia: 'Czechoslovakia split peacefully in 1993 into Czechia and Slovakia.',
  'east germany': 'East and West Germany reunified in 1990 as Germany.',
  'west germany': 'East and West Germany reunified in 1990 as Germany.',
}));

/** One-line explanation when the text names a well-known non-country (or a territory), else null. */
export function explainNonCountry(text) {
  const n = norm(text);
  if (!n) return null;
  if (NOT_COUNTRIES.has(n)) return NOT_COUNTRIES.get(n);
  const t = geo.territories.find((f) => norm(f.properties.name) === n);
  if (t) {
    const of = t.properties.of || '';
    return /^disputed/i.test(of)
      ? `${t.properties.name} is a disputed territory, not a country.`
      : `${t.properties.name} is a territory${of ? ' of ' + of.replace(/ \(.*\)$/, '') : ''}, not a country.`;
  }
  return null;
}
