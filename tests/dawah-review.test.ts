import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkReview } from '@/lib/dawah-review';
import type { Lesson } from '@/lib/dawah-strategy';

// Mudabbir, the Strategy Manager (Claude): plans the Strategy team's work, and reviews every draft. His verdict
// must agree with what he found; a revise goes back to the Scriptwriter, who redrafts with the changes; after the
// revisions allowed a draft that still isn't ready goes to the owner. Drafting then runs on by itself.

const LESSON: Lesson = { id: 'L1', order: 1, title: 'Bondye se Youn', title_ht: 'Bondye se Youn', theme: 'who-god-is', goal: 'Know God is one.', starts_from: 'Bondye as Creator',
  path: ['Open with Bondye', 'Signs in creation', 'His mercy'], quran: ['Qur’an 112:1-4 (to verify)'], bible_bridges: [], meets: [], cautions: [],
  words: { use: ['Bondye'], avoid: [] }, reflection: 'Who do you call on?', builds_on: [], supports: ['D1/F1'] };
const SECTIONS = [
  { name: 'Opening', text: 'My brothers and sisters, you already call Him Bondye.' },
  { name: 'The signs', text: 'Look at the sky over Port-au-Prince. [QURAN 112:1-4] He is One.' },
  { name: 'Reflection', text: 'Tonight, when you are afraid, who will you call on?' },
];
const ALL = { bridge: true, path: true, reflection: true, scope: true, tone: true, scripture: true };
const PATH = [{ step: 1, section: 'Opening' }, { step: 2, section: 'the signs' }, { step: 3, section: 'Reflection' }];
const ctx = (revision = 0) => ({ lesson: LESSON, sections: SECTIONS, revision, maxRevisions: 2 });

describe('checking a review', () => {
  it('passes a ready draft to the Validator, matching section names loosely', () => {
    const r = checkReview({ verdict: 'Ready', summary: 'Warm and clear.', checklist: ALL, path: PATH, changes: [], for_validator: 'Check 112:1-4.' }, ctx());
    if ('fail' in r) throw new Error(r.fail);
    expect(r.review).toMatchObject({ verdict: 'ready', status: 'ready-for-validation', for_validator: 'Check 112:1-4.' });
    expect(r.review.path.map(p => p.section)).toEqual(['Opening', 'The signs', 'Reflection']);
    expect(r.notes).toEqual([]);
  });
  it('turns a "ready" into a revise when his own checklist or path says otherwise, and sends what he found back', () => {
    const r = checkReview({ verdict: 'ready', checklist: { ...ALL, tone: false }, path: PATH.slice(0, 2) }, ctx());
    if ('fail' in r) throw new Error(r.fail);
    expect(r.review.status).toBe('revise');
    expect(r.review.checklist).toMatchObject({ tone: false, path: false });
    expect(r.review.changes.map(c => c.ask)).toEqual([expect.stringMatching(/^Carry every step/), expect.stringMatching(/^Keep the tone warm/), 'Add step 3 of the path: His mercy']);
    expect(r.notes).toEqual(['path → not met: no section carries step 3', 'ready → revise: path not met, tone not met']);
  });
  it('keeps only changes on real sections, drops a quote that isn’t in the draft, and catches a missing question', () => {
    const sections = [...SECTIONS.slice(0, 2), { name: 'Close', text: 'Go in peace.' }];
    const r = checkReview({ verdict: 'revise', checklist: ALL, path: [...PATH.slice(0, 2), { step: 3, section: 'Close' }], changes: [
      { section: 'The signs', quote: 'Look at the sky over Port-au-Prince', ask: 'Name the mountains too.' },
      { section: 'Opening', quote: 'words he never wrote', ask: 'Greet them as neighbours.' },
      { section: 'Nowhere', quote: '', ask: 'Lost.' },
    ] }, { ...ctx(), sections });
    if ('fail' in r) throw new Error(r.fail);
    expect(r.review.changes).toEqual([
      { section: 'The signs', quote: 'Look at the sky over Port-au-Prince', ask: 'Name the mountains too.' },
      { section: 'Opening', quote: '', ask: 'Greet them as neighbours.' },
      { section: '', quote: '', ask: expect.stringMatching(/^End with the lesson’s reflection/) },
    ]);
    expect(r.notes).toEqual(['reflection → not met: the last section asks no question', 'the quote for “Opening” isn’t in that section; kept the change without it', 'a change for “Nowhere” was dropped: no such section']);
  });
  it('sends a draft to the owner after the revisions allowed; refuses a verdict it can’t use', () => {
    const r = checkReview({ verdict: 'revise', checklist: ALL, path: PATH, changes: [{ section: 'Opening', ask: 'Warmer.' }] }, ctx(2));
    if ('fail' in r) throw new Error(r.fail);
    expect(r.review.status).toBe('needs-owner');
    expect(checkReview({ verdict: 'maybe' }, ctx())).toMatchObject({ fail: expect.stringMatching(/must be ready or revise/) });
    expect(checkReview({ verdict: 'revise', checklist: ALL, path: PATH, changes: [{ section: 'Nowhere', ask: 'x' }] }, ctx())).toMatchObject({ fail: expect.stringMatching(/no change names a real section/) });
  });
});

