import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { filterValidationPlan, summarizeValidationBoard, type BoardEntry } from '@/lib/dawah-validation-lead';
import type { Lesson } from '@/lib/dawah-strategy';

// Mushrif, the Validation Manager (Gemini / Antigravity): leads Mutqin, Baligh and Adib, reads the full
// validation board via validationStates(), surfaces every human-scholar hold and escalation, and dispatches
// only routines whose pre-stage queue actually has work (blocks jumping the human scholar gate in code).

const IDS = {
  validateRoutineId: 'mutqin-validate',
  creoleRoutineId: 'baligh-creole',
  backcheckRoutineId: 'mutqin-backcheck',
  peerRoutineId: 'adib-peer-review',
};

const entry = (id: string, stage: BoardEntry['stage'], extra: Partial<BoardEntry> = {}): BoardEntry => ({
  id, order: Number(id.slice(1)) || 1, title: `Lesson ${id}`, theme: 'who-god-is', stage,
  unresolved: [], scholarReasons: [], missingCreoleQuran: [], creoleRevision: 0, ...extra,
});

describe('pure checks: summarizeValidationBoard and filterValidationPlan', () => {
  it('groups lessons by actionable queue, scholar holds, escalations, published and upstream', () => {
    const board = summarizeValidationBoard([
      entry('L1', 'awaiting-validation'),
      entry('L2', 'awaiting-scholar', { unresolved: ['hadith:Sahih Muslim 2577'] }),
      entry('L3', 'scholar-approved'),
      entry('L4', 'revise-creole', { creoleRevision: 2 }), // hit cap → escalation
      entry('L5', 'awaiting-backcheck'),
      entry('L6', 'ready-for-peer-review'),
      entry('L7', 'ready-to-publish'),
      entry('L8', 'not drafted'),
    ], 2);
    expect(board.queues.englishValidation.map(x => x.id)).toEqual(['L1']);
    expect(board.scholarHolds.map(x => x.id)).toEqual(['L2']);
    expect(board.queues.creole.map(x => x.id)).toEqual(['L3']);
    expect(board.escalations.map(x => x.id)).toEqual(['L4']);
    expect(board.queues.backcheck.map(x => x.id)).toEqual(['L5']);
    expect(board.queues.peerReview.map(x => x.id)).toEqual(['L6']);
    expect(board.published.map(x => x.id)).toEqual(['L7']);
    expect(board.upstream.map(x => x.id)).toEqual(['L8']);
  });

  it('blocks dispatching Baligh, back-check or peer review when their queues are empty (human scholar gate)', () => {
    const board = summarizeValidationBoard([
      entry('L1', 'awaiting-scholar', { unresolved: ['hadith:Sahih Muslim 2577'] }),
      entry('L2', 'awaiting-validation'),
    ]);
    const res = filterValidationPlan({
      brief: 'Try to move everything.',
      tasks: [
        { agent: 'Baligh', routine: 'baligh-creole' },
        { agent: 'Mutqin', routine: 'mutqin-backcheck', after: 0 },
        { agent: 'Mutqin', routine: 'mutqin-validate' },
      ],
    }, board, IDS);
    expect(res.blocked).toHaveLength(2);
    expect(res.blocked[0].reason).toMatch(/human scholar gate is closed/);
    expect(res.cleanedJson.tasks).toEqual([{ agent: 'Mutqin', routine: 'mutqin-validate' }]);
  });

  it('re-indexes valid chained tasks when an earlier unrelated task is blocked', () => {
    const board = summarizeValidationBoard([entry('L1', 'scholar-approved'), entry('L2', 'awaiting-backcheck')]);
    const res = filterValidationPlan({
      brief: 'Run ready stages.',
      tasks: [
        { agent: 'Adib', routine: 'adib-peer-review' }, // blocked (index 0)
        { agent: 'Baligh', routine: 'baligh-creole' }, // kept → 0
        { agent: 'Mutqin', routine: 'mutqin-backcheck', after: 1 }, // kept → after: 0
      ],
    }, board, IDS);
    expect(res.blocked).toHaveLength(1);
    expect(res.cleanedJson.tasks).toEqual([
      { agent: 'Baligh', routine: 'baligh-creole' },
      { agent: 'Mutqin', routine: 'mutqin-backcheck', after: 0 },
    ]);
  });
});

/* ---------- E2E: Mushrif on Antigravity (fake-agy.mjs) enforcing scholar gate + dispatching ready work ---------- */

let home: string;
const root = () => path.join(home, 'curriculum');
const answer = (report: string, j: unknown) => `${report}\n\n\`\`\`json\n${JSON.stringify(j)}\n\`\`\`\n`;

