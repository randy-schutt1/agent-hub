import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkDossier, type Round } from '@/lib/dawah-lead';

// Naqib, the Research Manager: plans a research round (the Scout with this round's brief, analysts after it)
// through the team dispatch, and assembles a checked dossier once every analyst has read a Scout file —
// started by itself when the last analysis lands.

const src = (id: string) => ({ id, kind: 'video', title: `Sermon ${id}`, speaker: 'Pastè', ministry: 'Legliz', tradition: 'pentecostal', place: null, audience: 'diaspora', languages: ['ht'],
  published: null, url: `https://www.youtube.com/watch?v=${id}`, platform: 'youtube', duration_min: 30, transcript: 'machine-transcript', reviewed: 'full', topics: ['spiritual-warfare'], why: '', notes: null });
const ex = (id: string, source: string, text: string) => ({ id, source, where: '00:00-00:05', lang: 'ht', text, gloss_en: '', topics: [], scripture_cited: [], heard_as: 'machine-transcript', confidence: 'medium' });
const SCOUT = { agent: 'scout', brief: 'warfare', date: '2026-12-11', sources: [src('S1'), src('S2')], excerpts: [ex('E1', 'S1', 'Pa san Jezi tout lwa dwe soti'), ex('E2', 'S2', 'Bondye ap delivre w')] };
const ETH = { agent: 'ethnographer', input: '2026-12-11-scout-r1.json', insights: [
  { id: 'I101', by: 'ethnographer', type: 'felt-need', claim: 'Protection', evidence: ['E1', 'E2'], external: [], spread: 'several', confidence: 'high', for_teaching: '', caution: null },
  { id: 'I102', by: 'ethnographer', type: 'belief', claim: 'One source', evidence: ['E1'], external: [], spread: 'one-source', confidence: 'medium', for_teaching: '', caution: null }], excerpts: [] };
const LEX_ANSWER = { agent: 'lexicographer', glossary: [{ id: 'G301', term: 'lwa', evidence: ['E1'], dawah_use: 'avoid', instead: 'jinn', register: 'vodou', seed_match: 'new' }] };
const ROUND: Round = { file: 'r1.json', scout: SCOUT as Round['scout'], analyses: [{ role: 'ethnographer', file: 'e.json', insights: ETH.insights as never }, { role: 'lexicographer', file: 'l.json', glossary: [{ id: 'G301', term: 'lwa', evidence: ['E1'] }] as never }] };
const DOSSIER = { summary: 'Protection first.', findings: [
  { id: 'F1', theme: 'unseen', finding: 'Protection from the unseen is the felt need to meet first.', supports: ['I101', 'G301'], strength: 'strong', for_strategy: 'Open with Allah as protector.' },
  { id: 'F2', theme: 'unseen', finding: 'One sermon only.', supports: ['I102'], strength: 'strong' },
  { id: 'F3', theme: 'who-god-is', finding: 'Invented support.', supports: ['I999', 'X1'] },
  { id: 'F4', theme: 'nonsense', finding: 'Theme falls back to other.', supports: ['S2', 'I777'], strength: 'thin' },
], conflicts: [{ ids: ['I101', 'I999'], note: 'half real' }, { ids: ['I888'], note: 'all made up' }], gaps: ['No Cap-Haïtien sermons'], next_scout_brief: 'Find sermons from the north.' };

describe('checking a dossier', () => {
  it('keeps findings whose support exists, lowers a one-source "strong", keeps real conflicts', () => {
    const r = checkDossier(DOSSIER, ROUND);
    expect(r.dossier.findings.map(f => [f.id, f.theme, f.strength, f.supports])).toEqual([
      ['F1', 'unseen', 'strong', ['I101', 'G301']], // two sources and two analysts
      ['F2', 'unseen', 'moderate', ['I102']],
      ['F4', 'other', 'thin', ['S2']],
    ]);
    expect(r.rejected.map(x => x.id)).toEqual(['F3']);
    expect(r.notes.map(n => n.id)).toEqual(['F2', 'F4']);
    expect(r.dossier.conflicts).toEqual([{ ids: ['I101'], note: 'half real' }]);
    expect(r.dossier).toMatchObject({ gaps: ['No Cap-Haïtien sermons'], next_scout_brief: 'Find sermons from the north.' });
  });
});

