import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkSeries } from '@/lib/dawah-strategy';

// Murshid, the Dawah Strategist (Claude): reads the research dossiers, the team glossary and the current series,
// and writes the series of lessons. Agent Hub keeps a lesson only inside the Meccan Master Plan and resting on
// real findings, and keeps every version.

const L = (id: string, p: Record<string, unknown> = {}) => ({ id, order: Number(id.slice(1)), title: `Lesson ${id}`, title_ht: 'Leson', theme: 'who-god-is', goal: 'Know God is one.',
  starts_from: 'Bondye as the one Creator', path: ['Open with Bondye', 'The signs in creation', 'His mercy'], quran: ['Qur’an 112:1-4'], bible_bridges: ['Deuteronomy 6:4'],
  meets: ['Jesus as God'], cautions: ['no mockery'], words: { use: ['Bondye'], avoid: ['lwa'] }, reflection: 'Who do you call on when you are afraid?', builds_on: [], supports: ['D1/F1'], ...p });
const ANSWER = {
  agent: 'dawah-strategist', series: { title: 'Bondye se Youn', summary: 'From the one Creator to the meeting with Him.', arc: 'God, the unseen, the Hereafter.' },
  lessons: [
    L('L2', { theme: 'unseen', builds_on: ['L1', 'L9'], supports: ['D1/F2', 'D2/F7'], words: { use: ['lwa', 'jinn', 'Sentespri'], avoid: [] }, quran: ['Qur’an 113', 'Qur’an 2:255', 'the chapter of dawn'] }),
    L('L1'),
    L('L3', { theme: 'zakat-rules' }),
    L('L4', { supports: ['D9/F1'] }),
    L('L5', { path: ['only one'] }),
    L('L6', { reflection: '' }),
    L('L7', { goal: 'The Qur’an says "Say, He is God, the One, God the Eternal" so they believe.' }),
    L('L8', { path: Array.from({ length: 10 }, (_, i) => `step ${i}`), order: 3 }),
  ],
};
const CTX = { findings: new Set(['D1/F1', 'D1/F2']), glossary: new Map([['bondye', 'use'], ['lwa', 'avoid'], ['jinn', 'use-with-care']]) };

describe('checking the series', () => {
  it('keeps lessons inside the Master Plan that rest on real findings; corrects the rest', () => {
    const r = checkSeries(ANSWER, CTX);
    expect(r.series.title).toBe('Bondye se Youn');
    expect(r.lessons.map(l => [l.id, l.order, l.theme])).toEqual([['L1', 1, 'who-god-is'], ['L2', 2, 'unseen'], ['L8', 3, 'who-god-is']]);
    const l2 = r.lessons[1];
    expect(l2).toMatchObject({ builds_on: ['L1'], supports: ['D1/F2'], words: { use: ['jinn'] }, quran: ['Qur’an 2:255 (to verify)'] });
    expect(r.lessons[2].path).toHaveLength(8);
    expect(r.rejected.map(x => [x.id, x.reason.split(' (')[0].split(':')[0]])).toEqual([
      ['L3', 'theme “zakat-rules” is outside the Meccan Master Plan'], ['L4', 'rests on no dossier finding that exists'], ['L5', 'path has 1 step; it needs 3 to 8'],
      ['L6', 'no reflection'], ['L7', 'quotes Qur’an or hadith wording; references only'],
    ]);
    expect(r.notes.filter(n => n.id === 'L2').map(n => n.note.split(':')[0])).toEqual([
      'D2/F7 removed', 'not a Qur’an reference, removed', '“lwa” is marked avoid in the glossary', '“Sentespri” isn’t in the glossary yet', 'builds_on L9 removed',
    ]);
  });
});