let home: string;
const root = () => path.join(home, 'curriculum');
async function mods() {
  vi.resetModules();
  return { ...await import('@/lib/server/roster'), ...await import('@/lib/server/routines'), ...await import('@/lib/server/runs'), ...await import('@/lib/server/team') };
}
type M = Awaited<ReturnType<typeof mods>>;
async function settle(m: M, until: (runs: Awaited<ReturnType<M['listRuns']>>) => boolean = () => true) {
  for (let i = 0; i < 600; i++) {
    await m.finishRoutineRuns();
    await m.tickTeam();
    const runs = await m.listRuns();
    if (runs.every(r => r.status !== 'running' && (!r.routine || r.routine.processed === 'done')) && until(runs)) return runs;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('did not settle: ' + JSON.stringify((await m.listRuns()).map(r => [r.id, r.routine?.id, r.status, r.routine?.processed])));
}
const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ');
const SCRIPT = { lesson: 'L1', title: 'God Is One', sections: [
  { name: 'Opening', text: `My brothers and sisters, you already call Him Bondye. ${words(500)}` },
  { name: 'The signs', text: `Look at the sky over Port-au-Prince. [QURAN 112:1-4] ${words(500)}` },
  { name: 'Reflection', text: `His mercy is near. ${words(500)} Tonight, who will you call on?` },
] };
const answer = (report: string, j: unknown) => `${report}\n\n\`\`\`json\n${JSON.stringify(j)}\n\`\`\`\n`;
const reviewsOf = async () => {
  const out: Record<string, unknown>[] = [];
  for (const d of await fsp.readdir(path.join(root(), 'drafts')).catch(() => [] as string[]))
    for (const f of (await fsp.readdir(path.join(root(), 'drafts', d))).filter(x => x.endsWith('.review.json'))) out.push({ dir: d, ...JSON.parse(await fsp.readFile(path.join(root(), 'drafts', d, f), 'utf8')) });
  return out.sort((a, b) => String(a.dir).localeCompare(String(b.dir)) || Number(a.revision) - Number(b.revision)); // files are named by run id, not in order
};

beforeEach(async () => {
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-review-'));
  for (const d of ['agents/shared', 'agents/roles', 'research/dossiers', 'research/inbox', 'strategy', 'answers']) await fsp.mkdir(path.join(home, d === 'answers' ? d : `curriculum/${d}`), { recursive: true });
  await fsp.writeFile(path.join(root(), 'agents/shared/mission.md'), '# The mission');
  await fsp.writeFile(path.join(root(), 'agents/roles/scriptwriter.md'), '# Your role: the Scriptwriter');
  await fsp.writeFile(path.join(root(), 'agents/roles/strategy-manager.md'), '# Your role: the Strategy Manager');
  await fsp.writeFile(path.join(root(), 'research/dossiers/2026-12-11-scout-r1.json'), JSON.stringify({ findings: [{ id: 'F1', finding: 'Bondye is the shared word for the one Creator.' }] }));
  await fsp.writeFile(path.join(root(), 'research/dossiers/2026-12-12-scout-r2.json'), JSON.stringify({ findings: [{ id: 'F1', finding: 'Night fear.' }] }));
  await fsp.writeFile(path.join(root(), 'strategy/series.json'), JSON.stringify({ run: 's1', series: { title: 'Bondye se Youn' }, dossiers: { D1: '2026-12-11-scout-r1.json' },
    lessons: [LESSON, { ...LESSON, id: 'L2', order: 2, title: 'The Unseen', theme: 'unseen' }] }));
  await fsp.writeFile(path.join(home, 'answers', 'Khatib.md'), answer('# God Is One', SCRIPT));
  Object.assign(process.env, { AGENT_HUB_HOME: home, AGENT_HUB_CLAUDE_BIN: path.resolve(__dirname, 'fake-cli.mjs'), FAKE_ANSWER_DIR: path.join(home, 'answers'), FAKE_ARGS_FILE: path.join(home, 'args.json') });
  delete process.env.FAKE_MODE; delete process.env.FAKE_ANSWER_FILE;
});
afterEach(async () => {
  const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval> };
  if (g.__agentHubRoutineWatch) { clearInterval(g.__agentHubRoutineWatch); g.__agentHubRoutineWatch = undefined; }
  await new Promise(r => setTimeout(r, 2500)); // let a delayed review start (2 s) finish before the store goes
  await fsp.rm(home, { recursive: true, force: true });
});

