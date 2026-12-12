// The Technology Director org (claude-skills `org/ORG.md`): who is in it, and what they are doing.
// Pure: shared by the server reader (lib/server/org.ts), the org chart (components/OrgChart.tsx)
// and the desk visitors in the engine.

export type DeptId = 'lead' | 'disc' | 'ux' | 'know' | 'pol' | 'dec' | 'eng' | 'grow';
export type OrgPerson = {
  key: string; name: string; title: string; dept: DeptId;
  /** the model the installed agent file names (opus / sonnet); '—' for a skill */
  model: string; job: string; writes: string; photo: string;
  /** Claude Code subagent types this person runs as */
  agentTypes: string[];
  /** skills that mean this person is at work in a main session (leads, Bayan) */
  skills: string[];
};

export const DEPT_COLOR: Record<DeptId, string> = { lead: '#334155', disc: '#7c3aed', ux: '#db2777', know: '#0891b2', pol: '#65a30d', dec: '#b45309', eng: '#2563eb', grow: '#9ca3af' };

const P = (key: string, name: string, title: string, dept: DeptId, model: string, job: string, writes: string, photo: string, agentTypes: string[] = [], skills: string[] = []): OrgPerson =>
  ({ key, name, title, dept, model, job, writes, photo, agentTypes, skills });

export const PEOPLE: OrgPerson[] = [
  P('director', "Ra'id", 'Technology Director', 'lead', 'opus', 'Routes each request to a department, runs its playbook and holds every owner checkpoint.', 'docs/org/', 'raid', [], ['director']),
  P('sahil', 'Sahil', 'Build lead', 'eng', 'opus', 'Runs a build end to end: checklist, blind test plan, mockup, two checkpoints, slices, QA, release.', '—', 'sahil', [], ['sahil', 'build']),
  P('market-validator', 'Burhan', 'Market validator', 'disc', 'opus', 'Is the problem real? Web research with sources; GO, RESHAPE or KILL.', 'docs/discovery/validation.md', 'burhan', ['market-validator']),
  P('scope-prioritizer', 'Qasid', 'Scope & priority', 'disc', 'sonnet', 'The smallest first version worth having, non-goals and ship order.', 'docs/discovery/scope.md', 'qasid', ['scope-prioritizer']),
  P('product-planner', 'Imad', 'Requirements architect', 'disc', 'opus', 'Requirements with measurable acceptance criteria; plan in vertical slices.', 'docs/build/requirements.md', 'imad', ['product-planner']),
  P('bayan', 'Bayan', 'Transcriber (skill)', 'disc', '—', 'Turns a voice memo into a requirements draft, in the main session.', 'requirements draft', 'bayan', [], ['audio-to-requirements']),
  P('flow-designer', 'Dalil', 'Flow designer', 'ux', 'sonnet', 'Screens and states traced to requirements, and the gaps they leave.', 'docs/ux/flows.md', 'dalil', ['flow-designer']),
  P('ux-copywriter', 'Fasih', 'UX copywriter', 'ux', 'sonnet', 'Every word on each screen and state, minimal and plain.', 'docs/ux/copy.md', 'fasih', ['ux-copywriter']),
  P('ui-designer', 'UI designer', 'Mockups, WCAG 2.2 AA', 'ux', 'sonnet', 'The clickable mockup you pick from before anything is built.', 'docs/build/mockup/', 'ui-designer', ['ui-designer']),
  P('knowledge-librarian', 'Rawi', 'Knowledge librarian', 'know', 'sonnet', 'What is known or decided, with sources; audits docs, including Katib’s.', 'docs/knowledge/', 'rawi', ['knowledge-librarian']),
  P('policy-drafter', 'Amin', 'Policy & rights', 'pol', 'opus', 'Data map, privacy and terms drafts, rights ledger. Never legal advice.', 'docs/policy/', 'amin', ['policy-drafter']),
  P('decision-arbiter', 'Hakam', 'Decision arbiter', 'dec', 'opus', 'Rules on conflicts under your standing delegation, after taking counsel.', 'docs/decisions/arbiter/', 'hakam', ['decision-arbiter']),
  P('repo-scout', 'Repo scout', 'Reuse grading', 'eng', 'sonnet', 'Grades reusable repos and skills by GitHub facts.', 'docs/build/repo-scout.md', 'repo-scout', ['repo-scout']),
  P('qa-planner', 'QA planner', 'Blind test plan', 'eng', 'opus', 'Writes the test plan from the requirements only.', 'docs/test-plan/', 'qa-planner', ['qa-planner']),
  P('spec-writer', 'Katib', 'Scribe', 'eng', 'sonnet', 'Tracking files before the build; records and docs after QA.', '*.md', 'katib', ['spec-writer']),
  P('web-builder', 'Ammar', 'Builder', 'eng', 'sonnet', 'Builds slice by slice to pass the locked test plan (web and iOS).', 'the app', 'ammar', ['web-builder', 'ios-builder']),
  P('debugger', 'Kashif', 'Debugger', 'eng', 'opus', 'Which build first, reproduce, prove the cause. Never fixes.', 'docs/debug/', 'kashif', ['debugger']),
  P('qa-tester', 'Mizan', 'QA', 'eng', 'opus', 'Runs the locked plan, performance included, and reviews the code.', 'docs/build/qa-report.md', 'mizan', ['qa-tester']),
  P('security-infra', 'Haris', 'Security & infra', 'eng', 'opus', 'Security and infrastructure review beside Mizan.', 'docs/build/security-report.md', 'haris', ['security-infra']),
  P('release-engineer', 'Release', 'Release engineer', 'eng', 'sonnet', 'PR, CI, version, merge, deploy, live check.', '—', 'release-engineer', ['release-engineer']),
];

