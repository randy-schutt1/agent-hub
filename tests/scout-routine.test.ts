import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// The Scout end to end with a fake Antigravity CLI (tests/fake-agy.mjs), a fake yt-dlp and a fake
// transcriber: search run (plan mode, sandbox, new conversation) → Agent Hub opens the links itself →
// a Kreyòl recording is transcribed → the excerpt run continues the same conversation → only quotes that
// are in the transcript are saved, with the page's own facts. lastSuccessAt and the team inbox move only
// when the excerpt run is done.

let home: string;
const Y = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const KREYOL_SEGS = [
  { start: 0, end: 7, text: 'Frè m yo, Bondye se yon sèl Bondye.' },
  { start: 7, end: 15, text: 'Pa san Jezi, tout lwa ak tout demon dwe soti!' },
];
const FIXTURES = {
  meta: {
    [Y('kreyol1')]: { id: 'kreyol1', extractor_key: 'Youtube', webpage_url: Y('kreyol1'), title: 'Batay Espirityèl (page title)', channel: 'Legliz Bethel Miami', upload_date: '20250301', duration: 2460, subtitles: {}, automatic_captions: { 'en-orig': [], ht: [] } },
    [Y('kreyol2')]: { id: 'kreyol2', extractor_key: 'Youtube', webpage_url: Y('kreyol2'), title: 'Second sermon, same pastor', channel: 'Legliz Bethel Miami', upload_date: '20250401', duration: 1800 },
    [Y('kreyol3')]: { id: 'kreyol3', extractor_key: 'Youtube', webpage_url: Y('kreyol3'), title: 'No audio', channel: 'Legliz Okap', upload_date: '20240101', duration: 1200 },
    [Y('french1')]: { id: 'french1', extractor_key: 'Youtube', webpage_url: Y('french1'), title: 'La Trinité expliquée', channel: 'Église Port-au-Prince', upload_date: '20231010', duration: 3000, subtitles: {}, automatic_captions: { 'fr-orig': [] } },
  },
  captions: { [Y('french1')]: { 'fr-orig': { events: [{ tStartMs: 60000, dDurationMs: 5000, segs: [{ utf8: 'Le Père, le Fils et le Saint-Esprit sont un seul Dieu.' }] }] } } },
  transcripts: { [Y('kreyol1')]: KREYOL_SEGS },
};
const search = (cands: object[]) => `Searched "batay espirityèl".\n\n\`\`\`json\n${JSON.stringify({ candidates: cands })}\n\`\`\`\n`;
const CANDS = [
  { url: Y('kreyol1'), title: 'Batay espirityèl', speaker: 'Pastè Jan', languages: ['ht'], topics: ['spiritual-warfare'], audience: 'diaspora', why: 'Deliverance' },
  { url: Y('french1'), title: 'Trinité', speaker: 'Pasteur Pierre', languages: ['fr'], topics: ['trinity'], why: 'Trinity' },
  { url: 'https://example.com/article', title: 'An article', speaker: 'X' },
  { url: Y('kreyol2'), title: 'Again', speaker: 'Pastè Jan', languages: ['ht'] },
  { url: Y('kreyol3'), title: 'Okap', speaker: 'Pastè Pòl', languages: ['ht'] },
];
const EXCERPT = `| id | speaker |\n|---|---|\n| S1 | Pastè Jan |\n\n\`\`\`json\n${JSON.stringify({
  agent: 'scout', brief: 'test brief', date: '2026-12-11',
  sources: [{ id: 'S1', title: 'MODEL TITLE', url: 'https://made.up', speaker: 'Pastè Jan', tradition: 'pentecostal', topics: ['spiritual-warfare', 'vodou-lwa'], why: 'Deliverance' }, { id: 'S2', speaker: 'Pasteur Pierre' }],
  excerpts: [
    { id: 'E1', source: 'S1', lang: 'ht', text: 'pa san jezi, tout lwa ak tout demon dwe soti', gloss_en: 'By the blood of Jesus, every lwa and demon must leave', confidence: 'high', topics: ['blood-of-jesus'] },
    { id: 'E2', source: 'S2', lang: 'fr', text: 'Le Père, le Fils et le Saint-Esprit sont un seul Dieu', gloss_en: 'The Father, the Son…', confidence: 'medium' },
    { id: 'E3', source: 'S1', lang: 'ht', text: 'Mizilman yo pa konnen Bondye ditou menm', gloss_en: 'invented' },
  ],
})}\n\`\`\`\n`;