async function team(m: M) {
  const boss = await m.createAgent({ name: 'Mudabbir', provider: 'claude', persona: 'Strategy Manager.' });
  const asg = async (id: string) => (await m.reserveAssignment(id, 'taqwa:haitian-dawah', 'claude')).assignment;
  const murshid = await m.createAgent({ name: 'Murshid', provider: 'claude', persona: 'Strategist.', reportsTo: boss.id });
  const khatib = await m.createAgent({ name: 'Khatib', provider: 'claude', persona: 'Scriptwriter.', reportsTo: boss.id });
  const b = 'taqwa:haitian-dawah';
  await m.upsertRoutine({ id: 'murshid-strategy', name: 'Lesson series', kind: 'dawah-strategy', agentId: murshid.id, assignmentId: (await asg(murshid.id)).id, buildingId: b, providers: ['claude'], rootDir: root(), brief: '# Strategy' });
  await m.upsertRoutine({ id: 'khatib-scripts', name: 'Lesson scripts', kind: 'dawah-script', agentId: khatib.id, assignmentId: (await asg(khatib.id)).id, buildingId: b, providers: ['claude'], minutes: 12, rootDir: root(), brief: '# Script brief' });
  const ba = await asg(boss.id);
  for (const mode of ['plan', 'review'] as const) await m.upsertRoutine({ id: `mudabbir-${mode}`, name: mode === 'plan' ? 'Strategy plan' : 'Draft review', kind: 'dawah-strategy-lead', mode,
    agentId: boss.id, assignmentId: ba.id, buildingId: b, providers: ['claude'], strategyRoutineId: 'murshid-strategy', scriptRoutineId: 'khatib-scripts', maxTasks: 4, maxRevisions: 1, rootDir: root(), brief: '# Strategy Manager' });
}

