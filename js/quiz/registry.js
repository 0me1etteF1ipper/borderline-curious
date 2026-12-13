/**
 * Quiz catalogue. Each entry drives the home cards, the setup sheet, and which engine runs.
 *
 * Fields:
 *   id        unique id (used in routes: #/play/<id>)
 *   engine    module in js/quizzes/<engine>.js
 *   variant   engine-specific sub-type (prompt engine: 'flag' | 'capital' | 'shape' | 'mapid' | 'mixed' | 'review')
 *   skill     mastery skill this quiz trains ('map' | 'flag' | 'capital' | 'shape' | null)
 *   modes     answer modes offered: 'type' | 'click' (there is no multiple choice: answers are always typed)
 *   regions   whether a region can be chosen
 *   lengths   question-count options (null = engine decides / whole region)
 *   timer     { default: bool, seconds(poolSize, region) } or null when untimed
 *   hue       colour theme for icon tiles (see .hue-* in css/components.css)
 *   modeLabel optional HUD/results label overriding MODE_LABELS (e.g. mystery accepts typing AND map clicks)
 *   status    'soon' while the engine is still being built (card shows "Coming soon", route is guarded).
 *             Remove it when the engine ships.
 */
export const QUIZZES = [
  {
    id: 'countries', engine: 'typeall', title: 'Name the Countries', short: 'Countries',
    tagline: 'Type every country you can think of. The map fills in as you go.',
    icon: 'keyboard', hue: 'teal', skill: null, modes: ['type'], regions: true, lengths: null,
    timer: { default: true, seconds: (n) => (n >= 150 ? 900 : Math.max(120, Math.ceil((n * 6) / 30) * 30)) },
    tags: ['Typing', 'Recall'],
  },
  {
    id: 'find', engine: 'findmap', title: 'Find on the Map', short: 'Find it',
    tagline: 'We name a country, you click it. Misses give you distance and direction hints.',
    icon: 'crosshair', hue: 'blue', skill: 'map', modes: ['click'], regions: true, lengths: [10, 20, 'all'],
    timer: null, tags: ['Clicking', 'Location'],
  },
  {
    id: 'identify', engine: 'prompt', variant: 'mapid', title: 'Name the Highlighted', short: 'Identify',
    tagline: 'A country lights up on the map. Can you name it?',
    icon: 'target', hue: 'amber', skill: 'map', modes: ['type'], regions: true, lengths: [10, 20, 'all'],
    timer: null, tags: ['Location'],
  },
  {
    id: 'flags', engine: 'prompt', variant: 'flag', title: 'Flags', short: 'Flags',
    tagline: 'Which country flies this flag?',
    icon: 'flag', hue: 'rose', skill: 'flag', modes: ['type'], regions: true, lengths: [10, 20, 'all'],
    timer: null, tags: ['Visual'],
  },
  {
    id: 'capitals', engine: 'prompt', variant: 'capital', title: 'Capitals', short: 'Capitals',
    tagline: 'Name the capital city, and see where it sits on the map.',
    icon: 'landmark', hue: 'violet', skill: 'capital', modes: ['type'], regions: true, lengths: [10, 20, 'all'],
    timer: null, tags: ['Cities'],
  },
  {
    id: 'shapes', engine: 'prompt', variant: 'shape', title: 'Silhouettes', short: 'Shapes',
    tagline: 'Recognise a country from its outline alone.',
    icon: 'shapes', hue: 'lime', skill: 'shape', modes: ['type'], regions: true, lengths: [10, 20, 'all'],
    timer: null, tags: ['Visual'],
  },
  {
    id: 'borders', engine: 'borders', title: 'Borders Blitz', short: 'Borders',
    tagline: 'Each country you name also fills in all its neighbours. Cover the map before time runs out!',
    icon: 'link', hue: 'orange', skill: null, modes: ['type'], regions: true, lengths: null,
    timer: { default: true, seconds: (n, region) => (region === 'world' ? 90 : 45) },
    tags: ['Typing', 'Strategy'],
  },
  {
    id: 'mystery', engine: 'mystery', title: 'Mystery Country', short: 'Mystery', modeLabel: 'Type or click the map',
    tagline: 'Guess any country. The redder it glows, the closer you are to the hidden one.',
    icon: 'thermometer', hue: 'pink', skill: null, modes: ['type'], regions: true, lengths: null,
    timer: null, tags: ['Deduction'],
  },
  {
    id: 'neighbors', engine: 'neighbors', title: 'Neighbours', short: 'Neighbours',
    tagline: 'A country lights up. Name every country that borders it, and watch its neighbourhood fill in.',
    icon: 'users', hue: 'gold', skill: null, modes: ['type'], regions: true, lengths: [5, 10, 20, 'all'],
    timer: null, tags: ['Typing', 'Borders'],
  },
  {
    id: 'chain', engine: 'chain', title: 'Grow the Map', short: 'Grow',
    tagline: 'Build the map from nothing: name two neighbours to draw their border, or a country and its ocean for the coast.',
    icon: 'layers', hue: 'teal', skill: null, modes: ['type'], regions: true, lengths: null,
    timer: { default: false, seconds: (n, region) => (region === 'world' ? 2400 : Math.max(180, n * 16)) },
    tags: ['Typing', 'Borders'],
  },
];

/** Not shown in the main grid; launched from dedicated home cards / results. */
export const SPECIAL_QUIZZES = [
  {
    id: 'daily', engine: 'prompt', variant: 'mixed', title: 'Daily Challenge', short: 'Daily',
    tagline: 'Ten mixed questions, the same for everyone today.',
    icon: 'calendar', hue: 'gold', skill: null, modes: ['type'], regions: false, lengths: null, timer: null,
  },
  {
    id: 'review', engine: 'prompt', variant: 'review', title: 'Smart Review', short: 'Review',
    tagline: 'Spaced-repetition practice on the countries you are due to revise or keep missing.',
    icon: 'graduation-cap', hue: 'teal', skill: null, modes: ['type'], regions: true, lengths: null, timer: null,
  },
];

/** Community-style list quizzes (catalogue in js/quiz/lists-catalog.js, browse page #/community). */
SPECIAL_QUIZZES.push({
  id: 'list', engine: 'lists', title: 'Country Lists', short: 'Lists',
  tagline: 'Community favourites: landlocked countries, island nations, first letters, biggest countries and more.',
  icon: 'book-open', hue: 'violet', skill: null, modes: ['type'], regions: false, lengths: null, timer: null,
});

const ALL = [...QUIZZES, ...SPECIAL_QUIZZES];
export const getQuiz = (id) => ALL.find((q) => q.id === id) || null;

/** True when the quiz exists and its engine has shipped. */
export const isPlayable = (id) => {
  const q = getQuiz(id);
  return !!q && q.status !== 'soon';
};

/** Non-quiz screens that are still being built. Flip to true when they ship. */
export const FEATURES = { atlas: true };

// 'choice' is only kept to label personal bests saved before every quiz became typed.
export const MODE_LABELS = { type: 'Type answers', choice: 'Multiple choice', click: 'Click the map' };

/** Dynamic import of an engine module. */
export async function loadEngine(name) {
  const mod = await import(`../quizzes/${name}.js`);
  return mod.default;
}
