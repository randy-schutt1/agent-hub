import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkGlossary, checkInsights, mergeGlossary, parseSeed, quotedSpans, type ScoutRecords, type TeamGlossary } from '@/lib/dawah-research';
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

describe('checking the Comparative Theologian', () => {
  const T = {
    insights: [
      { id: 'I201', type: 'shared-ground', claim: 'God is one: Deuteronomy 6:4, repeated by Jesus in Mark 12:29.', evidence: [], external: ['Deuteronomy 6:4', 'Mark 12:29'], spread: 'pervasive', confidence: 'high', for_teaching: 'Open with the Shema.' },
      { id: 'I202', type: 'divergence', claim: 'Pentecostal preaching holds Jesus is God; the Qur’an holds he is a messenger.', evidence: ['E1'], external: ['Qur’an 19:30'], spread: 'several', confidence: 'high' },
      { id: 'I203', type: 'quran-theme', claim: 'God has no son: the Qur’an says "He neither begets nor is born, nor is there to Him any equivalent".', evidence: [], external: ['Qur’an 112:1-4'] },
      { id: 'I204', type: 'quran-theme', claim: 'No soul bears another’s burden.', evidence: [], external: ['Qur’an 6:164', 'Sahih Muslim 2577 (to verify)'] },
      { id: 'I205', type: 'quran-theme', claim: 'Direct access to God.', evidence: [], external: ['a nice idea'] },
      { id: 'I206', type: 'strongest-case', claim: 'John 1:1 reads "In the beginning was the Word, and the Word was with God" in their Bible.', evidence: ['E1'], external: ['John 1:1'] },
      { id: 'I207', type: 'divergence', claim: 'Atonement by blood versus no soul bearing another’s burden.', evidence: ['E1'], external: ['Qur’an 35:18'] },
      { id: 'I208', type: 'felt-need', claim: 'Wrong role', evidence: ['E1'] },
      { id: 'I209', type: 'weak-argument', claim: 'Saying Christians worship three gods backfires.', evidence: [], external: [] },
    ],
  };
  it('keeps references, drops Qur’an wording and themes without a reference, flags unnamed Bible translations and unpaired divergences', () => {
    const r = checkInsights(T, 'comparative-theologian', SCOUT, [], { maxNewExcerptsPerSource: 2 });
    expect(r.insights.map(i => i.id)).toEqual(['I201', 'I202', 'I204', 'I206', 'I207']);
    expect(r.insights[0]).toMatchObject({ spread: 'pervasive', by: 'comparative-theologian' }); // a doctrine shown by references keeps its spread
    expect(r.insights[1]).toMatchObject({ spread: 'one-source', external: ['Qur’an 19:30 (to verify)'] });
    expect(r.insights[2].external).toEqual(['Qur’an 6:164 (to verify)', 'Sahih Muslim 2577 (to verify)']);
    expect(r.insights[3].confidence).toBe('low'); // quotes John 1:1 without naming the translation
    expect(r.rejected.map(x => [x.id, x.reason.split(' (')[0].split(';')[0]])).toEqual([
      ['I203', 'quotes Qur’an or hadith wording'], ['I205', 'quran-theme without a Qur’an reference in external'],
      ['I208', 'type “felt-need” isn’t one of the Comparative Theologian’s'], ['I209', 'no evidence that exists in this set and no external reference'],
    ]);
    expect(r.notes.find(n => n.id === '(set)')!.note).toMatch(/2 divergences but only 1 strongest cases/);
  });
  it('finds quoted passages of six words or more', () => {
    expect(quotedSpans('He said "one two three four five six" and “short one” and « un deux trois quatre cinq six sept »')).toEqual(['one two three four five six', 'un deux trois quatre cinq six sept']);
  });
});