const LESSON: Lesson = {
  id: 'L1', order: 1, title: 'Bondye se Youn', title_ht: 'Bondye se Youn', theme: 'who-god-is', goal: 'Know God is one.',
  starts_from: 'Bondye as Creator', path: ['Open', 'Tawhid', 'Reflection'], quran: [],
  bible_bridges: [], meets: [], cautions: [], words: { use: ['Bondye'], avoid: [] }, reflection: 'Who do you call on?', builds_on: [], supports: ['D1/F1'],
};

async function mods() {
  vi.resetModules();
  return {
    ...await import('@/lib/server/roster'),
    ...await import('@/lib/server/routines'),
    ...await import('@/lib/server/runs'),
    ...await import('@/lib/server/team'),
    ...await import('@/lib/server/kinds/dawah-validate'),
  };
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

describe('Mushrif, the Validation Manager (E2E)', () => {
  beforeEach(async () => {
    home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-valmgr-'));
    for (const d of ['curriculum/agents/shared', 'curriculum/agents/roles', 'curriculum/research', 'curriculum/reference', 'curriculum/strategy', 'curriculum/drafts/L1-bondye-se-youn', 'answers']) {
      await fsp.mkdir(path.join(home, d), { recursive: true });
    }
    await fsp.writeFile(path.join(root(), 'agents/shared/mission.md'), '# The mission');
    await fsp.writeFile(path.join(root(), 'agents/roles/validation-manager.md'), '# Your role: the Validation Manager');
    await fsp.writeFile(path.join(root(), 'agents/roles/creole-linguist.md'), '# Creole Linguist');
    await fsp.writeFile(path.join(root(), 'strategy/series.json'), JSON.stringify({ run: 's1', series: { title: 'Bondye se Youn' }, lessons: [LESSON] }));
    await fsp.writeFile(path.join(root(), 'research/glossary.json'), JSON.stringify({ version: 1, entries: [] }));
    await fsp.writeFile(path.join(root(), 'reference/vokabile-seed.tsv'), 'phase\tcategory\tarabic\ttransliteration\tkreyol\texplanation\n');

    Object.assign(process.env, {
      AGENT_HUB_HOME: home,
      AGENT_HUB_CLAUDE_BIN: path.resolve(__dirname, 'fake-cli.mjs'),
      AGENT_HUB_AGY_BIN: path.resolve(__dirname, 'fake-agy.mjs'),
      FAKE_ANSWER_DIR: path.join(home, 'answers'),
    });
    delete process.env.FAKE_MODE;
    delete process.env.FAKE_ANSWER_FILE;
  });

  afterEach(async () => {
    const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval> };
    if (g.__agentHubRoutineWatch) { clearInterval(g.__agentHubRoutineWatch); g.__agentHubRoutineWatch = undefined; }
    await new Promise(r => setTimeout(r, 2500));
    delete process.env.AGENT_HUB_AGY_BIN;
    await fsp.rm(home, { recursive: true, force: true });
  });

  it('blocks dispatching Baligh while the human scholar gate is closed, then dispatches cleanly once signed off', async () => {
    const m = await mods();
    const b = 'taqwa:haitian-dawah';
    const asg = async (id: string, p: 'claude' | 'antigravity' = 'claude') => (await m.reserveAssignment(id, b, p)).assignment;

    const mushrif = await m.createAgent({ name: 'Mushrif', provider: 'antigravity', persona: 'Validation Manager.' });
    const mutqin = await m.createAgent({ name: 'Mutqin', provider: 'claude', persona: 'Validator.', reportsTo: mushrif.id });
    const baligh = await m.createAgent({ name: 'Baligh', provider: 'claude', persona: 'Linguist.', reportsTo: mushrif.id });
    const adib = await m.createAgent({ name: 'Adib', provider: 'claude', persona: 'Peer Reviewer.', reportsTo: mushrif.id });

    const ma = await asg(mutqin.id);
    await m.upsertRoutine({ id: 'mutqin-validate', name: 'English validation', kind: 'dawah-validate', mode: 'english', agentId: mutqin.id, assignmentId: ma.id, buildingId: b, providers: ['claude'], scriptRoutineId: 'khatib-scripts', rootDir: root(), brief: '# Validate' });
    await m.upsertRoutine({ id: 'mutqin-backcheck', name: 'Back-check', kind: 'dawah-validate', mode: 'back-check', agentId: mutqin.id, assignmentId: ma.id, buildingId: b, providers: ['claude'], scriptRoutineId: 'khatib-scripts', rootDir: root(), brief: '# Back-check' });
    await m.upsertRoutine({ id: 'baligh-creole', name: 'Kreyòl transcreation', kind: 'dawah-creole', agentId: baligh.id, assignmentId: (await asg(baligh.id)).id, buildingId: b, providers: ['claude'], scriptRoutineId: 'khatib-scripts', maxRevisions: 2, rootDir: root(), brief: '# Creole' });
    await m.upsertRoutine({ id: 'adib-peer-review', name: 'Peer review', kind: 'dawah-peer-review', agentId: adib.id, assignmentId: (await asg(adib.id)).id, buildingId: b, providers: ['claude'], scriptRoutineId: 'khatib-scripts', maxRevisions: 2, rootDir: root(), brief: '# Peer' });
    await m.upsertRoutine({
      id: 'mushrif-plan', name: 'Validation plan', kind: 'dawah-validation-lead', agentId: mushrif.id, assignmentId: (await asg(mushrif.id, 'antigravity')).id,
      buildingId: b, providers: ['antigravity'], model: 'gemini-4-neon-high', scriptRoutineId: 'khatib-scripts', ...IDS, maxTasks: 6, rootDir: root(), brief: '# Validation Manager',
    });

    // Seed L1 at awaiting-scholar (gate closed!)
    const draftMd = path.join(root(), 'drafts/L1-bondye-se-youn/2026-12-11-d1.md');
    await fsp.writeFile(draftMd, '# Draft');
    await fsp.writeFile(draftMd.replace(/\.md$/, '.json'), JSON.stringify({ lesson: 'L1', title: 'Bondye se Youn', minutes: 12, sections: [{ name: 'A', text: 'One.' }, { name: 'B', text: 'Two.' }, { name: 'C', text: 'Three?' }] }));
    await fsp.writeFile(draftMd.replace(/\.md$/, '.review.json'), JSON.stringify({ verdict: 'ready', status: 'ready-for-validation', summary: 'OK', checklist: {}, path: [], changes: [], for_validator: '' }));
    await fsp.writeFile(m.validationFile(draftMd), JSON.stringify({ mode: 'english', verdict: 'pass', status: 'awaiting-scholar', summary: 'OK', references: [], unresolved: [{ kind: 'hadith', ref: 'Sahih Muslim 2577', key: 'hadith:Sahih Muslim 2577', reason: 'no source' }], issues: [], for_scholar: '', draft: draftMd, run: 'v1', date: '2026-12-11', quran_sources: [], quran_ht_reachable: true }));
    await fsp.writeFile(m.validatedFile(draftMd), JSON.stringify({ agent: 'quranic-validator', lesson: 'L1', title: 'Bondye se Youn', draft: path.basename(draftMd), validationRun: 'v1', date: '2026-12-11', status: 'awaiting-scholar', sections: [{ name: 'A', text: 'One.' }, { name: 'B', text: 'Two.' }, { name: 'C', text: 'Three?' }], unresolved: [] }));
    await m.withLedger('khatib-scripts', l => { l.items = [{ kind: 'dawah-script', key: 'L1|bondye se youn', runId: 'd1', at: '2026-12-11T00:00:00Z', outcome: 'drafted', data: { file: draftMd, revision: 0 } }]; });

    // Run 1: Mushrif tries to dispatch Baligh anyway (plus self) — BOTH must be blocked!
    await fsp.writeFile(path.join(home, 'answers/validation.md'), answer('Trying Baligh.', {
      brief: 'Attempt push.',
      tasks: [{ agent: 'Baligh', routine: 'baligh-creole' }, { agent: 'Mushrif', routine: 'mushrif-plan' }],
    }));
    await m.runRoutine('mushrif-plan');
    let runs = await settle(m);
    const p1 = runs.find(r => r.routine?.id === 'mushrif-plan')!;
    expect(p1.text).toContain('Waiting on HUMAN SCHOLAR');
    expect(p1.text).toContain('hadith:Sahih Muslim 2577');
    expect(p1.routine).toMatchObject({ outcome: 'success', counts: { tasks: 0, refused: 2, scholarHolds: 1 } });
    expect(runs.some(r => r.routine?.id === 'baligh-creole')).toBe(false);

    // Human scholar signs off → Run 2 dispatches Baligh cleanly!
    await fsp.writeFile(m.scholarFile(draftMd), JSON.stringify({ approved: true, scholar: 'Imam Jean', date: '2026-12-11', draft: path.basename(draftMd), validationRun: 'v1', resolved_refs: { 'hadith:Sahih Muslim 2577': 'Approved text' }, removed_refs: [], creole_overrides: {}, notes: '' }));
    await fsp.writeFile(path.join(home, 'answers/Baligh.md'), 'no json'); // only testing dispatch here
    await fsp.writeFile(path.join(home, 'answers/validation.md'), answer('Scholar signed off; start Baligh.', {
      brief: 'Transcreate L1.',
      tasks: [{ agent: 'Baligh', routine: 'baligh-creole' }],
    }));
    await m.runRoutine('mushrif-plan');
    runs = await settle(m, rs => rs.some(r => r.routine?.id === 'baligh-creole'));
    const p2 = runs.filter(r => r.routine?.id === 'mushrif-plan').sort((a, b) => a.startedAt.localeCompare(b.startedAt))[1]!;
    expect(p2.routine).toMatchObject({ outcome: 'success', counts: { tasks: 1, refused: 0, scholarHolds: 0 } });
    expect(runs.some(r => r.routine?.id === 'baligh-creole')).toBe(true);
  });
});