let home: string;
async function mods() {
  vi.resetModules();
  return { ...await import('@/lib/server/roster'), ...await import('@/lib/server/routines'), ...await import('@/lib/server/runs'), ...await import('@/lib/server/team') };
}
type M = Awaited<ReturnType<typeof mods>>;
async function settle(m: M, until: (runs: Awaited<ReturnType<M['listRuns']>>) => boolean = () => true) {
  for (let i = 0; i < 400; i++) {
    await m.finishRoutineRuns();
    await m.tickTeam();
    const runs = await m.listRuns();
    if (runs.every(r => r.status !== 'running' && (!r.routine || r.routine.processed === 'done')) && until(runs)) return runs;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('did not settle: ' + JSON.stringify((await m.listRuns()).map(r => [r.id, r.routine?.id, r.status, r.routine?.processed])));
}
async function team(m: M) {
  const naqib = await m.createAgent({ name: 'Naqib', provider: 'antigravity', persona: 'Research Manager.' });
  const mk = async (name: string) => {
    const a = await m.createAgent({ name, provider: 'antigravity', persona: name, reportsTo: naqib.id });
    return { a, asg: (await m.reserveAssignment(a.id, 'taqwa:haitian-dawah', 'antigravity')).assignment };
  };
  const nq = (await m.reserveAssignment(naqib.id, 'taqwa:haitian-dawah', 'antigravity')).assignment;
  const rahhal = await mk('Rahhal'), fahim = await mk('Fahim'), lisan = await mk('Lisan');
  const inboxDir = path.join(home, 'inbox'), dossierDir = path.join(home, 'dossiers');
  await m.upsertRoutine({ id: 'rahhal-scout', name: 'Sermon scout', kind: 'dawah-scout', agentId: rahhal.a.id, assignmentId: rahhal.asg.id, buildingId: 'taqwa:haitian-dawah', providers: ['antigravity'],
    maxCandidates: 5, maxPerSpeaker: 2, maxTranscribe: 1, maxMinutes: 90, maxExcerpts: 2, outDir: inboxDir, brief: '# Run brief' });
  await m.upsertRoutine({ id: 'fahim-ethnography', name: 'Ethnography', kind: 'dawah-research', role: 'ethnographer', agentId: fahim.a.id, assignmentId: fahim.asg.id, buildingId: 'taqwa:haitian-dawah',
    providers: ['antigravity'], scoutRoutineId: 'rahhal-scout', maxNewExcerpts: 2, inboxDir, brief: '# Focus' });
  await m.upsertRoutine({ id: 'lisan-glossary', name: 'Glossary', kind: 'dawah-research', role: 'lexicographer', agentId: lisan.a.id, assignmentId: lisan.asg.id, buildingId: 'taqwa:haitian-dawah',
    providers: ['antigravity'], scoutRoutineId: 'rahhal-scout', maxNewExcerpts: 2, inboxDir, seedFile: path.join(home, 'seed.tsv'), brief: '# Focus' });
  for (const mode of ['plan', 'dossier'] as const) await m.upsertRoutine({ id: `naqib-${mode}`, name: mode === 'plan' ? 'Research plan' : 'Research dossier', kind: 'dawah-research-lead', mode,
    agentId: naqib.id, assignmentId: nq.id, buildingId: 'taqwa:haitian-dawah', providers: ['antigravity'], roles: ['ethnographer', 'lexicographer'], maxTasks: 6, inboxDir, dossierDir, brief: '# Research Manager' });
  return { naqib };
}

beforeEach(async () => {
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-lead-'));
  for (const d of ['answers', 'inbox']) await fsp.mkdir(path.join(home, d));
  await fsp.writeFile(path.join(home, 'seed.tsv'), 'phase\tcategory\tarabic\ttransliteration\tkreyol\texplanation\nFaz 1\tAqidah\tالله\tAllah\tAllah\tBondye\n');
  Object.assign(process.env, { AGENT_HUB_HOME: home, AGENT_HUB_AGY_BIN: path.resolve(__dirname, 'fake-agy.mjs'), FAKE_ANSWER_DIR: path.join(home, 'answers'), FAKE_ARGS_FILE: path.join(home, 'args') });
});
afterEach(async () => {
  const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval> };
  if (g.__agentHubRoutineWatch) { clearInterval(g.__agentHubRoutineWatch); g.__agentHubRoutineWatch = undefined; }
  await new Promise(r => setTimeout(r, 2500)); // let a delayed dossier start (2 s) finish before the store goes
  await fsp.rm(home, { recursive: true, force: true });
});