let home: string;
const root = () => path.join(home, 'curriculum');
async function mods() {
  vi.resetModules();
  return { ...await import('@/lib/server/roster'), ...await import('@/lib/server/routines'), ...await import('@/lib/server/runs') };
}
async function settle(m: Awaited<ReturnType<typeof mods>>) {
  for (let i = 0; i < 300; i++) {
    await m.finishRoutineRuns();
    const runs = await m.listRuns();
    if (runs.every(r => r.status !== 'running' && (!r.routine || r.routine.processed === 'done'))) return runs;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('did not settle');
}
beforeEach(async () => {
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-strat-'));
  for (const d of ['agents/shared', 'agents/roles', 'research/dossiers', 'answers']) await fsp.mkdir(path.join(home, d.startsWith('answers') ? d : `curriculum/${d}`), { recursive: true });
  await fsp.writeFile(path.join(root(), 'agents/shared/mission.md'), '# The mission\nMeccan-style.');
  await fsp.writeFile(path.join(root(), 'agents/roles/dawah-strategist.md'), '# Your role: the Dawah Strategist\nSet the arc.');
  await fsp.writeFile(path.join(root(), 'research/dossiers/2026-12-11-scout-r1.json'), JSON.stringify({ round: 'r1', summary: 'Protection first.', findings: [
    { id: 'F1', theme: 'who-god-is', finding: 'Bondye is the shared word for the one Creator.', strength: 'strong' }, { id: 'F2', theme: 'unseen', finding: 'Protection is the felt need.', strength: 'moderate' }], gaps: ['north'] }));
  await fsp.writeFile(path.join(root(), 'research/glossary.json'), JSON.stringify({ version: 1, entries: [{ term: 'Bondye', dawah_use: 'use' }, { term: 'lwa', dawah_use: 'avoid', instead: 'jinn' }, { term: 'jinn', dawah_use: 'use-with-care' }] }));
  await fsp.writeFile(path.join(home, 'answers', 'Murshid.md'), `The arc starts with Bondye.\n\n\`\`\`json\n${JSON.stringify(ANSWER)}\n\`\`\`\n`);
  Object.assign(process.env, { AGENT_HUB_HOME: home, AGENT_HUB_CLAUDE_BIN: path.resolve(__dirname, 'fake-cli.mjs'), FAKE_ANSWER_DIR: path.join(home, 'answers'), FAKE_ARGS_FILE: path.join(home, 'args.json') });
  delete process.env.FAKE_ANSWER_FILE; delete process.env.FAKE_MODE;
});
afterEach(async () => {
  const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval> };
  if (g.__agentHubRoutineWatch) { clearInterval(g.__agentHubRoutineWatch); g.__agentHubRoutineWatch = undefined; }
  await fsp.rm(home, { recursive: true, force: true });
});

describe('the Strategist routine', () => {
  it('runs on Claude with research tools only, writes the current series and a kept version, then waits for a new dossier', async () => {
    const m = await mods();
    const a = await m.createAgent({ name: 'Murshid', provider: 'claude', persona: 'Strategist.' });
    const { assignment } = await m.reserveAssignment(a.id, 'taqwa:haitian-dawah', 'claude');
    await m.upsertRoutine({ id: 'murshid-strategy', name: 'Teaching arc', kind: 'dawah-strategy', agentId: a.id, assignmentId: assignment.id, buildingId: 'taqwa:haitian-dawah',
      providers: ['claude'], rootDir: root(), brief: '# Strategy brief\nEight to twelve lessons.' });
    await m.runRoutine('murshid-strategy');
    const [r] = await settle(m);
    expect(r.routine).toMatchObject({ outcome: 'success', counts: { lessons: 3, dropped: 5 } });
    const args = JSON.parse(await fsp.readFile(path.join(home, 'args.json'), 'utf8')) as string[];
    expect(args).toEqual(expect.arrayContaining(['--allowedTools', 'WebSearch,WebFetch,Read,Glob,Grep', '--disallowedTools', 'Bash,Edit,Write,NotebookEdit']));
    expect(args).not.toContain('--resume'); // every series run starts a new conversation
    const p = args[args.indexOf('-p') + 1];
    expect(p).toContain('You are Murshid, the Dawah Strategist');
    expect(p).toContain('- D1/F1 (who-god-is, strong): Bondye is the shared word for the one Creator.');
    expect(p).toContain('- lwa: avoid → jinn');
    expect(p).toContain('(none yet: this run writes the first)');
    const cur = JSON.parse(await fsp.readFile(path.join(root(), 'strategy/series.json'), 'utf8'));
    expect(cur).toMatchObject({ agent: 'dawah-strategist', dossiers: { D1: '2026-12-11-scout-r1.json' }, series: { title: 'Bondye se Youn' } });
    expect(cur.lessons.map((l: { id: string }) => l.id)).toEqual(['L1', 'L2', 'L8']);
    const versions = await fsp.readdir(path.join(root(), 'strategy/series'));
    expect(versions.sort().map(f => f.split('.').pop())).toEqual(['json', 'md']);
    await expect(m.runRoutine('murshid-strategy')).rejects.toThrow(/No new research dossier/);
  });
});