describe('the Strategy Manager', () => {
  it('reviews each draft by itself, sends one back, gets the revision, and keeps drafting until every lesson is ready', async () => {
    const m = await mods();
    await team(m);
    // first review: he says ready but maps no section to step 3, so it goes back
    await fsp.writeFile(path.join(home, 'answers', 'Mudabbir.md'), answer('Good opening.', { verdict: 'ready', checklist: ALL, path: PATH.slice(0, 2), changes: [] }));
    await expect(m.runRoutine('mudabbir-review')).rejects.toThrow(/No draft is waiting for review/);
    await m.runRoutine('khatib-scripts');
    let runs = await settle(m, rs => rs.some(r => r.routine?.id === 'mudabbir-review' && r.routine.processed === 'done'));
    const first = runs.find(r => r.routine?.id === 'mudabbir-review')!;
    expect(first.routine).toMatchObject({ trigger: 'dispatch', outcome: 'success' });
    expect(first.text).toContain('You are Mudabbir, the Strategy Manager');
    expect(first.text).toContain('## The draft to review (first draft');
    expect((await reviewsOf())[0]).toMatchObject({ agent: 'strategy-manager', status: 'revise', changes: [{ ask: expect.stringMatching(/^Carry every step/) }, { ask: 'Add step 3 of the path: His mercy' }] });

    // from here on he passes them; the revision and lesson 2 come by themselves
    await fsp.writeFile(path.join(home, 'answers', 'Mudabbir.md'), answer('Ready.', { verdict: 'ready', checklist: ALL, path: PATH, changes: [] }));
    runs = await settle(m, rs => rs.filter(r => r.routine?.id === 'mudabbir-review' && r.routine.processed === 'done').length === 3);
    const drafts = runs.filter(r => r.routine?.id === 'khatib-scripts').sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    expect(drafts.length).toBe(3);
    expect(drafts[1].routine!.trigger).toBe('dispatch');
    expect(drafts[1].text).toContain('## This is revision 1: the Strategy Manager sent your last draft back');
    expect(drafts[1].text).toContain('- Add step 3 of the path: His mercy');
    expect(drafts[1].text).toContain('### Your last draft');
    expect(drafts[2].text).toContain('2. The Unseen (unseen)  ← this run');
    const reviews = runs.filter(r => r.routine?.id === 'mudabbir-review').sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    expect(reviews[1].text).toContain('## Your last review of this lesson (revision 0)');
    expect((await reviewsOf()).map(r => [r.revision, r.status])).toEqual([[0, 'revise'], [1, 'ready-for-validation'], [0, 'ready-for-validation']]);
    // nothing left: Khatib has no lesson to draft, the review nothing to review
    await expect(m.runRoutine('khatib-scripts')).rejects.toThrow(/No lesson needs a draft/);
  });

  it('plans from where the series stands; he can’t hand his own review out', async () => {
    const m = await mods();
    await team(m);
    await fsp.writeFile(path.join(home, 'answers', 'Mudabbir.md'), answer('Drafting starts.', { brief: 'Draft the series', tasks: [
      { agent: 'Khatib', routine: 'khatib-scripts' }, { agent: 'Mudabbir', routine: 'mudabbir-review' }] }));
    await fsp.writeFile(path.join(home, 'answers', 'Khatib.md'), 'no json'); // his run fails; only the plan matters here
    await m.runRoutine('mudabbir-plan');
    const runs = await settle(m, rs => rs.length >= 2);
    const plan = runs.find(r => r.routine?.id === 'mudabbir-plan')!;
    expect(plan.text).toContain('- 2026-12-12-scout-r2.json: **not read by the Strategist yet**');
    expect(plan.text).toContain('- 1. L1 “Bondye se Youn” (who-god-is): not drafted');
    expect(plan.text).toContain('- Khatib (reports to Mudabbir)');
    expect(plan.routine).toMatchObject({ outcome: 'success', counts: { tasks: 1, refused: 1 } });
    expect((await m.readPlans()).plans[0].tasks.map(t => [t.agentName ?? t.agent, t.state])).toEqual([['Khatib', expect.stringMatching(/started|done|failed/)], ['Mudabbir', 'refused']]);
  });
});