async function mods() {
  vi.resetModules();
  return { ...await import('@/lib/server/roster'), ...await import('@/lib/server/routines'), ...await import('@/lib/server/runs'), ...await import('@/lib/server/scout') };
}
type M = Awaited<ReturnType<typeof mods>>;
async function settle(m: M, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    await m.finishRoutineRuns();
    await m.tickScout();
    const runs = await m.listRuns();
    if (runs.every(r => r.status !== 'running' && (!r.routine || r.routine.processed === 'done')) && !(await m.scoutBusy())) return runs;
    if (Date.now() > end) throw new Error('scout did not settle: ' + JSON.stringify({ runs: runs.map(r => [r.id, r.status, r.routine?.processed]), batches: (await m.readBatches()).batches.map(b => [b.state, b.items.map(i => i.state)]) }));
    await new Promise(r => setTimeout(r, 60));
  }
}
async function setup(m: M) {
  const a = await m.createAgent({ name: 'Rahhal', provider: 'antigravity', persona: 'Scout.' });
  const { assignment } = await m.reserveAssignment(a.id, 'taqwa:haitian-dawah', 'antigravity');
  await m.attachRun(a.id, assignment.id, 'setup', 'agy-assignment-conv');
  await m.upsertRoutine({ id: 'rahhal-scout', name: 'Sermon scout', kind: 'dawah-scout', agentId: a.id, assignmentId: assignment.id, buildingId: 'taqwa:haitian-dawah', providers: ['antigravity'],
    model: 'gemini-test', maxCandidates: 10, maxPerSpeaker: 1, maxTranscribe: 3, maxMinutes: 90, maxExcerpts: 2, outDir: path.join(home, 'inbox'), channelsFile: path.join(home, 'channels.json'), brief: '# Run brief\nFind sermons on spiritual warfare.' });
}
const args = async (stage: string) => JSON.parse(await fsp.readFile(`${process.env.FAKE_ARGS_FILE}.${stage}`, 'utf8')) as string[];

beforeEach(async () => {
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-scout-'));
  await fsp.mkdir(path.join(home, 'answers'));
  await fsp.writeFile(path.join(home, 'fixtures.json'), JSON.stringify(FIXTURES));
  await fsp.writeFile(path.join(home, 'answers', 'search.md'), search(CANDS));
  await fsp.writeFile(path.join(home, 'answers', 'excerpt.md'), EXCERPT);
  Object.assign(process.env, {
    AGENT_HUB_HOME: home, AGENT_HUB_AGY_BIN: path.resolve(__dirname, 'fake-agy.mjs'), AGENT_HUB_YTDLP_BIN: path.resolve(__dirname, 'fake-ytdlp.mjs'),
    AGENT_HUB_SCOUT_TRANSCRIBE: path.resolve(__dirname, 'fake-transcribe.mjs'), FAKE_ANSWER_DIR: path.join(home, 'answers'), FAKE_ARGS_FILE: path.join(home, 'args'),
    FAKE_YT_FIXTURES: path.join(home, 'fixtures.json'),
  });
  delete process.env.AGENT_HUB_AGY_MODEL;
});
afterEach(async () => {
  const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval> };
  if (g.__agentHubRoutineWatch) { clearInterval(g.__agentHubRoutineWatch); g.__agentHubRoutineWatch = undefined; }
  await fsp.rm(home, { recursive: true, force: true });
});