/** Departments in chart order; row 2 is Engineering & Quality (Sahil leads it) and Growth. */
export const DEPTS: { id: DeptId; name: string; row: 1 | 2; people: string[] }[] = [
  { id: 'disc', name: 'Discovery', row: 1, people: ['market-validator', 'scope-prioritizer', 'product-planner', 'bayan'] },
  { id: 'ux', name: 'UX & Design', row: 1, people: ['flow-designer', 'ux-copywriter', 'ui-designer'] },
  { id: 'know', name: 'Knowledge', row: 1, people: ['knowledge-librarian'] },
  { id: 'pol', name: 'Policy & Rights', row: 1, people: ['policy-drafter'] },
  { id: 'dec', name: 'Decisions', row: 1, people: ['decision-arbiter'] },
  { id: 'eng', name: 'Engineering & Quality', row: 2, people: ['repo-scout', 'qa-planner', 'spec-writer', 'web-builder', 'debugger', 'qa-tester', 'security-infra', 'release-engineer'] },
  { id: 'grow', name: 'Growth', row: 2, people: [] },
];

export const personByKey = (key: string) => PEOPLE.find(p => p.key === key);
export const personForAgentType = (t: string) => PEOPLE.find(p => p.agentTypes.includes(t));
export const personForSkill = (s: string) => PEOPLE.find(p => p.skills.includes(s));
export const ORG_AGENT_TYPES = new Set(PEOPLE.flatMap(p => p.agentTypes));
export const ORG_SKILLS = new Set(PEOPLE.flatMap(p => p.skills));
export const deptName = (key: string) => key === 'director' ? 'Leadership' : DEPTS.find(d => d.people.includes(key) || (key === 'sahil' && d.id === 'eng'))?.name ?? '—';

/** One piece of org work: a subagent dispatch, or a lead/skill at work in a main session. */
export type OrgWork = {
  id: string;
  person: string;            // OrgPerson key
  sessionId: string;         // the Claude Code session that sent it (or ran the skill)
  agentId: string;           // that session's avatar: 'cc:' + sessionId
  buildingId: string;        // the sending session's building (where its desk is)
  project: string;           // what the work is on (the brief's project folder, else the session's building)
  task: string;
  model: string | null;      // the model it ran on (subagent meta), null for skills
  startedAt: string; updatedAt: string;
  state: 'working' | 'done' | 'stopped';
  result: string | null;     // the return block's STATUS line, when it gave one
  sentBy: string;            // Ra'id, Sahil, or the session's name
};

/** Active work per person, newest first, and the latest finished one. */
export function byPerson(work: OrgWork[]): Map<string, { active: OrgWork[]; recent: OrgWork[] }> {
  const m = new Map(PEOPLE.map(p => [p.key, { active: [] as OrgWork[], recent: [] as OrgWork[] }]));
  for (const w of [...work].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    const e = m.get(w.person); if (!e) continue;
    (w.state === 'working' ? e.active : e.recent).push(w);
  }
  return m;
}

/** Desk visitors: working subagent dispatches (not skills) grouped by the session that sent them. */
export function visitorsBySession(work: OrgWork[]): Map<string, OrgWork[]> {
  const m = new Map<string, OrgWork[]>();
  for (const w of work) {
    if (w.state !== 'working' || !personByKey(w.person)?.agentTypes.length) continue;
    (m.get(w.agentId) ?? m.set(w.agentId, []).get(w.agentId)!).push(w);
  }
  for (const xs of m.values()) xs.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  return m;
}

/** "claude-sonnet-5-5" → "sonnet 5.5"; anything else unchanged. */
export function shortModel(m: string | null | undefined): string {
  if (!m) return '';
  const x = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d+))?/.exec(m);
  return x ? `${x[1]} ${x[2]}${x[3] ? '.' + x[3] : ''}` : m;
}

/** 42 → "42 s", 600 → "10 min", 7200 → "2 h", 2 days → "2 d". */
export function span(sec: number): string {
  if (sec < 60) return `${Math.max(0, Math.round(sec))} s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  if (sec < 86400) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86400)} d`;
}

/** The STATUS (or Verdict) line of a role's reply (STANDARD §3), first sentence only, if it has one. */
export function statusOf(reply: string): string | null {
  const m = /^\s*[-*\s]*(?:STATUS|Verdict)\**\s*:\s*(.+)$/im.exec(reply);
  if (!m) return null;
  const t = m[1].replace(/\*+/g, '').trim().split(/(?<=\S)\.(?:\s|$)/)[0].trim();
  return t ? t.slice(0, 60) : null;
}
