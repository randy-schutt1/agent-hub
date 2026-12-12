import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { filterDirectorPlan, summarizeCurriculum } from '@/lib/dawah-director';
import type { BoardEntry } from '@/lib/dawah-validation-lead';
import type { Lesson } from '@/lib/dawah-strategy';

// Qayyim, the Director (Claude): leads Naqib (Research Manager), Mudabbir (Strategy Manager), and
// Mushrif (Validation Manager). Tracks Meccan Master Plan coverage across the 4 themes, surfaces
// human-scholar holds and escalations, and enforces chain of command + module readiness in code.

const IDS = {
  researchPlanId: 'naqib-plan',
  strategyPlanId: 'mudabbir-plan',
  validationPlanId: 'mushrif-plan',
  managers: [{ id: 'm1', name: 'Naqib' }, { id: 'm2', name: 'Mudabbir' }, { id: 'm3', name: 'Mushrif' }],
};

const entry = (id: string, theme: string, stage: BoardEntry['stage']): BoardEntry => ({
  id, order: Number(id.slice(1)) || 1, title: `Lesson ${id}`, theme, stage,
  unresolved: [], scholarReasons: [], missingCreoleQuran: [], creoleRevision: 0,
});

describe('pure checks: summarizeCurriculum and filterDirectorPlan', () => {
  it('computes Meccan 4-theme coverage, module readiness, and human-scholar holds', () => {
    const sum = summarizeCurriculum({
      scoutFiles: 2, dossiers: 2, unreadDossiers: ['d2.json'],
      entries: [
        entry('L1', 'who-god-is', 'ready-to-publish'),
        entry('L2', 'unseen', 'awaiting-scholar'),
        entry('L3', 'afterlife', 'not drafted'),
      ],
    });
    expect(sum.themeCoverage).toEqual({
      'who-god-is': { total: 1, published: 1 },
      unseen: { total: 1, published: 0 },
      afterlife: { total: 1, published: 0 },
      prophets: { total: 0, published: 0 },
    });
    expect(sum.strategy).toMatchObject({ undrafted: 1, hasWork: true });
    expect(sum.validation.hasWork).toBe(false);
    expect(sum.validation.scholarHolds.map(x => x.id)).toEqual(['L2']);
  });

  it('enforces chain of command and blocks idle/scholar-held modules', () => {
    const sum = summarizeCurriculum({
      scoutFiles: 1, dossiers: 1, unreadDossiers: [],
      entries: [entry('L1', 'who-god-is', 'awaiting-scholar')],
    });
    const res = filterDirectorPlan({
      brief: 'Push everything.',
      tasks: [
        { agent: 'Khatib', routine: 'khatib-scripts' }, // chain-of-command violation
        { agent: 'Baligh', message: 'Translate L1 now.' }, // non-manager message violation
        { agent: 'Mudabbir', routine: 'mudabbir-plan' }, // idle strategy
        { agent: 'Mushrif', routine: 'mushrif-plan' }, // scholar-held validation
        { agent: 'Naqib', routine: 'naqib-plan', note: 'Research prophets next.' }, // allowed!
      ],
    }, sum, IDS);
    expect(res.blocked).toHaveLength(4);
    expect(res.blocked[0].reason).toMatch(/chain of command/);
    expect(res.blocked[1].reason).toMatch(/chain of command/);
    expect(res.blocked[2].reason).toMatch(/no unread dossiers/);
    expect(res.blocked[3].reason).toMatch(/waiting on human scholar/);
    expect(res.cleanedJson.tasks).toEqual([{ agent: 'Naqib', routine: 'naqib-plan', note: 'Research prophets next.' }]);
  });
});

/* ---------- E2E: Qayyim directing Naqib, Mudabbir, Mushrif ---------- */

let home: string;
const root = () => path.join(home, 'curriculum');
const answer = (report: string, j: unknown) => `${report}\n\n\`\`\`json\n${JSON.stringify(j)}\n\`\`\`\n`;

const L1: Lesson = {
  id: 'L1', order: 1, title: 'Bondye se Youn', title_ht: 'Bondye se Youn', theme: 'who-god-is', goal: 'Know God is one.',
  starts_from: 'Bondye', path: ['Open', 'Signs', 'Reflect'], quran: [], bible_bridges: [], meets: [], cautions: [],
  words: { use: ['Bondye'], avoid: [] }, reflection: 'Who do you call on?', builds_on: [], supports: ['D1/F1'],
};
const L2: Lesson = { ...L1, id: 'L2', order: 2, title: 'The Unseen', theme: 'unseen' };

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

