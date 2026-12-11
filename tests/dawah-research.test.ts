import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkInsights, type ScoutRecords } from '@/lib/dawah-research';
import type { BatchSource } from '@/lib/scout';

// The Ethnographer (Fahim): reads the Scout's newest records and their transcripts, writes Insights.
// Agent Hub keeps an Insight only if its evidence exists, corrects "several" when all evidence is one
// source, keeps new excerpts only if they are in a transcript, and reads each Scout file once.

const SEGS = [
  { start: 0, end: 8, text: 'Pa san Jezi, tout lwa ak tout demon dwe soti!' },
  { start: 8, end: 16, text: 'Lè w gen pwoblèm papye, se Bondye ki pou ba ou viza a.' },
];
const URL1 = 'https://www.youtube.com/watch?v=k1', URL2 = 'https://www.youtube.com/watch?v=k2';
const src = (id: string, url: string) => ({ id, kind: 'video', title: `Sermon ${id}`, speaker: 'Pastè', ministry: 'Legliz', tradition: 'pentecostal', place: null, audience: 'diaspora',
  languages: ['ht'], published: '2025-01-01', url, platform: 'youtube', duration_min: 30, transcript: 'machine-transcript', reviewed: 'full', topics: ['deliverance'], why: '', notes: null });
const SCOUT: ScoutRecords = {
  brief: 'b', sources: [src('S1', URL1), src('S2', URL2)] as ScoutRecords['sources'],
  excerpts: [
    { id: 'E1', source: 'S1', where: '00:00-00:08', lang: 'ht', text: 'Pa san Jezi, tout lwa ak tout demon dwe soti!', gloss_en: '', topics: [], scripture_cited: [], heard_as: 'machine-transcript', confidence: 'medium' },
    { id: 'E2', source: 'S2', where: '00:00-00:05', lang: 'ht', text: 'Bondye ap delivre w', gloss_en: '', topics: [], scripture_cited: [], heard_as: 'machine-transcript', confidence: 'medium' },
  ],
};
const ANSWER = {
  agent: 'ethnographer', brief: 'b',
  insights: [
    { id: 'I101', type: 'felt-need', claim: 'Protection from evil spirits is a core need.', evidence: ['E1', 'E2'], spread: 'several', confidence: 'high', for_teaching: 'Start from Allah as the only protector.' },
    { id: 'I102', type: 'felt-need', claim: 'Papers and visas are prayed for.', evidence: ['E101', 'E1'], spread: 'pervasive', confidence: 'medium', for_teaching: 'Provision comes from God.' },
    { id: 'I103', type: 'divergence', claim: 'Wrong role type', evidence: ['E1'] },
    { id: 'I104', type: 'belief', claim: 'Made-up evidence', evidence: ['E99', 'S7'] },
    { id: 'I105', type: 'bridge-point', claim: 'Belief in one Creator.', evidence: ['S2', 'E77'], spread: 'one-source', confidence: 'medium', for_teaching: 'Shared ground.' },
  ],
  excerpts: [
    { id: 'E101', source: 'S1', text: 'se Bondye ki pou ba ou viza a', gloss_en: 'it is God who gives you the visa', confidence: 'high' },
    { id: 'E102', source: 'S1', text: 'Mizilman yo se moun ki bon anpil', gloss_en: 'invented' },
    { id: 'E5', source: 'S1', text: 'tout lwa ak tout demon dwe soti', gloss_en: 'wrong range' },
  ],
};

describe('checking insights', () => {
  it('keeps insights with real evidence, corrects the spread, keeps only transcript quotes', () => {
    const ts: BatchSource[] = [{ sid: 'S1', key: 'youtube:k1', url: URL1, title: 't', channel: null, published: null, durationMin: 30, platform: 'youtube', transcript: 'machine-transcript', lang: 'ht', candidate: { url: URL1 }, segments: SEGS }];
    const r = checkInsights(ANSWER, 'ethnographer', SCOUT, ts, { maxNewExcerptsPerSource: 2 });
    expect(r.excerpts.map(e => [e.id, e.text, e.where])).toEqual([['E101', 'se Bondye ki pou ba ou viza a.', '00:08-00:16']]);
    expect(r.insights.map(i => [i.id, i.spread, i.evidence, i.by])).toEqual([
      ['I101', 'several', ['E1', 'E2'], 'ethnographer'],
      ['I102', 'one-source', ['E101', 'E1'], 'ethnographer'], // both from S1
      ['I105', 'one-source', ['S2'], 'ethnographer'],
    ]);
    expect(r.rejected.map(x => x.id)).toEqual(['E5', 'E102', 'I103', 'I104']);
    expect(r.notes.map(n => n.id)).toEqual(['I102', 'I105']);
  });
});