describe('the Research Manager', () => {
  it('plans a round: the Scout with the round’s brief as its note, an analyst after it; he can’t hand work to himself', async () => {
    const m = await mods();
    await team(m);
    await fsp.writeFile(path.join(home, 'answers', 'plan.md'), `Starting round one.\n\n\`\`\`json\n${JSON.stringify({ brief: 'Round 1: spiritual warfare', tasks: [
      { agent: 'Rahhal', routine: 'rahhal-scout', note: 'Focus on deliverance sermons from Miami and Port-au-Prince.' },
      { agent: 'Fahim', routine: 'fahim-ethnography', after: 0 },
      { agent: 'Naqib', routine: 'naqib-dossier' },
    ] })}\n\`\`\`\n`);
    await m.runRoutine('naqib-plan');
    await settle(m, runs => runs.length >= 2);
    const args = JSON.parse(await fsp.readFile(path.join(home, 'args.plan'), 'utf8')) as string[];
    const p = args[args.indexOf('-p') + 1];
    expect(p).toContain('You are Naqib, the Research Manager');
    expect(p).toContain('## Research so far');
    expect(p).toContain('- Rahhal (reports to Naqib)'); // the team contract
    const plan = (await m.readPlans()).plans[0];
    expect(plan.tasks.map(t => [t.agentName ?? t.agent, t.state])).toEqual([['Rahhal', expect.stringMatching(/started|done|failed/)], ['Fahim', expect.any(String)], ['Naqib', 'refused']]);
    const scoutArgs = JSON.parse(await fsp.readFile(path.join(home, 'args.search'), 'utf8')) as string[];
    expect(scoutArgs[scoutArgs.indexOf('-p') + 1]).toContain('Focus on deliverance sermons from Miami and Port-au-Prince.');
  });

  it('assembles the dossier by itself once the last analysis of a round lands, with Agent Hub’s checks', async () => {
    const m = await mods();
    await team(m);
    await fsp.writeFile(path.join(home, 'inbox', '2026-12-11-scout-r1.json'), JSON.stringify(SCOUT));
    await fsp.writeFile(path.join(home, 'inbox', '2026-12-11-ethnographer-e1.json'), JSON.stringify(ETH));
    await fsp.writeFile(path.join(home, 'answers', 'analysis.md'), `Words.\n\n\`\`\`json\n${JSON.stringify(LEX_ANSWER)}\n\`\`\`\n`);
    await fsp.writeFile(path.join(home, 'answers', 'dossier.md'), `Protection first.\n\n\`\`\`json\n${JSON.stringify(DOSSIER)}\n\`\`\`\n`);
    await expect(m.runRoutine('naqib-dossier')).rejects.toThrow(/No research round is ready/); // Lisan hasn't read it yet
    await m.runRoutine('lisan-glossary');
    const runs = await settle(m, rs => rs.some(r => r.routine?.id === 'naqib-dossier'));
    const d = runs.find(r => r.routine?.id === 'naqib-dossier')!;
    expect(d.routine).toMatchObject({ trigger: 'dispatch', outcome: 'success', counts: { findings: 3, dropped: 1, conflicts: 1, gaps: 1 } });
    const out = JSON.parse(await fsp.readFile(path.join(home, 'dossiers', '2026-12-11-scout-r1.json'), 'utf8'));
    expect(out).toMatchObject({ agent: 'research-manager', round: '2026-12-11-scout-r1.json', next_scout_brief: 'Find sermons from the north.' });
    expect(out.analyses.length).toBe(2);
    const md = await fsp.readFile(path.join(home, 'dossiers', '2026-12-11-scout-r1.md'), 'utf8');
    expect(md).toMatch(/F3: nothing it rests on exists in this round/);
    expect(md).toMatch(/F2: strong → moderate/);
    const p = (JSON.parse(await fsp.readFile(path.join(home, 'args.dossier'), 'utf8')) as string[]);
    expect(p[p.indexOf('-p') + 1]).toContain('### ethnographer (2026-12-11-ethnographer-e1.json)');
    // done once: nothing more is ready
    await expect(m.runRoutine('naqib-dossier')).rejects.toThrow(/No research round is ready/);
  });
});
