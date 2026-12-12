import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { checkCreole, spliceCreoleQuran } from '@/lib/dawah-creole';
import { resolveQuranRef } from '@/lib/dawah-validate';
import type { Lesson } from '@/lib/dawah-strategy';

// Baligh, the Haitian Creole Linguist (Claude): starts only after the human scholar gate (.scholar.json)
// is open, transcreates into spoken Kreyòl, splices imam-approved quran_ht (or scholar override) verbatim
// in code, approves Lisan's glossary proposals, and hands off to Mutqin's Kreyòl back-check (revising
// automatically if back-check returns revise-creole, up to maxRevisions).

const EN_MAP: Record<string, string> = {
  '1:1': 'In the name of Allāh, the Entirely Merciful, the Especially Merciful.',
  '112:1': 'Say, "He is Allāh, [who is] One,',
  '112:2': 'Allāh, the Eternal Refuge.',
  '112:3': 'He neither begets nor is born,',
  '112:4': 'Nor is there to Him any equivalent."',
};
const HT_APPROVED: Record<string, string> = {
  '1:1': 'Nan non Allah, Sila a ki Gen anpil Mizèrikòd la, Sila a ki Toujou Gen Mizèrikòd la.',
};
const HT_STATUSES: Record<string, string> = {
  '1:1': 'approved',
  '112:1': 'awaiting_review', '112:2': 'awaiting_review', '112:3': 'awaiting_review', '112:4': 'awaiting_review',
};
const ENG_SECTIONS = [
  { name: 'Opening', text: 'You already know God. “In the name of Allāh…” (Qur’an 1:1, Saheeh International)' },
  { name: 'Who God is', text: 'Listen: “Say, He is Allāh, One…” (Qur’an 112:1-4, Saheeh International)' },
  { name: 'Reflection', text: 'Compare [BIBLE Deuteronomy 6:4]. Tonight, who will you call on?' },
];

describe('pure checks: splicing approved Kreyòl, checkCreole, glossary approvals', () => {
  const r1 = resolveQuranRef('1:1', EN_MAP, HT_APPROVED, {}, HT_STATUSES);
  const r112 = resolveQuranRef('112:1-4', EN_MAP, HT_APPROVED, {}, HT_STATUSES);

  it('splices imam-approved quran_ht text in code and keeps unapproved ayahs and Bible placeholders intact', () => {
    const spliced = spliceCreoleQuran([
      { name: 'Ouvèti', text: 'Kòmanse konsa: [QURAN 1:1]' },
      { name: 'Kiyès Bondye ye', text: 'Tande: [QURAN 112:1-4]' },
      { name: 'Refleksyon', text: 'Gade [BIBLE Deuteronomy 6:4]. Kiyès w ap rele aswè a?' },
    ], [r1, r112]);
    expect(spliced[0].text).toContain(`“${HT_APPROVED['1:1']}” (Koran 1:1)`);
    expect(spliced[1].text).toContain('[QURAN 112:1-4]');
    expect(spliced[2].text).toContain('[BIBLE Deuteronomy 6:4]');
  });

  it('accepts a clean transcreation, validates glossary reviews, and flags avoid terms or missing question', () => {
    const r = checkCreole({
      title_ht: 'Bondye se Youn Sèl',
      sections: [
        { name: 'Ouvèti', text: 'Frè m ak sè m yo, nou deja konnen Bondye. [QURAN 1:1]' },
        { name: 'Kiyès Bondye ye', text: 'Tande pawòl la: [QURAN 112:1-4]. Evite lwa sa a.' },
        { name: 'Refleksyon', text: 'Gade [BIBLE Deuteronomy 6:4]. Pense sou sa aswè a.' },
      ],
      glossary_reviews: [
        { term: 'bondye', decision: 'approved', dawah_use: 'use', notes: 'Clear Creator term.' },
        { term: 'NotInGlossary', decision: 'approved' },
      ],
      notes_for_backcheck: 'Check 1:1 framing.',
    }, {
      lessonId: 'L1', titleHt: 'Bondye se Youn', englishSections: ENG_SECTIONS,
      resolvedQuran: [r1, r112], avoidTerms: ['lwa'], glossaryTerms: ['Bondye', 'lwa'], minutes: 1,
    });
    if ('fail' in r) throw new Error(r.fail);
    expect(r.creole.sections[0].text).toContain(`“${HT_APPROVED['1:1']}” (Koran 1:1)`);
    expect(r.creole.sections[1].text).toContain('[QURAN 112:1-4]');
    expect(r.glossaryReviews).toEqual([{ term: 'Bondye', decision: 'approved', dawah_use: 'use', notes: 'Clear Creator term.' }]);
    expect(r.notes.some(n => /avoid/.test(n))).toBe(true);
    expect(r.notes.some(n => /reflection question/.test(n))).toBe(true);
    expect(r.notes.some(n => /NotInGlossary/.test(n))).toBe(true);
    expect(r.notes.some(n => /112:1-4.*no imam-approved/.test(n))).toBe(true);
  });

  it('refuses section mismatch, translating an unapproved ayah, or quoting Qur’an/hadith from memory', () => {
    const base = { lessonId: 'L1', titleHt: 'Bondye', englishSections: ENG_SECTIONS, resolvedQuran: [r1, r112], avoidTerms: [], glossaryTerms: [], minutes: 12 };
    // section count mismatch
    expect(checkCreole({ sections: [{ name: 'A', text: '[QURAN 1:1] [QURAN 112:1-4]' }, { name: 'B', text: 'x?' }] }, base))
      .toMatchObject({ fail: expect.stringMatching(/at least 3/) });
    // unapproved 112:1-4 translated instead of keeping placeholder
    expect(checkCreole({ sections: [
      { name: 'A', text: '[QURAN 1:1]' },
      { name: 'B', text: 'Li se sèl Bondye ki pa fè pitit.' },
      { name: 'C', text: 'Kiyès w ap rele?' },
    ] }, base)).toMatchObject({ fail: expect.stringMatching(/no imam-approved Kreyòl yet/) });
    // invented hadith quote from memory
    expect(checkCreole({ sections: [
      { name: 'A', text: '[QURAN 1:1] The Prophet said, "O My servants, I have forbidden oppression for Myself and among you."' },
      { name: 'B', text: '[QURAN 112:1-4]' },
      { name: 'C', text: 'Kiyès?' },
    ] }, base)).toMatchObject({ fail: expect.stringMatching(/not in the code-supplied approved sources/) });
  });
});