describe('the Scout', () => {
  it('searches in plan mode, opens and transcribes itself, then saves only quotes found in the transcripts', async () => {
    const m = await mods();
    await setup(m);
    await m.runRoutine('rahhal-scout');

    // after the search run: handed over, nothing reported to the team, lastSuccessAt untouched
    for (let i = 0; i < 200 && !(await m.listRuns())[0]?.routine?.processed?.startsWith('done'); i++) { await m.finishRoutineRuns(); await new Promise(r => setTimeout(r, 30)); }
    const s1 = (await m.listRuns())[0];
    expect(s1.routine).toMatchObject({ outcome: 'held', counts: { candidates: 5, opened: 3, withWords: 1, toTranscribe: 2, dropped: 2 } });
    expect((await m.readRoutines()).routines[0].lastSuccessAt).toBeUndefined();
    const sa = await args('search');
    expect(sa).toEqual(expect.arrayContaining(['--mode', 'plan', '--sandbox', '--model', 'gemini-test']));
    expect(sa).not.toContain('--conversation'); // every job starts a new conversation
    const sp = sa[sa.indexOf('-p') + 1];
    expect(sp).toContain('# Run brief');
    expect(sp).toContain('The mission'); // from the curriculum folder
    const report1 = await fsp.readFile(s1.routine!.reportFile!, 'utf8');
    expect(report1).toMatch(/An article: couldn’t open it/);
    expect(report1).toMatch(/Second sermon, same pastor: more than 1 from Pastè Jan/);

    const runs = await settle(m);
    expect(runs).toHaveLength(2);
    const [, s2] = runs;
    expect(s2.routine).toMatchObject({ stage: { name: 'excerpt' }, outcome: 'success', counts: { sources: 3, excerpts: 2, rejected: 1, machineTranscripts: 1 } });
    expect((await m.listRuns())[0].routine!.fallbackRunId).toBe(s2.id);
    const ea = await args('excerpt');
    expect(ea[ea.indexOf('--conversation') + 1]).toBe(s1.newSessionId); // continues the search conversation
    const ep = ea[ea.indexOf('-p') + 1];
    expect(ep).toContain('[00:07] Pa san Jezi, tout lwa ak tout demon dwe soti!'); // the machine transcript, with times
    expect(ep).toContain('[01:00] Le Père, le Fils et le Saint-Esprit sont un seul Dieu.'); // French auto-captions
    expect(ep).toContain('Shared data contracts');

    const file = (await fsp.readdir(path.join(home, 'inbox'))).find(f => f.endsWith('.json'))!;
    const out = JSON.parse(await fsp.readFile(path.join(home, 'inbox', file), 'utf8'));
    expect(out.sources.map((s: { id: string; title: string; url: string; transcript: string; reviewed: string }) => [s.id, s.title, s.url, s.transcript, s.reviewed])).toEqual([
      ['S1', 'Batay Espirityèl (page title)', Y('kreyol1'), 'machine-transcript', 'full'],
      ['S2', 'La Trinité expliquée', Y('french1'), 'auto-captions', 'full'],
      ['S3', 'No audio', Y('kreyol3'), 'none', 'not-reviewed'],
    ]);
    expect(out.sources[0]).toMatchObject({ published: '2025-03-01', duration_min: 41, speaker: 'Pastè Jan', tradition: 'pentecostal' });
    expect(out.sources[2].notes).toMatch(/transcription failed: \[scout\] no audio after download/);
    expect(out.excerpts.map((e: { id: string; text: string; where: string; confidence: string; heard_as: string }) => [e.id, e.text, e.where, e.confidence, e.heard_as])).toEqual([
      ['E1', 'Pa san Jezi, tout lwa ak tout demon dwe soti!', '00:07-00:15', 'medium', 'machine-transcript'],
      ['E2', 'Le Père, le Fils et le Saint-Esprit sont un seul Dieu.', '01:00-01:05', 'medium', 'auto-captions'],
    ]);
    expect(await fsp.readFile(path.join(home, 'inbox', file.replace('.json', '.md')), 'utf8')).toMatch(/E3 \(S1\): quote not found in the transcript/);

    // done: lastSuccessAt moved, one inbox line (from the excerpt run), sources remembered
    expect((await m.readRoutines()).routines[0].lastSuccessAt).toBeTruthy();
    const inbox = (await fsp.readFile(path.join(home, 'team', 'inbox.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ runId: s2.id, status: 'done', summary: '3 sources, 2 excerpts checked against the transcripts, 1 dropped' });

    // a second job: the same sermons are not logged again, and they're listed in the search prompt
    await fsp.writeFile(path.join(home, 'answers', 'search.md'), search([CANDS[0], CANDS[1]]));
    await m.runRoutine('rahhal-scout');
    await settle(m);
    const third = (await m.listRuns())[2];
    expect(third.routine).toMatchObject({ outcome: 'failed' });
    expect(third.routine!.note).toMatch(/already logged in an earlier run/);
    const sp2 = (await args('search'))[(await args('search')).indexOf('-p') + 1];
    expect(sp2).toContain('- Batay Espirityèl (page title)');
  });

  it('won’t start a new job while one is still being transcribed', async () => {
    process.env.AGENT_HUB_SCOUT_TRANSCRIBE = path.resolve(__dirname, 'fake-transcribe.mjs');
    const m = await mods();
    await setup(m);
    await m.runRoutine('rahhal-scout');
    for (let i = 0; i < 200 && (!(await m.scoutBusy()) || (await m.listRuns()).some(r => r.routine?.id === 'rahhal-scout' && r.routine.processed !== 'done')); i++) { await m.finishRoutineRuns(); await new Promise(r => setTimeout(r, 30)); }
    await expect(m.runRoutine('rahhal-scout')).rejects.toThrow(/still working on run/);
    await settle(m);
  });

  it('Antigravity still can’t run kinds that need to read files', async () => {
    const m = await mods();
    await setup(m);
    await m.upsertRoutine({ id: 'plan', name: 'Plan', kind: 'orchestrator-plan', agentId: (await m.readRoster()).agents[0].id, assignmentId: (await m.readRoster()).agents[0].assignments[0].id,
      buildingId: 'taqwa:haitian-dawah', providers: ['antigravity'], maxTasks: 3, brief: 'x' });
    await expect(m.runRoutine('plan')).rejects.toThrow(/Antigravity can’t run this read-only/);
  });
});

describe('the Scout after a network outage', () => {
  it('retries a transcription that failed on the network and an excerpt run whose sign-in couldn’t refresh', async () => {
    await fsp.writeFile(path.join(home, 'fixtures.json'), JSON.stringify({ ...FIXTURES, failOnce: [Y('kreyol1')] }));
    process.env.FAKE_AGY_FAIL_ONCE = 'excerpt';
    process.env.AGENT_HUB_SCOUT_RETRY_MS = '0';
    try {
      const m = await mods();
      await setup(m);
      await m.runRoutine('rahhal-scout');
      const runs = await settle(m, 30_000);
      const ex = runs.filter(r => r.routine?.stage?.name === 'excerpt');
      expect(ex.map(r => r.routine!.outcome)).toEqual(['failed', 'success']);
      expect(ex[0].routine!.note).toMatch(/authentication failed/);
      const b = (await m.readBatches()).batches[0];
      expect(b).toMatchObject({ state: 'done', retries: 1 });
      expect(b.items.find(i => i.url === Y('kreyol1'))).toMatchObject({ state: 'ready', transcript: 'machine-transcript', tries: 1 });
      const file = (await fsp.readdir(path.join(home, 'inbox'))).find(f => f.endsWith('.json'))!;
      const out = JSON.parse(await fsp.readFile(path.join(home, 'inbox', file), 'utf8'));
      expect(out.excerpts.map((e: { id: string }) => e.id)).toEqual(['E1', 'E2']); // E1 needed the retried transcript
    } finally { delete process.env.FAKE_AGY_FAIL_ONCE; delete process.env.AGENT_HUB_SCOUT_RETRY_MS; }
  });
});

describe('a transcription stopped for time', () => {
  it('resumes from its saved blocks on each retry, and attempts that saved more don’t use up the retries', async () => {
    await fsp.writeFile(path.join(home, 'fixtures.json'), JSON.stringify({ ...FIXTURES, slow: { [Y('kreyol1')]: 5 } }));
    Object.assign(process.env, { AGENT_HUB_SCOUT_RETRY_MS: '0', AGENT_HUB_SCOUT_TIME_FACTOR: '0.0001' }); // the limit becomes ~0.7 s
    try {
      const m = await mods();
      await setup(m);
      await m.runRoutine('rahhal-scout');
      let note = '';
      for (let i = 0; i < 300 && !note; i++) {
        await m.finishRoutineRuns(); await m.tickScout();
        note = (await m.readBatches()).batches[0]?.items.find(x => x.url === Y('kreyol1') && x.state === 'transcribing' && /saved/.test(x.note ?? ''))?.note ?? '';
        await new Promise(r => setTimeout(r, 30));
      }
      expect(note).toMatch(/^transcribing: \d of 5 min saved/);
      await settle(m, 30_000);
      const it = (await m.readBatches()).batches[0].items.find(x => x.url === Y('kreyol1'))!;
      expect(it).toMatchObject({ state: 'ready', transcript: 'machine-transcript', savedBlocks: 4 }); // 5 attempts, more than MAX_TRIES (3)
      expect(it.tries ?? 0).toBe(0);
    } finally { delete process.env.AGENT_HUB_SCOUT_RETRY_MS; delete process.env.AGENT_HUB_SCOUT_TIME_FACTOR; }
  });
});

describe('YouTube-first channel registry (deep vs periodic discovery)', () => {
  it('never counts recordings held back by a limit against a channel, and brings a wrongly skipped channel back', async () => {
    const { mergeChannels, formatChannelsMd } = await import('@/lib/scout');
    const start = { version: 1 as const, queriesTried: [], channels: [
      { key: 'youtube:name:radio tele rapha', platform: 'youtube', name: 'Radio Tele Rapha', url: null, status: 'skip' as const, firstSeen: '2026-12-11', lastChecked: '2026-12-12', videosLogged: 0, emptyChecks: 1, queriesUsed: [], notes: null },
    ] };
    const r = mergeChannels(start, [
      { platform: 'youtube', name: 'Radio Tele Rapha', usableCount: 0, failedCount: 0, heldCount: 2 },
      { platform: 'youtube', channelId: 'UC_LONG', name: 'Long Sermons', usableCount: 0, failedCount: 0, heldCount: 1 },
    ], '2026-12-17');
    expect(r.doc.channels.find(c => c.name === 'Radio Tele Rapha')).toMatchObject({ status: 'active', emptyChecks: 0, waiting: 2 });
    expect(r.doc.channels.find(c => c.key === 'youtube:UC_LONG')).toMatchObject({ status: 'active', emptyChecks: 0, waiting: 1 });
    // held twice in a row is still never a skip
    const again = mergeChannels(r.doc, [{ platform: 'youtube', channelId: 'UC_LONG', name: 'Long Sermons', usableCount: 0, failedCount: 0, heldCount: 1 }], '2026-12-18');
    expect(again.doc.channels.find(c => c.key === 'youtube:UC_LONG')?.status).toBe('active');
    // waiting is as of the last check
    const used = mergeChannels(again.doc, [{ platform: 'youtube', channelId: 'UC_LONG', name: 'Long Sermons', usableCount: 1, failedCount: 0, heldCount: 0 }], '2026-12-19');
    expect(used.doc.channels.find(c => c.key === 'youtube:UC_LONG')).toMatchObject({ waiting: 0, videosLogged: 1 });
    expect(formatChannelsMd(r.doc)).toContain('| Waiting |');
  });

  it('tracks newly discovered channels, never duplicates, skips dead channels, and periodic mode skips already-discovered non-priority accounts', async () => {
    const { mergeChannels } = await import('@/lib/scout');
    const init = mergeChannels({ version: 1, queriesTried: [], channels: [] }, [
      { platform: 'youtube', channelId: 'UC1', name: 'Legliz Bethel', url: 'https://youtube.com/@bethel', usableCount: 1, failedCount: 0 },
      { platform: 'youtube', channelId: 'UC_DEAD', name: 'Dead Channel', url: null, usableCount: 0, failedCount: 1 },
    ], '2026-12-12', ['batay espirityèl']);
    expect(init.added).toHaveLength(2);
    expect(init.doc.channels.find(c => c.key === 'youtube:UC1')?.status).toBe('active');
    // one empty check is not enough to skip a channel
    expect(init.doc.channels.find(c => c.key === 'youtube:UC_DEAD')).toMatchObject({ status: 'active', emptyChecks: 1 });
    expect(init.doc.queriesTried).toEqual(['batay espirityèl']);

    // Re-observing UC1 adds to videosLogged without creating a duplicate row; a second empty check skips UC_DEAD
    const second = mergeChannels(init.doc, [
      { platform: 'youtube', channelId: 'UC1', name: 'Legliz Bethel', usableCount: 2, failedCount: 0 },
      { platform: 'youtube', channelId: 'UC_DEAD', name: 'Dead Channel', usableCount: 0, failedCount: 1 },
    ], '2026-12-13', ['batay espirityèl', 'san Jezi']);
    expect(second.added).toHaveLength(0);
    expect(second.doc.channels.find(c => c.key === 'youtube:UC1')?.videosLogged).toBe(3);
    expect(second.doc.channels.find(c => c.key === 'youtube:UC_DEAD')?.status).toBe('skip');
    expect(second.doc.queriesTried).toEqual(['batay espirityèl', 'san Jezi']);

    // E2E periodic mode: Legliz Bethel Miami is already active in channels.json, so periodic mode drops it in code
    const m = await mods();
    await setup(m);
    const chanFile = path.join(home, 'channels.json');
    await fsp.writeFile(chanFile, JSON.stringify({
      version: 1,
      queriesTried: ['batay espirityèl'],
      channels: [
        { key: 'youtube:name:legliz bethel miami', platform: 'youtube', name: 'Legliz Bethel Miami', url: null, status: 'active', firstSeen: '2026-12-11', lastChecked: '2026-12-11', videosLogged: 1, emptyChecks: 0, queriesUsed: [], notes: null },
        { key: 'youtube:name:legliz okap', platform: 'youtube', name: 'Legliz Okap', url: null, status: 'skip', firstSeen: '2026-12-11', lastChecked: '2026-12-11', videosLogged: 0, emptyChecks: 2, queriesUsed: [], notes: null },
      ],
    }));
    const rt = (await m.readRoutines()).routines.find(r => r.id === 'rahhal-scout')!;
    if (rt.kind !== 'dawah-scout') throw new Error('expected dawah-scout');
    await m.upsertRoutine({ ...rt, searchMode: 'periodic' });
    await m.runRoutine('rahhal-scout');
    const runs = await settle(m);
    const searchRun = runs.find(r => !r.routine?.stage)!;
    expect(searchRun.text).toContain('Channel registry (YouTube-first, mode: periodic)');
    expect(searchRun.text).toContain('Skipped channels (NEVER propose these again): Legliz Okap');
    expect(searchRun.text).toContain('Already discovered (1) — DO NOT propose these again');
    // Only french1 (Église Port-au-Prince, new channel) was opened; Legliz Bethel Miami & Legliz Okap were dropped
    const b = (await m.readBatches()).batches[0];
    expect(b.items.map(i => i.url)).toEqual([Y('french1')]);
    const savedChan = JSON.parse(await fsp.readFile(chanFile, 'utf8'));
    expect(savedChan.channels.some((c: { name: string }) => c.name === 'Église Port-au-Prince')).toBe(true);
  });
});