describe('Qayyim, the Director (E2E)', () => {
  beforeEach(async () => {
    home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-director-'));
    for (const d of ['curriculum/agents/shared', 'curriculum/agents/roles', 'curriculum/research/inbox', 'curriculum/research/dossiers', 'curriculum/strategy', 'curriculum/drafts/L2-the-unseen', 'answers']) {
      await fsp.mkdir(path.join(home, d), { recursive: true });
    }
    await fsp.writeFile(path.join(root(), 'agents/shared/mission.md'), '# The mission');
    await fsp.writeFile(path.join(root(), 'agents/roles/director.md'), '# Your role: the Director');
    await fsp.writeFile(path.join(root(), 'agents/roles/strategy-manager.md'), '# Strategy Manager');
    await fsp.writeFile(path.join(root(), 'research/inbox/2026-12-11-scout-r1.json'), JSON.stringify({ sources: [], excerpts: [] }));
    await fsp.writeFile(path.join(root(), 'research/dossiers/2026-12-11-scout-r1.json'), JSON.stringify({ findings: [] }));
    await fsp.writeFile(path.join(root(), 'research/dossiers/2026-12-12-scout-r2.json'), JSON.stringify({ findings: [] }));
    await fsp.writeFile(path.join(root(), 'strategy/series.json'), JSON.stringify({ run: 's1', series: { title: 'Bondye se Youn' }, lessons: [L1, L2] }));

    Object.assign(process.env, {
      AGENT_HUB_HOME: home,
      AGENT_HUB_CLAUDE_BIN: path.resolve(__dirname, 'fake-cli.mjs'),
      FAKE_ANSWER_DIR: path.join(home, 'answers'),
    });
    delete process.env.FAKE_MODE;
    delete process.env.FAKE_ANSWER_FILE;
  });

  afterEach(async () => {
    const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval> };
    if (g.__agentHubRoutineWatch) { clearInterval(g.__agentHubRoutineWatch); g.__agentHubRoutineWatch = undefined; }
    await new Promise(r => setTimeout(r, 2500));
    await fsp.rm(home, { recursive: true, force: true });
  });

  it('reads Meccan coverage, enforces chain of command & scholar gates, and dispatches Mudabbir cleanly', async () => {
    const m = await mods();
    const b = 'taqwa:haitian-dawah';
    const asg = async (id: string) => (await m.reserveAssignment(id, b, 'claude')).assignment;

    const qayyim = await m.createAgent({ name: 'Qayyim', provider: 'claude', persona: 'Director.' });
    const naqib = await m.createAgent({ name: 'Naqib', provider: 'claude', persona: 'Research Manager.', reportsTo: qayyim.id });
    const mudabbir = await m.createAgent({ name: 'Mudabbir', provider: 'claude', persona: 'Strategy Manager.', reportsTo: qayyim.id });
    const mushrif = await m.createAgent({ name: 'Mushrif', provider: 'claude', persona: 'Validation Manager.', reportsTo: qayyim.id });
    const khatib = await m.createAgent({ name: 'Khatib', provider: 'claude', persona: 'Scriptwriter.', reportsTo: mudabbir.id });

    await m.upsertRoutine({ id: 'naqib-plan', name: 'Research plan', kind: 'dawah-research-lead', mode: 'plan', agentId: naqib.id, assignmentId: (await asg(naqib.id)).id, buildingId: b, providers: ['claude'], roles: ['ethnographer'], maxTasks: 4, inboxDir: path.join(root(), 'research/inbox'), dossierDir: path.join(root(), 'research/dossiers'), brief: '# Research' });
    await m.upsertRoutine({ id: 'khatib-scripts', name: 'Scripts', kind: 'dawah-script', agentId: khatib.id, assignmentId: (await asg(khatib.id)).id, buildingId: b, providers: ['claude'], minutes: 12, rootDir: root(), brief: '# Script' });
    await m.upsertRoutine({ id: 'mudabbir-plan', name: 'Strategy plan', kind: 'dawah-strategy-lead', mode: 'plan', agentId: mudabbir.id, assignmentId: (await asg(mudabbir.id)).id, buildingId: b, providers: ['claude'], strategyRoutineId: 'murshid-strategy', scriptRoutineId: 'khatib-scripts', maxTasks: 4, maxRevisions: 1, rootDir: root(), brief: '# Strategy' });
    await m.upsertRoutine({ id: 'mushrif-plan', name: 'Validation plan', kind: 'dawah-validation-lead', agentId: mushrif.id, assignmentId: (await asg(mushrif.id)).id, buildingId: b, providers: ['claude'], scriptRoutineId: 'khatib-scripts', validateRoutineId: 'mutqin-validate', creoleRoutineId: 'baligh-creole', backcheckRoutineId: 'mutqin-backcheck', peerRoutineId: 'adib-peer-review', maxTasks: 4, rootDir: root(), brief: '# Validation' });
    await m.upsertRoutine({
      id: 'qayyim-plan', name: 'Curriculum direction', kind: 'dawah-director', agentId: qayyim.id, assignmentId: (await asg(qayyim.id)).id,
      buildingId: b, providers: ['claude'], strategyRoutineId: 'murshid-strategy', scriptRoutineId: 'khatib-scripts',
      researchPlanId: 'naqib-plan', strategyPlanId: 'mudabbir-plan', validationPlanId: 'mushrif-plan', maxTasks: 4, rootDir: root(), brief: '# Director',
    });

    // Seed L2 at awaiting-scholar (human scholar gate closed!) and L1 undrafted
    const draft2 = path.join(root(), 'drafts/L2-the-unseen/2026-12-11-d2.md');
    await fsp.writeFile(draft2, '# Draft L2');
    await fsp.writeFile(draft2.replace(/\.md$/, '.review.json'), JSON.stringify({ verdict: 'ready', status: 'ready-for-validation', summary: 'OK', checklist: {}, path: [], changes: [], for_validator: '' }));
    await fsp.writeFile(m.validationFile(draft2), JSON.stringify({ mode: 'english', verdict: 'pass', status: 'awaiting-scholar', summary: 'OK', references: [], unresolved: [{ kind: 'hadith', ref: 'Sahih Muslim 2577', key: 'hadith:Sahih Muslim 2577', reason: 'no source' }], issues: [], for_scholar: '', draft: draft2, run: 'v2', date: '2026-12-11', quran_sources: [], quran_ht_reachable: true }));
    await m.withLedger('khatib-scripts', l => { l.items = [{ kind: 'dawah-script', key: 'L2|the unseen', runId: 'd2', at: '2026-12-11T00:00:00Z', outcome: 'drafted', data: { file: draft2, revision: 0 } }]; });

    // Qayyim tries Khatib (blocked: chain of command), Mushrif (blocked: scholar hold), and Mudabbir (allowed!)
    await fsp.writeFile(path.join(home, 'answers/Qayyim.md'), answer('Prophets theme needs research; Strategy has work.', {
      brief: 'Keep Strategy moving.',
      tasks: [
        { agent: 'Khatib', routine: 'khatib-scripts' },
        { agent: 'Mushrif', routine: 'mushrif-plan' },
        { agent: 'Mudabbir', routine: 'mudabbir-plan' },
      ],
    }));
    await fsp.writeFile(path.join(home, 'answers/Mudabbir.md'), answer('Idle test.', { brief: 'Nothing.', tasks: [] }));

    await m.runRoutine('qayyim-plan');
    const runs = await settle(m, rs => rs.some(r => r.routine?.id === 'mudabbir-plan' && r.routine.processed === 'done'));
    const qRun = runs.find(r => r.routine?.id === 'qayyim-plan')!;
    expect(qRun.text).toContain('**prophets**: 0 planned, 0 ready to publish');
    expect(qRun.text).toContain('Waiting on HUMAN SCHOLAR (1)');
    expect(qRun.text).toContain('hadith:Sahih Muslim 2577');
    expect(qRun.text).not.toContain('khatib-scripts'); // direct-report contract hides specialist routines
    expect(qRun.routine).toMatchObject({ outcome: 'success', counts: { tasks: 1, refused: 2, scholarHolds: 1 } });
    expect(runs.some(r => r.routine?.id === 'mudabbir-plan')).toBe(true);
    expect(runs.some(r => r.routine?.id === 'khatib-scripts')).toBe(false);
    expect(runs.some(r => r.routine?.id === 'mushrif-plan')).toBe(false);
  });
});