const SEED_TSV = 'phase\tcategory\tarabic\ttransliteration\tkreyol\texplanation\nFaz 1\tAqidah\tالله\tAllah\tAllah\tBondye\nFaz 2\tAqidah\tتوحيد\tTawhiid\tInite Bondye\tx\n';
const LEX = {
  agent: 'lexicographer',
  glossary: [
    { id: 'G301', term: 'lwa', variants: ['loa'], register: 'vodou', en: 'Vodou spirit', sense: 'spirits served in Vodou; demons in sermons', evidence: ['E1', 'E2'], dawah_use: 'avoid', instead: 'jinn (djinn)', seed_match: 'new' },
    { id: 'G302', term: 'Bondye', register: 'general', en: 'God', sense: 'the word every Haitian uses', evidence: ['E1'], dawah_use: 'use', seed_match: 'Allah' },
    { id: 'G303', term: 'Tawhiid', register: 'islamic', en: 'oneness of God', evidence: [], dawah_use: 'use-with-care', seed_match: 'Made up entry' },
    { id: 'G304', term: 'lwa', evidence: ['E1'], dawah_use: 'avoid', instead: 'x' },
    { id: 'G305', term: 'Sentespri', evidence: ['E1'], dawah_use: 'maybe' },
  ],
};
describe('checking the Lexicographer', () => {
  it('keeps only evidence that contains the word, checks the seed match, flags avoid without an alternative', () => {
    const seeds = parseSeed(SEED_TSV);
    expect(seeds.map(x => x.kreyol)).toEqual(['Allah', 'Inite Bondye']);
    const r = checkGlossary(LEX, SCOUT, [], seeds, { maxNewExcerptsPerSource: 2 });
    expect(r.entries.map(e => [e.id, e.evidence, e.seed_match, e.status])).toEqual([
      ['G301', ['E1'], 'new', 'proposed'],             // E2 doesn't contain "lwa"
      ['G302', [], 'Allah', 'proposed'],                // E1 doesn't contain "Bondye"; the seed match is real
      ['G303', [], 'Inite Bondye', 'proposed'],         // the claimed match isn't in the seed list, but the term is (by transliteration)
    ]);
    expect(r.entries[1].notes).toMatch(/general usage/);
    expect(r.rejected.map(x => x.id)).toEqual(['G304', 'G305']);
    expect(r.notes.map(n => n.id)).toEqual(['G301', 'G302', 'G303', 'G303']);
    expect(r.notes.find(n => n.note.includes('use-with-care without'))!.id).toBe('G303');
  });
  it('the team glossary gains new terms and remembers where old ones were seen again', () => {
    const g: TeamGlossary = { version: 1, entries: [] };
    const seeds = parseSeed(SEED_TSV);
    const r = checkGlossary(LEX, SCOUT, [], seeds, { maxNewExcerptsPerSource: 2 });
    expect(mergeGlossary(g, r.entries, 'a.json', 'r1')).toEqual({ added: 3, again: 0 });
    expect(mergeGlossary(g, r.entries.slice(0, 1), 'b.json', 'r2')).toEqual({ added: 0, again: 1 });
    expect(g.entries.map(e => [e.id, e.term, e.seen_in.map(x => x.file)])).toEqual([['G1', 'lwa', ['a.json', 'b.json']], ['G2', 'Bondye', ['a.json']], ['G3', 'Tawhiid', ['a.json']]]);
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

  it('the Lexicographer reads the seed list and the team glossary, and adds new terms to it', async () => {
    const m = await mods();
    const a = await m.createAgent({ name: 'Lisan', provider: 'antigravity', persona: 'Lexicographer.' });
    const { assignment } = await m.reserveAssignment(a.id, 'taqwa:haitian-dawah', 'antigravity');
    await fsp.writeFile(path.join(home, 'seed.tsv'), SEED_TSV);
    await fsp.writeFile(path.join(home, 'glossary.json'), JSON.stringify({ version: 1, entries: [{ id: 'G1', key: 'bondye', term: 'Bondye', dawah_use: 'use', instead: null, seen_in: [] }] }));
    await fsp.writeFile(path.join(home, 'answers', 'analysis.md'), `## New terms\n\n\`\`\`json\n${JSON.stringify(LEX)}\n\`\`\`\n`);
    await m.upsertRoutine({ id: 'lisan-glossary', name: 'Glossary', kind: 'dawah-research', role: 'lexicographer', agentId: a.id, assignmentId: assignment.id, buildingId: 'taqwa:haitian-dawah',
      providers: ['antigravity'], scoutRoutineId: 'rahhal-scout', maxNewExcerpts: 2, inboxDir: path.join(home, 'inbox'), seedFile: path.join(home, 'seed.tsv'), brief: '# Focus\nWords for the unseen.' });
    await m.runRoutine('lisan-glossary');
    const [r] = await settle(m);
    expect(r.routine).toMatchObject({ outcome: 'success', counts: { entries: 3, newTerms: 2 } });
    const args = JSON.parse(await fsp.readFile(path.join(home, 'args.analysis'), 'utf8')) as string[];
    const p = args[args.indexOf('-p') + 1];
    expect(p).toContain('# Your role: the Lexicographer');
    expect(p).toContain('- Inite Bondye — Tawhiid — Aqidah'); // the seed list
    expect(p).toContain('- Bondye: use');                    // the team glossary so far
    expect(p).toContain('"glossary" and, if you added any');
    const team = JSON.parse(await fsp.readFile(path.join(home, 'glossary.json'), 'utf8'));
    expect(team.entries.map((e: { term: string }) => e.term)).toEqual(['Bondye', 'lwa', 'Tawhiid']);
  });

  it('the Comparative Theologian reads the same Scout file on his own, with his role file and rules', async () => {
    const m = await mods();
    const a = await m.createAgent({ name: 'Munsif', provider: 'antigravity', persona: 'Theologian.' });
    const { assignment } = await m.reserveAssignment(a.id, 'taqwa:haitian-dawah', 'antigravity');
    await fsp.writeFile(path.join(home, 'answers', 'analysis.md'), `## Shared ground\n\n\`\`\`json\n${JSON.stringify({ agent: 'comparative-theologian', insights: [
      { id: 'I201', type: 'shared-ground', claim: 'God is one.', external: ['Deuteronomy 6:4'], spread: 'pervasive' }] })}\n\`\`\`\n`);
    await m.upsertRoutine({ id: 'munsif-theology', name: 'Comparative theology', kind: 'dawah-research', role: 'comparative-theologian', agentId: a.id, assignmentId: assignment.id, buildingId: 'taqwa:haitian-dawah',
      providers: ['antigravity'], scoutRoutineId: 'rahhal-scout', maxNewExcerpts: 2, inboxDir: path.join(home, 'inbox'), brief: '# Focus\nThe Trinity.' });
    await m.runRoutine('munsif-theology');
    const [r] = await settle(m);
    expect(r.routine).toMatchObject({ outcome: 'success', counts: { insights: 1 } });
    const args = JSON.parse(await fsp.readFile(path.join(home, 'args.analysis'), 'utf8')) as string[];
    const p = args[args.indexOf('-p') + 1];
    expect(p).toContain('You are Munsif, the Comparative Theologian');
    expect(p).toContain('# Your role: the Comparative Theologian');
    expect(p).toContain('Agent Hub marks each "(to verify)"');
    expect(p).toContain('(from E201)');
    const out = (await fsp.readdir(path.join(home, 'inbox'))).filter(f => f.includes('-comparative-theologian-'));
    expect(out.sort().map(f => f.split('.').pop())).toEqual(['json', 'md']);
  });
});