let home: string;
async function mods() {
  vi.resetModules();
  return { ...await import('@/lib/server/roster'), ...await import('@/lib/server/routines'), ...await import('@/lib/server/runs'), ...await import('@/lib/server/routine-store'), ...await import('@/lib/server/scout') };
}
type M = Awaited<ReturnType<typeof mods>>;
async function settle(m: M) {
  for (let i = 0; i < 300; i++) {
    await m.finishRoutineRuns();
    const runs = await m.listRuns();
    if (runs.every(r => r.status !== 'running' && (!r.routine || r.routine.processed === 'done'))) return runs;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('did not settle');
}

beforeEach(async () => {
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-eth-'));
  await fsp.mkdir(path.join(home, 'answers')); await fsp.mkdir(path.join(home, 'inbox'));
  await fsp.writeFile(path.join(home, 'answers', 'analysis.md'), `## Felt needs\n- protection\n\n\`\`\`json\n${JSON.stringify(ANSWER)}\n\`\`\`\n`);
  await fsp.writeFile(path.join(home, 'inbox', '2026-12-11-scout-aaaa1111.json'), JSON.stringify(SCOUT));
  Object.assign(process.env, { AGENT_HUB_HOME: home, AGENT_HUB_AGY_BIN: path.resolve(__dirname, 'fake-agy.mjs'), FAKE_ANSWER_DIR: path.join(home, 'answers'), FAKE_ARGS_FILE: path.join(home, 'args') });
  delete process.env.AGENT_HUB_AGY_MODEL;
});
afterEach(async () => {
  const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval> };
  if (g.__agentHubRoutineWatch) { clearInterval(g.__agentHubRoutineWatch); g.__agentHubRoutineWatch = undefined; }
  await fsp.rm(home, { recursive: true, force: true });
});

describe('the Ethnographer routine', () => {
  it('reads the oldest unread Scout file with its transcripts, saves checked insights, never reads a file twice', async () => {
    const m = await mods();
    // the Scout's ledger and transcript for S1 (S2 has none)
    await m.withLedger('rahhal-scout', l => { l.items = [{ kind: 'dawah-scout', key: 'youtube:k1', runId: 'x', at: '', outcome: 'logged', data: { title: 'Sermon S1', url: URL1 } }]; });
    await fsp.mkdir(m.mediaDir('youtube:k1'), { recursive: true });
    await fsp.writeFile(path.join(m.mediaDir('youtube:k1'), 'segments.json'), JSON.stringify(SEGS));
    const a = await m.createAgent({ name: 'Fahim', provider: 'antigravity', persona: 'Ethnographer.' });
    const { assignment } = await m.reserveAssignment(a.id, 'taqwa:haitian-dawah', 'antigravity');
    await m.upsertRoutine({ id: 'fahim-ethnography', name: 'Ethnography', kind: 'dawah-research', role: 'ethnographer', agentId: a.id, assignmentId: assignment.id, buildingId: 'taqwa:haitian-dawah',
      providers: ['antigravity'], model: 'gemini-test', scoutRoutineId: 'rahhal-scout', maxNewExcerpts: 2, inboxDir: path.join(home, 'inbox'), brief: '# Focus\nProtection and fear.' });

    await m.runRoutine('fahim-ethnography');
    const [r] = await settle(m);
    expect(r.routine).toMatchObject({ outcome: 'success', counts: { insights: 3, newExcerpts: 1, dropped: 4, corrected: 2 } });
    const args = JSON.parse(await fsp.readFile(path.join(home, 'args.analysis'), 'utf8')) as string[];
    expect(args).toEqual(expect.arrayContaining(['--mode', 'plan', '--sandbox', '--model', 'gemini-test']));
    const p = args[args.indexOf('-p') + 1];
    expect(p).toContain('You are Fahim, the Ethnographer');
    expect(p).toContain('# Your role: the Ethnographer'); // the curriculum's role file
    expect(p).not.toContain('Paste the Scout’s JSON block below this line');
    expect(p).toContain('[00:08] Lè w gen pwoblèm papye'); // S1's transcript
    expect(p).toContain('# Focus');
    const out = JSON.parse(await fsp.readFile(path.join(home, 'inbox', `${r.routine!.reportFile!.match(/(\d{4}-\d{2}-\d{2})/)![1]}-ethnographer-${r.id}.json`), 'utf8'));
    expect(out).toMatchObject({ agent: 'ethnographer', input: '2026-12-11-scout-aaaa1111.json' });
    expect(out.insights).toHaveLength(3);

    // nothing new: refused before any CLI starts; a new Scout file is read next
    await expect(m.runRoutine('fahim-ethnography')).rejects.toThrow(/Nothing new from the Scout/);
    await fsp.writeFile(path.join(home, 'inbox', '2026-12-12-scout-bbbb2222.json'), JSON.stringify(SCOUT));
    await m.runRoutine('fahim-ethnography');
    const runs = await settle(m);
    expect(runs[1].routine!.summary).toMatch(/from 2026-12-12-scout-bbbb2222\.json/);
  });
});
