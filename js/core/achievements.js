/**
 * Achievement definitions. `check(state, result)` is evaluated by store.checkAchievements():
 *   - state  : the full persisted store state
 *   - result : the quiz result just recorded (or null when triggered outside a quiz)
 * Keep checks cheap and side-effect free. Add new ones freely — ids must stay stable.
 * (No level- or mastery-based achievements: XP/levels and the "skills mastered" display were removed.)
 */
const skillCorrect = (s, skill) => (s.stats.skills?.[skill]?.correct || 0);

export const ACHIEVEMENTS = [
  { id: 'first-steps', title: 'First Steps', desc: 'Finish your first quiz', icon: 'sparkles', tier: 'bronze',
    check: (s) => s.stats.quizzes >= 1 },
  { id: 'perfectionist', title: 'Perfectionist', desc: 'Score 100% on a quiz with 5+ questions', icon: 'star', tier: 'silver',
    check: (s) => s.stats.perfect >= 1 },
  { id: 'on-fire', title: 'On Fire', desc: 'Reach a 10-answer combo', icon: 'flame', tier: 'bronze',
    check: (s) => s.stats.bestCombo >= 10 },
  { id: 'unstoppable', title: 'Unstoppable', desc: 'Reach a 25-answer combo', icon: 'zap', tier: 'gold',
    check: (s) => s.stats.bestCombo >= 25 },
  { id: 'flag-bearer', title: 'Flag Bearer', desc: 'Identify 50 flags correctly', icon: 'flag', tier: 'silver',
    check: (s) => skillCorrect(s, 'flag') >= 50 },
  { id: 'capital-gains', title: 'Capital Gains', desc: 'Name 50 capitals correctly', icon: 'landmark', tier: 'silver',
    check: (s) => skillCorrect(s, 'capital') >= 50 },
  { id: 'pathfinder', title: 'Pathfinder', desc: 'Locate 100 countries on the map', icon: 'map-pin', tier: 'silver',
    check: (s) => skillCorrect(s, 'map') >= 100 },
  { id: 'shape-shifter', title: 'Shape Shifter', desc: 'Recognise 30 country silhouettes', icon: 'shapes', tier: 'silver',
    check: (s) => skillCorrect(s, 'shape') >= 30 },
  { id: 'centurion', title: 'Centurion', desc: 'Name 100+ countries in one World run', icon: 'globe', tier: 'gold',
    check: (s, r) => r && r.quizId === 'countries' && r.region === 'world' && r.score >= 100 },
  { id: 'whole-world', title: 'The Whole World', desc: 'Name every country in the world', icon: 'trophy', tier: 'platinum',
    check: (s, r) => r && r.quizId === 'countries' && r.region === 'world' && r.total > 0 && r.score === r.total },
  { id: 'good-neighbour', title: 'Good Neighbour', desc: 'Fill the whole map in Borders Blitz', icon: 'link', tier: 'gold',
    check: (s, r) => r && r.quizId === 'borders' && r.total > 0 && r.score === r.total },
  { id: 'sherlock', title: 'Sherlock', desc: 'Find the Mystery Country in 3 guesses or fewer', icon: 'search', tier: 'gold',
    check: (s, r) => r && r.quizId === 'mystery' && r.score === 1 && r.metric && r.metric.value <= 3 },
  { id: 'daily-devotee', title: 'Daily Devotee', desc: 'Complete 7 daily challenges', icon: 'calendar', tier: 'silver',
    check: (s) => Object.keys(s.dailyChallenge || {}).length >= 7 },
  { id: 'warming-up', title: 'Warming Up', desc: 'Keep a 3-day streak', icon: 'flame', tier: 'bronze',
    check: (s) => s.streak.best >= 3 },
  { id: 'week-warrior', title: 'Week Warrior', desc: 'Keep a 7-day streak', icon: 'flame', tier: 'gold',
    check: (s) => s.streak.best >= 7 },
  { id: 'armchair-traveller', title: 'Armchair Traveller', desc: 'Look up 25 countries in the Atlas', icon: 'book-open', tier: 'bronze',
    check: (s) => Object.keys(s.atlasSeen || {}).length >= 25 },
];

export const TIER_COLORS = { bronze: '#e8a26d', silver: '#bdc1c6', gold: '#fdd663', platinum: '#a8c7fa' };
