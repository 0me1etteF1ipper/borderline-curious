export const meta = {
  name: 'review-app',
  description: 'Parallel audit of Borderline Curious (code correctness, UX/visual design, geography data, runtime QA) merged into one prioritised report',
  whenToUse: 'Before showing the app to anyone or after a batch of changes. Optional args: { focus: "e.g. the flags quiz" }',
  phases: [
    { title: 'Audit', detail: 'code-reviewer (opus), ui-designer (sonnet), data-curator (haiku), qa-tester (sonnet) in parallel' },
    { title: 'Report', detail: 'merge, dedupe and rank by severity' },
  ],
}

const FINDINGS = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['critical', 'major', 'minor'] },
          file: { type: 'string' },
          line: { type: 'number' },
          problem: { type: 'string' },
          fix: { type: 'string' },
        },
        required: ['severity', 'file', 'problem', 'fix'],
      },
    },
  },
  required: ['summary', 'findings'],
}

const QA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    passed: { type: 'array', items: { type: 'string' } },
    bugs: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['critical', 'major', 'minor'] },
          route: { type: 'string' },
          steps: { type: 'string' },
          expected: { type: 'string' },
          actual: { type: 'string' },
          suspectedFile: { type: 'string' },
        },
        required: ['severity', 'steps', 'expected', 'actual'],
      },
    },
  },
  required: ['summary', 'bugs'],
}

const focus = (typeof args === 'string' ? args : args && args.focus) || 'the whole Borderline Curious app'
const server = 'A dev server may already be running at http://localhost:8765. If not, start your own with python3 tools/serve.py on a free port and kill it when done.'

phase('Audit')
const [code, ux, data, qa] = await parallel([
  () => agent(`Code review of ${focus}: hunt real bugs and CLAUDE.md contract violations across js/. Substantiated findings only. ${server}`,
    { agentType: 'code-reviewer', schema: FINDINGS, label: 'code', phase: 'Audit' }),
  () => agent(`Design and UX audit of ${focus}. DO NOT EDIT FILES; this task is report-only. Screenshot the key screens in the dark (default) and light themes, plus one pass in black, dusk and sepia, at 1440x900 and 390x844 with tools/shot.py. Report visual bugs, inconsistencies, confusing flows, weak learning feedback and copy issues, each with a concrete fix. ${server}`,
    { agentType: 'ui-designer', schema: FINDINGS, label: 'ux', phase: 'Audit' }),
  () => agent('Data audit: check aliases, capitals, capital notes, display names and borders in tools/build_data.py and data/countries.json for factual errors or missing common alternatives. DO NOT EDIT OR REBUILD; this task is report-only, with the exact fix for each finding.',
    { agentType: 'data-curator', schema: FINDINGS, label: 'data', phase: 'Audit' }),
  () => agent(`Runtime QA of ${focus}: play every quiz mode headlessly with tools/shot.py (both answer modes, several regions, light theme, mobile) and report reproducible bugs. ${server}`,
    { agentType: 'qa-tester', schema: QA, label: 'qa', phase: 'Audit' }),
])

phase('Report')
const rank = { critical: 0, major: 1, minor: 2 }
const issues = [
  ...((code && code.findings) || []).map((f) => ({ source: 'code', ...f })),
  ...((ux && ux.findings) || []).map((f) => ({ source: 'ux', ...f })),
  ...((data && data.findings) || []).map((f) => ({ source: 'data', ...f })),
  ...((qa && qa.bugs) || []).map((b) => ({
    source: 'qa', severity: b.severity, file: b.suspectedFile || b.route || '',
    problem: `${b.actual} (expected: ${b.expected})`, fix: `Repro: ${b.steps}`,
  })),
].sort((a, b) => rank[a.severity] - rank[b.severity])
const count = (s) => issues.filter((i) => i.severity === s).length
log(`${issues.length} issues: ${count('critical')} critical, ${count('major')} major, ${count('minor')} minor`)
return {
  focus,
  summaries: { code: code && code.summary, ux: ux && ux.summary, data: data && data.summary, qa: qa && qa.summary },
  passed: (qa && qa.passed) || [],
  issues,
}