/* ---------- E2E: scholar gate → Baligh → glossary approval → Mutqin back-check → revision → pass ---------- */

let home: string;
let server: http.Server | null = null;
let serverUrl = '';

const root = () => path.join(home, 'curriculum');
const platformDir = () => path.join(home, 'quran-platform');
const answer = (report: string, j: unknown) => `${report}\n\n\`\`\`json\n${JSON.stringify(j)}\n\`\`\`\n`;

const LESSON: Lesson = {
  id: 'L1', order: 1, title: 'Bondye se Youn', title_ht: 'Bondye se Youn', theme: 'who-god-is', goal: 'Know God is one.',
  starts_from: 'Bondye as Creator', path: ['Open', 'Tawhid', 'Reflection'], quran: ['Qur’an 1:1 (to verify)', 'Qur’an 112:1-4 (to verify)'],
  bible_bridges: ['Deuteronomy 6:4'], meets: [], cautions: [], words: { use: ['Bondye'], avoid: [] }, reflection: 'Who do you call on?', builds_on: [], supports: ['D1/F1'],
};

async function mods() {
  vi.resetModules();
  return {
    ...await import('@/lib/server/roster'),
    ...await import('@/lib/server/routines'),
    ...await import('@/lib/server/runs'),
    ...await import('@/lib/server/team'),
    ...await import('@/lib/server/kinds/dawah-validate'),
    ...await import('@/lib/server/kinds/dawah-creole'),
    scholarApi: await import('@/app/api/dawah/scholar/route'),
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

describe('Baligh, the Haitian Creole Linguist (E2E)', () => {
  beforeEach(async () => {
    home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-creole-'));
    for (const d of ['curriculum/agents/shared', 'curriculum/agents/roles', 'curriculum/research', 'curriculum/reference', 'curriculum/strategy', 'curriculum/drafts/L1-bondye-se-youn', 'quran-platform/lib/reference', 'answers']) {
      await fsp.mkdir(path.join(home, d), { recursive: true });
    }
    await fsp.writeFile(path.join(root(), 'agents/shared/mission.md'), '# The mission');
    await fsp.writeFile(path.join(root(), 'agents/roles/creole-linguist.md'), '# Your role: the Haitian Creole Linguist');
    await fsp.writeFile(path.join(root(), 'agents/roles/quranic-validator.md'), '# Your role: the Quranic Validator');
    await fsp.writeFile(path.join(root(), 'strategy/series.json'), JSON.stringify({ run: 's1', series: { title: 'Bondye se Youn' }, lessons: [LESSON] }));
    await fsp.writeFile(path.join(root(), 'research/glossary.json'), JSON.stringify({
      version: 1,
      entries: [
        { id: 'G301', term: 'Bondye', en: 'God', dawah_use: 'use', instead: null, status: 'proposed' },
        { id: 'G302', term: 'lwa', en: 'spirit', dawah_use: 'avoid', instead: 'lespri', status: 'proposed' },
      ],
    }));
    await fsp.writeFile(path.join(root(), 'reference/vokabile-seed.tsv'), 'phase\tcategory\tarabic\ttransliteration\tkreyol\texplanation\nFaz 1\tKwayans\tتَوْحِيد\tTawhid\tInisite Allah\tFondasyon Izlam.\n');
    await fsp.writeFile(path.join(platformDir(), 'lib/reference/en-saheeh.json'), JSON.stringify(EN_MAP));

    server = http.createServer((req, res) => {
      if (req.method !== 'GET' || req.headers['accept-profile'] !== 'quran_ht') { res.writeHead(400); res.end('bad'); return; }
      const rows = [
        { surah_number: 1, ayah_number: 1, arabic_text: 'بِسْمِ ٱللَّهِ', segments: [{ segment_number: 1, status: 'approved', translation_current: { current_text: HT_APPROVED['1:1'] } }] },
        { surah_number: 112, ayah_number: 1, arabic_text: 'قُلْ هُوَ ٱللَّهُ أَحَدٌ', segments: [{ segment_number: 1, status: 'awaiting_review', translation_current: { current_text: 'UNAPPROVED' } }] },
        { surah_number: 112, ayah_number: 2, arabic_text: 'ٱللَّهُ ٱلصَّمَدُ', segments: [{ segment_number: 1, status: 'awaiting_review', translation_current: { current_text: 'UNAPPROVED' } }] },
        { surah_number: 112, ayah_number: 3, arabic_text: 'لَمْ يَلِدْ وَلَمْ يُولَدْ', segments: [{ segment_number: 1, status: 'awaiting_review', translation_current: { current_text: 'UNAPPROVED' } }] },
        { surah_number: 112, ayah_number: 4, arabic_text: 'وَلَمْ يَكُن لَّهُۥ كُفُوًا أَحَدٌۢ', segments: [{ segment_number: 1, status: 'awaiting_review', translation_current: { current_text: 'UNAPPROVED' } }] },
      ];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(rows));
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    serverUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    Object.assign(process.env, {
      AGENT_HUB_HOME: home,
      AGENT_HUB_CLAUDE_BIN: path.resolve(__dirname, 'fake-cli.mjs'),
      AGENT_HUB_QURAN_PLATFORM_DIR: platformDir(),
      AGENT_HUB_QURAN_SUPABASE_URL: serverUrl,
      AGENT_HUB_QURAN_SUPABASE_KEY: 'test-key',
      FAKE_ANSWER_DIR: path.join(home, 'answers'),
    });
    delete process.env.FAKE_MODE;
    delete process.env.FAKE_ANSWER_FILE;
  });

  afterEach(async () => {
    const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval> };
    if (g.__agentHubRoutineWatch) { clearInterval(g.__agentHubRoutineWatch); g.__agentHubRoutineWatch = undefined; }
    await new Promise(r => setTimeout(r, 2500));
    if (server) { await new Promise<void>(r => server!.close(() => r())); server = null; }
    delete process.env.AGENT_HUB_QURAN_PLATFORM_DIR;
    delete process.env.AGENT_HUB_QURAN_SUPABASE_URL;
    delete process.env.AGENT_HUB_QURAN_SUPABASE_KEY;
    await fsp.rm(home, { recursive: true, force: true });
  });

  it('refuses before scholar sign-off, auto-starts after sign-off, splices approved Kreyòl, approves glossary, and handles a back-check revision loop', async () => {
    const m = await mods();
    const b = 'taqwa:haitian-dawah';
    const asg = async (id: string) => (await m.reserveAssignment(id, b, 'claude')).assignment;
    const khatib = await m.createAgent({ name: 'Khatib', provider: 'claude', persona: 'Scriptwriter.' });
    const mutqin = await m.createAgent({ name: 'Mutqin', provider: 'claude', persona: 'Validator.' });
    const baligh = await m.createAgent({ name: 'Baligh', provider: 'claude', persona: 'Creole Linguist.' });

    await m.upsertRoutine({ id: 'khatib-scripts', name: 'Scripts', kind: 'dawah-script', agentId: khatib.id, assignmentId: (await asg(khatib.id)).id, buildingId: b, providers: ['claude'], minutes: 12, rootDir: root(), brief: '# Script' });
    await m.upsertRoutine({ id: 'mutqin-backcheck', name: 'Back-check', kind: 'dawah-validate', mode: 'back-check', agentId: mutqin.id, assignmentId: (await asg(mutqin.id)).id, buildingId: b, providers: ['claude'], scriptRoutineId: 'khatib-scripts', rootDir: root(), brief: '# Back-check' });
    await m.upsertRoutine({ id: 'baligh-creole', name: 'Kreyòl transcreation', kind: 'dawah-creole', agentId: baligh.id, assignmentId: (await asg(baligh.id)).id, buildingId: b, providers: ['claude'], scriptRoutineId: 'khatib-scripts', maxRevisions: 2, rootDir: root(), brief: '# Creole' });

    // Seed a validated English draft waiting at awaiting-scholar
    const draftMd = path.join(root(), 'drafts/L1-bondye-se-youn/2026-12-11-d1.md');
    await fsp.writeFile(draftMd, '# Draft');
    await fsp.writeFile(draftMd.replace(/\.md$/, '.json'), JSON.stringify({
      lesson: 'L1', title: 'Bondye se Youn', minutes: 12,
      sections: [
        { name: 'Opening', text: 'You know God. [QURAN 1:1]' },
        { name: 'Who God is', text: 'Listen: [QURAN 112:1-4]' },
        { name: 'Reflection', text: 'Compare [BIBLE Deuteronomy 6:4]. Who will you call on?' },
      ],
      notes_for_linguist: 'Use warm Haitian voice.',
    }));
    await fsp.writeFile(draftMd.replace(/\.md$/, '.review.json'), JSON.stringify({ verdict: 'ready', status: 'ready-for-validation', summary: 'Ready', checklist: {}, path: [], changes: [], for_validator: '' }));
    await fsp.writeFile(m.validationFile(draftMd), JSON.stringify({ mode: 'english', verdict: 'pass', status: 'awaiting-scholar', summary: 'OK', references: [], unresolved: [], issues: [], for_scholar: '', draft: draftMd, run: 'v1', date: '2026-12-11', quran_sources: [], quran_ht_reachable: true }));
    await fsp.writeFile(m.validatedFile(draftMd), JSON.stringify({ agent: 'quranic-validator', lesson: 'L1', title: 'Bondye se Youn', draft: path.basename(draftMd), validationRun: 'v1', date: '2026-12-11', status: 'awaiting-scholar', sections: ENG_SECTIONS, unresolved: [] }));
    await m.withLedger('khatib-scripts', l => { l.items = [{ kind: 'dawah-script', key: 'L1|bondye se youn', runId: 'd1', at: '2026-12-11T00:00:00Z', outcome: 'drafted', data: { file: draftMd, revision: 0 } }]; });

    // Gate closed → Baligh refuses!
    await expect(m.runRoutine('baligh-creole')).rejects.toThrow(/No scholar-approved lesson/);

    // Prepare Baligh's answer and Mutqin's first back-check (revise-creole)
    const override112 = 'Di: Li menm, Allah, se Youn sèl.';
    await fsp.writeFile(path.join(home, 'answers/Baligh.md'), answer('# Bondye se Youn', {
      agent: 'creole-linguist', lesson: 'L1', title_ht: 'Bondye se Youn Sèl',
      sections: [
        { name: 'Ouvèti', text: 'Frè m ak sè m yo, kòmanse konsa: [QURAN 1:1]' },
        { name: 'Kiyès Bondye ye', text: 'Tande pawòl la: [QURAN 112:1-4]' },
        { name: 'Refleksyon', text: 'Gade [BIBLE Deuteronomy 6:4]. Aswè a, kiyès w ap rele?' },
      ],
      glossary_reviews: [{ term: 'Bondye', decision: 'approved', dawah_use: 'use', notes: 'Approved for opening bridge.' }],
      notes_for_backcheck: 'Used scholar override for 112:1-4.',
      notes_for_peer_reviewer: 'Check spoken flow.',
    }));
    await fsp.writeFile(path.join(home, 'answers/Mutqin.md'), answer('Revise one phrase.', {
      agent: 'quranic-validator', mode: 'back-check', verdict: 'revise-creole', summary: 'Clarify opening line.',
      faithfulness: { meaning_preserved: false, scripture_accurate: true, no_doctrinal_drift: true },
      issues: [{ section: 'Ouvèti', quote: 'kòmanse konsa', severity: 'blocking', issue: 'Too abrupt.', fix: 'Keep the Creator bridge.' }],
      for_peer_reviewer: '',
    }));

    // Human scholar signs off via API → auto-starts Baligh (rev 0) → auto-starts Mutqin back-check (revise-creole)
    const res = await m.scholarApi.POST(new Request('http://localhost:3039/api/dawah/scholar', {
      method: 'POST',
      headers: { host: 'localhost:3039', 'x-agent-hub': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ rootDir: root(), draft: path.relative(path.join(root(), 'drafts'), draftMd), approved: true, scholar: 'Imam Jean', creole_overrides: { '112:1-4': override112 }, notes: 'Signed.' }),
    }));
    expect(res.status).toBe(200);

    let runs = await settle(m, rs => rs.some(r => r.routine?.id === 'mutqin-backcheck' && r.routine.processed === 'done'));
    const b1 = runs.find(r => r.routine?.id === 'baligh-creole')!;
    expect(b1.routine).toMatchObject({ trigger: 'dispatch', outcome: 'success' });
    expect(b1.text).toContain('Inisite Allah'); // seed list included
    expect(b1.text).toContain(HT_APPROVED['1:1']);

    // Check spliced Kreyòl and glossary approval!
    const ht1 = JSON.parse(await fsp.readFile(m.creoleFile(draftMd), 'utf8'));
    expect(ht1.sections[0].text).toContain(`“${HT_APPROVED['1:1']}” (Koran 1:1)`);
    expect(ht1.sections[1].text).toContain(`“${override112}” (Koran 112:1-4)`);
    const gloss = JSON.parse(await fsp.readFile(path.join(root(), 'research/glossary.json'), 'utf8'));
    expect(gloss.entries[0]).toMatchObject({ term: 'Bondye', status: 'approved', approved_by: 'Baligh' });
    expect(gloss.entries[1]).toMatchObject({ term: 'lwa', status: 'proposed' });

    // Now Mutqin passes the revised Kreyòl → Baligh revision 1 + Mutqin back-check #2 run automatically!
    await fsp.writeFile(path.join(home, 'answers/Mutqin.md'), answer('Faithful.', {
      agent: 'quranic-validator', mode: 'back-check', verdict: 'pass', summary: 'Faithful to English.',
      faithfulness: { meaning_preserved: true, scripture_accurate: true, no_doctrinal_drift: true },
      issues: [], for_peer_reviewer: 'Ready for peer review.',
    }));
    runs = await settle(m, rs => rs.filter(r => r.routine?.id === 'mutqin-backcheck' && r.routine.processed === 'done').length === 2);
    const balighRuns = runs.filter(r => r.routine?.id === 'baligh-creole').sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    expect(balighRuns).toHaveLength(2);
    expect(balighRuns[1].text).toContain('## This is revision 1: the Quranic Validator sent your last Kreyòl draft back');
    expect(balighRuns[1].text).toContain('Keep the Creator bridge.');

    const { states } = await m.validationStates(root(), 'khatib-scripts');
    expect(states[0].stage).toBe('ready-for-peer-review');
  });
});
