import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  checkBackCheck, checkEnglishValidation, checkScholarApproval,
  parseQuranRef, resolveQuranRef, spliceEnglishQuran,
} from '@/lib/dawah-validate';
import type { Lesson } from '@/lib/dawah-strategy';

// Mutqin, the Quranic Validator (Claude): validates ready-for-validation English drafts against code-fetched
// Saheeh International text, splices approved Qur'an text in code, flags unresolved refs and all [HADITH …]
// placeholders for the human scholar, never crosses the human scholar gate (.scholar.json), and back-checks
// Kreyòl transcreations against approved English + imam-approved quran_ht wording.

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
const SECTIONS = [
  { name: 'Opening', text: 'You already know God as Creator. [QURAN 1:1] Begin with His name.' },
  { name: 'Who God is', text: 'Listen to how God describes Himself: [QURAN 112:1-4] And remember [HADITH Sahih Muslim 2577].' },
  { name: 'Reflection', text: 'Compare [BIBLE Deuteronomy 6:4]. Tonight, who will you call on?' },
];

describe('pure checks: parsing, resolving, splicing, English validation, scholar gate, back-check', () => {
  it('parses and resolves Qur’an refs, keeping unapproved Kreyòl out of htApprovedText', () => {
    expect(parseQuranRef('Qur’an 112:1–4')).toMatchObject({ surah: 112, start: 1, end: 4, label: '112:1-4', keys: ['112:1', '112:2', '112:3', '112:4'] });
    expect(parseQuranRef('999:1')).toBeNull();
    const r1 = resolveQuranRef('1:1', EN_MAP, HT_APPROVED, {}, HT_STATUSES);
    expect(r1).toMatchObject({ unresolved: false, normalized: '1:1', htApprovedComplete: true, htApprovedText: HT_APPROVED['1:1'] });
    const r112 = resolveQuranRef('112:1-4', EN_MAP, HT_APPROVED, {}, HT_STATUSES);
    expect(r112).toMatchObject({ unresolved: false, normalized: '112:1-4', htApprovedComplete: false, htApprovedText: null });
    expect(r112.enText).toContain('He neither begets nor is born');
    const bad = resolveQuranRef('2:999', EN_MAP);
    expect(bad.unresolved).toBe(true);
  });

  it('splices approved Saheeh International text in code and keeps hadith, bible, and unresolved refs intact', () => {
    const r1 = resolveQuranRef('1:1', EN_MAP);
    const r112 = resolveQuranRef('112:1-4', EN_MAP);
    const spliced = spliceEnglishQuran(SECTIONS, new Map([['1:1', r1], ['112:1-4', r112]]));
    expect(spliced[0].text).toContain('“In the name of Allāh, the Entirely Merciful, the Especially Merciful.” (Qur’an 1:1, Saheeh International)');
    expect(spliced[1].text).toContain('(Qur’an 112:1-4, Saheeh International)');
    expect(spliced[1].text).toContain('[HADITH Sahih Muslim 2577]');
    expect(spliced[2].text).toContain('[BIBLE Deuteronomy 6:4]');
  });

  it('passes a clean English draft to awaiting-scholar, forces hadith to needs-scholar, and refuses quotes from memory', () => {
    const resolved = [resolveQuranRef('1:1', EN_MAP), resolveQuranRef('112:1-4', EN_MAP)];
    const r = checkEnglishValidation({
      verdict: 'pass',
      summary: 'Accurate Meccan presentation.',
      references: [
        { kind: 'quran', ref: '1:1', status: 'ok', note: 'Matches opening.' },
        { kind: 'quran', ref: '112:1-4', status: 'ok', note: 'Core Tawhid passage.' },
        { kind: 'hadith', ref: 'Sahih Muslim 2577', status: 'ok', note: 'Known hadith qudsi.' },
        { kind: 'bible', ref: 'Deuteronomy 6:4', status: 'ok', note: 'Fair bridge.' },
      ],
      issues: [],
      for_scholar: 'Please verify and supply approved text for Sahih Muslim 2577.',
    }, { sections: SECTIONS, refs: { quran: ['1:1', '112:1-4'], hadith: ['Sahih Muslim 2577'], bible: ['Deuteronomy 6:4'] }, resolvedQuran: resolved });
    if ('fail' in r) throw new Error(r.fail);
    expect(r.validation.status).toBe('awaiting-scholar');
    expect(r.validation.references.find(x => x.kind === 'hadith')?.status).toBe('needs-scholar');
    expect(r.validation.unresolved).toEqual([expect.objectContaining({ kind: 'hadith', key: 'hadith:Sahih Muslim 2577' })]);
    expect(r.validatedSections?.[1].text).toContain('(Qur’an 112:1-4, Saheeh International)');
    expect(r.validatedSections?.[1].text).toContain('[HADITH Sahih Muslim 2577]');

    // refuses Qur'an/hadith quote invented from memory
    const invented = checkEnglishValidation({
      verdict: 'pass',
      summary: 'As the Prophet said, "O My servants, I have forbidden oppression for Myself and made it forbidden among you."',
      references: [], issues: [],
    }, { sections: SECTIONS, refs: { quran: ['1:1'], hadith: [], bible: [] }, resolvedQuran: [resolved[0]] });
    expect(invented).toMatchObject({ fail: expect.stringMatching(/not in the code-supplied source/) });
  });

  it('downgrades pass to revise on blocking issues or misapplied refs, and checks section names/quotes', () => {
    const resolved = [resolveQuranRef('1:1', EN_MAP)];
    const r = checkEnglishValidation({
      verdict: 'pass',
      summary: 'Needs a fix.',
      references: [{ kind: 'quran', ref: '1:1', status: 'misapplied', note: 'Wrong context.' }],
      issues: [
        { section: 'Opening', quote: 'Begin with His name', severity: 'blocking', issue: 'Overstates point.', fix: 'Keep it simple.' },
        { section: 'Opening', quote: 'not in draft', severity: 'caution', issue: 'Minor note.', fix: 'Clarify.' },
        { section: 'Ghost', quote: '', severity: 'blocking', issue: 'Dropped.', fix: '' },
      ],
    }, { sections: SECTIONS, refs: { quran: ['1:1'], hadith: [], bible: [] }, resolvedQuran: resolved });
    if ('fail' in r) throw new Error(r.fail);
    expect(r.validation.status).toBe('revise');
    expect(r.validatedSections).toBeNull();
    expect(r.validation.issues).toHaveLength(2);
    expect(r.validation.issues[1].quote).toBe('');
    expect(r.notes.some(n => /pass → revise/.test(n))).toBe(true);
    expect(r.notes.some(n => /Ghost/.test(n))).toBe(true);
  });

  it('enforces the human scholar gate strictly (exact draft, validationRun, and unresolved refs handled)', () => {
    const ctx = {
      draftBase: '2026-12-11-r1.md', validationRun: 'v1', validationStatus: 'awaiting-scholar' as const,
      unresolved: [{ kind: 'hadith' as const, ref: 'Sahih Muslim 2577', key: 'hadith:Sahih Muslim 2577', reason: 'no source' }],
    };
    expect(checkScholarApproval(null, ctx).ok).toBe(false);
    const badRun = checkScholarApproval({ approved: true, scholar: 'Imam', date: '2026-12-11', draft: '2026-12-11-r1.md', validationRun: 'old', resolved_refs: { 'hadith:Sahih Muslim 2577': 'Approved text' } }, ctx);
    expect(badRun.ok).toBe(false);
    const missingHadith = checkScholarApproval({ approved: true, scholar: 'Imam', date: '2026-12-11', draft: '2026-12-11-r1.md', validationRun: 'v1', resolved_refs: {} }, ctx);
    expect(missingHadith.ok).toBe(false);
    const ok = checkScholarApproval({ approved: true, scholar: 'Sheikh Ahmad', date: '2026-12-11', draft: '2026-12-11-r1.md', validationRun: 'v1', resolved_refs: { 'hadith:Sahih Muslim 2577': 'Scholar-approved wording.' } }, ctx);
    expect(ok.ok).toBe(true);
  });

  it('back-check checks imam-approved Kreyòl verbatim and blocks unapproved ayahs until imam/scholar supplies them', () => {
    const r1 = resolveQuranRef('1:1', EN_MAP, HT_APPROVED, {}, HT_STATUSES);
    const r112 = resolveQuranRef('112:1-4', EN_MAP, HT_APPROVED, {}, HT_STATUSES);
    const goodFaith = { meaning_preserved: true, scripture_accurate: true, no_doctrinal_drift: true };

    // 1:1 matches approved Kreyòl, 112:1-4 keeps placeholder → needs-scholar
    const needSch = checkBackCheck({ verdict: 'pass', summary: 'Faithful.', faithfulness: goodFaith, issues: [] }, {
      sections: [
        { name: 'Ouvèti', text: `Nou kòmanse: “${HT_APPROVED['1:1']}”` },
        { name: 'Kiyès Bondye ye', text: 'Tande pawòl la: [QURAN 112:1-4].' },
      ],
      resolvedQuran: [r1, r112],
    });
    if ('fail' in needSch) throw new Error(needSch.fail);
    expect(needSch.backcheck.status).toBe('needs-scholar');
    expect(needSch.backcheck.missing_creole_quran).toEqual(['112:1-4']);

    // Linguist alters 1:1 approved Kreyòl → revise-creole
    const altered = checkBackCheck({ verdict: 'pass', summary: 'Looks fine.', faithfulness: goodFaith, issues: [] }, {
      sections: [{ name: 'Ouvèti', text: 'Nan non Bondye ki gen mizèrikòd.' }],
      resolvedQuran: [r1],
    });
    if ('fail' in altered) throw new Error(altered.fail);
    expect(altered.backcheck.status).toBe('revise-creole');
    expect(altered.backcheck.faithfulness.scripture_accurate).toBe(false);

    // Scholar supplies Kreyòl override for 112:1-4 and Linguist uses both verbatim → ready-for-peer-review
    const override112 = 'Di: Li menm, Allah, se Youn sèl.';
    const pass = checkBackCheck({ verdict: 'pass', summary: 'Faithful.', faithfulness: goodFaith, issues: [], for_peer_reviewer: 'Check rhythm.' }, {
      sections: [
        { name: 'Ouvèti', text: `“${HT_APPROVED['1:1']}”` },
        { name: 'Kiyès Bondye ye', text: `“${override112}”` },
      ],
      resolvedQuran: [r1, r112],
      scholarCreoleOverrides: { '112:1-4': override112 },
    });
    if ('fail' in pass) throw new Error(pass.fail);
    expect(pass.backcheck.status).toBe('ready-for-peer-review');
  });
});

/* ---------- E2E routine + scholar gate API + fake quran_ht ---------- */

let home: string;
let server: http.Server | null = null;
let serverUrl = '';
let quranHtDown = false;

const root = () => path.join(home, 'curriculum');
const platformDir = () => path.join(home, 'quran-platform');
const answer = (report: string, j: unknown) => `${report}\n\n\`\`\`json\n${JSON.stringify(j)}\n\`\`\`\n`;

const LESSON: Lesson = {
  id: 'L1', order: 1, title: 'Bondye se Youn', title_ht: 'Bondye se Youn', theme: 'who-god-is', goal: 'Know God is one.',
  starts_from: 'Bondye as Creator', path: ['Open with Bondye', 'Tawhid', 'Reflection'], quran: ['Qur’an 1:1 (to verify)', 'Qur’an 112:1-4 (to verify)'],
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

describe('Mutqin, the Quranic Validator (E2E)', () => {
  beforeEach(async () => {
    quranHtDown = false;
    home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-validate-'));
    for (const d of ['curriculum/agents/shared', 'curriculum/agents/roles', 'curriculum/research/dossiers', 'curriculum/research/inbox', 'curriculum/strategy', 'curriculum/drafts/L1-bondye-se-youn', 'quran-platform/lib/reference', 'answers']) {
      await fsp.mkdir(path.join(home, d), { recursive: true });
    }
    await fsp.writeFile(path.join(root(), 'agents/shared/mission.md'), '# The mission');
    await fsp.writeFile(path.join(root(), 'agents/roles/scriptwriter.md'), '# Scriptwriter');
    await fsp.writeFile(path.join(root(), 'agents/roles/strategy-manager.md'), '# Strategy Manager');
    await fsp.writeFile(path.join(root(), 'agents/roles/quranic-validator.md'), '# Your role: the Quranic Validator');
    await fsp.writeFile(path.join(root(), 'research/dossiers/2026-12-11-scout-r1.json'), JSON.stringify({ findings: [{ id: 'F1', finding: 'Bondye.' }] }));
    await fsp.writeFile(path.join(root(), 'strategy/series.json'), JSON.stringify({ run: 's1', series: { title: 'Bondye se Youn' }, dossiers: { D1: '2026-12-11-scout-r1.json' }, lessons: [LESSON] }));
    await fsp.writeFile(path.join(platformDir(), 'lib/reference/en-saheeh.json'), JSON.stringify(EN_MAP));

    // fake read-only Supabase PostgREST for quran_ht
    server = http.createServer((req, res) => {
      if (quranHtDown || req.method !== 'GET' || req.headers['accept-profile'] !== 'quran_ht') {
        res.writeHead(503); res.end('down'); return;
      }
      const rows = [
        { surah_number: 1, ayah_number: 1, arabic_text: '\uFEFFبِسْمِ ٱللَّهِ', segments: [{ segment_number: 1, status: 'approved', translation_current: { current_text: HT_APPROVED['1:1'] } }] },
        { surah_number: 112, ayah_number: 1, arabic_text: 'قُلْ هُوَ ٱللَّهُ أَحَدٌ', segments: [{ segment_number: 1, status: 'awaiting_review', translation_current: { current_text: 'UNAPPROVED DRAFT MUST NOT BE USED' } }] },
        { surah_number: 112, ayah_number: 2, arabic_text: 'ٱللَّهُ ٱلصَّمَدُ', segments: [{ segment_number: 1, status: 'awaiting_review', translation_current: { current_text: 'UNAPPROVED 2' } }] },
        { surah_number: 112, ayah_number: 3, arabic_text: 'لَمْ يَلِدْ وَلَمْ يُولَدْ', segments: [{ segment_number: 1, status: 'awaiting_review', translation_current: { current_text: 'UNAPPROVED 3' } }] },
        { surah_number: 112, ayah_number: 4, arabic_text: 'وَلَمْ يَكُن لَّهُۥ كُفُوًا أَحَدٌۢ', segments: [{ segment_number: 1, status: 'awaiting_review', translation_current: { current_text: 'UNAPPROVED 4' } }] },
      ];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(rows));
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    serverUrl = `http://127.0.0.1:${addr.port}`;

    Object.assign(process.env, {
      AGENT_HUB_HOME: home,
      AGENT_HUB_CLAUDE_BIN: path.resolve(__dirname, 'fake-cli.mjs'),
      AGENT_HUB_QURAN_PLATFORM_DIR: platformDir(),
      AGENT_HUB_QURAN_SUPABASE_URL: serverUrl,
      AGENT_HUB_QURAN_SUPABASE_KEY: 'test-key',
      FAKE_ANSWER_DIR: path.join(home, 'answers'),
      FAKE_ARGS_FILE: path.join(home, 'args.json'),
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

  it('auto-starts after Mudabbir passes a draft, splices Saheeh International, stops at the human scholar gate, then runs back-check after sign-off', async () => {
    const m = await mods();
    const b = 'taqwa:haitian-dawah';
    const asg = async (id: string) => (await m.reserveAssignment(id, b, 'claude')).assignment;
    const mudabbir = await m.createAgent({ name: 'Mudabbir', provider: 'claude', persona: 'Strategy Manager.' });
    const khatib = await m.createAgent({ name: 'Khatib', provider: 'claude', persona: 'Scriptwriter.', reportsTo: mudabbir.id });
    const mutqin = await m.createAgent({ name: 'Mutqin', provider: 'claude', persona: 'Quranic Validator.' });

    const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ');
    await fsp.writeFile(path.join(home, 'answers/Khatib.md'), answer('# Bondye se Youn', {
      lesson: 'L1', title: 'Bondye se Youn',
      sections: SECTIONS.map(s => ({ name: s.name, text: `${s.text} ${words(500)}` })),
      notes_for_validator: 'Check 112:1-4 and Muslim 2577.',
    }));
    await fsp.writeFile(path.join(home, 'answers/Mudabbir.md'), answer('Ready.', {
      verdict: 'ready', summary: 'Ready for Mutqin.',
      checklist: { bridge: true, path: true, reflection: true, scope: true, tone: true, scripture: true },
      path: [{ step: 1, section: 'Opening' }, { step: 2, section: 'Who God is' }, { step: 3, section: 'Reflection' }],
      changes: [], for_validator: 'Verify Muslim 2577.',
    }));
    await fsp.writeFile(path.join(home, 'answers/Mutqin.md'), answer('Verified against Saheeh International.', {
      agent: 'quranic-validator', mode: 'english', verdict: 'pass', summary: 'Qur’an verses match context; hadith held for scholar.',
      references: [
        { kind: 'quran', ref: '1:1', status: 'ok', note: 'Matches.' },
        { kind: 'quran', ref: '112:1-4', status: 'ok', note: 'Core Tawhid.' },
        { kind: 'hadith', ref: 'Sahih Muslim 2577', status: 'needs-scholar', note: 'Verify text.' },
        { kind: 'bible', ref: 'Deuteronomy 6:4', status: 'ok', note: 'Fair bridge.' },
      ],
      issues: [], for_scholar: 'Supply approved text for Sahih Muslim 2577.',
    }));

    await m.upsertRoutine({ id: 'khatib-scripts', name: 'Scripts', kind: 'dawah-script', agentId: khatib.id, assignmentId: (await asg(khatib.id)).id, buildingId: b, providers: ['claude'], minutes: 12, rootDir: root(), brief: '# Script' });
    await m.upsertRoutine({ id: 'mudabbir-review', name: 'Review', kind: 'dawah-strategy-lead', mode: 'review', agentId: mudabbir.id, assignmentId: (await asg(mudabbir.id)).id, buildingId: b, providers: ['claude'], strategyRoutineId: 'murshid-strategy', scriptRoutineId: 'khatib-scripts', maxTasks: 4, maxRevisions: 1, nextDraft: false, rootDir: root(), brief: '# Review' });
    const ma = await asg(mutqin.id);
    await m.upsertRoutine({ id: 'mutqin-validate', name: 'Quranic validation (English)', kind: 'dawah-validate', mode: 'english', agentId: mutqin.id, assignmentId: ma.id, buildingId: b, providers: ['claude'], scriptRoutineId: 'khatib-scripts', rootDir: root(), brief: '# Validate English' });
    await m.upsertRoutine({ id: 'mutqin-backcheck', name: 'Quranic back-check (Kreyòl)', kind: 'dawah-validate', mode: 'back-check', agentId: mutqin.id, assignmentId: ma.id, buildingId: b, providers: ['claude'], scriptRoutineId: 'khatib-scripts', rootDir: root(), brief: '# Back-check Kreyòl' });

    // Kick off Khatib → auto-triggers Mudabbir → auto-triggers Mutqin (english)
    await m.runRoutine('khatib-scripts');
    const runs = await settle(m, rs => rs.some(r => r.routine?.id === 'mutqin-validate' && r.routine.processed === 'done'));
    const vRun = runs.find(r => r.routine?.id === 'mutqin-validate')!;
    expect(vRun.routine).toMatchObject({ trigger: 'dispatch', outcome: 'success' });
    expect(vRun.text).toContain('In the name of Allāh, the Entirely Merciful');
    expect(vRun.text).toContain('imam-approved Kreyòl available in quran_ht');
    expect(vRun.text).toContain('NOT yet imam-approved in quran_ht');
    expect(vRun.text).not.toContain('UNAPPROVED DRAFT MUST NOT BE USED');

    const { states: afterVal } = await m.validationStates(root(), 'khatib-scripts');
    expect(afterVal[0].stage).toBe('awaiting-scholar');
    const draftMd = afterVal[0].latest!.data!.file!;
    const validated = JSON.parse(await fsp.readFile(m.validatedFile(draftMd), 'utf8'));
    expect(validated.sections[0].text).toContain('(Qur’an 1:1, Saheeh International)');
    expect(validated.sections[1].text).toContain('(Qur’an 112:1-4, Saheeh International)');
    expect(validated.sections[1].text).toContain('[HADITH Sahih Muslim 2577]');
    // No .scholar.json exists yet
    await expect(fsp.access(m.scholarFile(draftMd))).rejects.toThrow();

    // Even if a Kreyòl draft is placed early, back-check MUST refuse while the human scholar gate is closed
    await fsp.writeFile(m.creoleFile(draftMd), JSON.stringify({ run: 'ht-1', sections: [{ name: 'Ouvèti', text: `“${HT_APPROVED['1:1']}”` }, { name: 'Kiyès Bondye ye', text: '[QURAN 112:1-4]' }] }));
    await expect(m.runRoutine('mutqin-backcheck')).rejects.toThrow(/No scholar-approved Kreyòl transcreation/);

    // Scholar API refuses sign-off that omits the unresolved hadith
    const relDraft = path.relative(path.join(root(), 'drafts'), draftMd);
    const post = (body: unknown) => m.scholarApi.POST(new Request('http://localhost:3039/api/dawah/scholar', {
      method: 'POST',
      headers: { host: 'localhost:3039', 'x-agent-hub': '1', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
    const badRes = await post({ rootDir: root(), draft: relDraft, approved: true, scholar: 'Imam Jean', resolved_refs: {} });
    expect(badRes.status).toBe(400);

    // Scholar supplies approved text for the hadith + Kreyòl override for 112:1-4 → gate opens!
    const override112 = 'Di: Li menm, Allah, se Youn sèl.';
    const okRes = await post({
      rootDir: root(), draft: relDraft, approved: true, scholar: 'Imam Jean',
      resolved_refs: { 'hadith:Sahih Muslim 2577': 'Scholar-approved hadith text.' },
      creole_overrides: { '112:1-4': override112 },
      notes: 'Approved for Kreyòl transcreation.',
    });
    expect(okRes.status).toBe(200);

    // Update Kreyòl draft with both approved Kreyòl texts verbatim
    await fsp.writeFile(m.creoleFile(draftMd), JSON.stringify({
      run: 'ht-2',
      sections: [
        { name: 'Ouvèti', text: `Nou kòmanse: “${HT_APPROVED['1:1']}”` },
        { name: 'Kiyès Bondye ye', text: `Tande: “${override112}”` },
      ],
    }));

    // Back-check refuses if quran_ht is unreachable
    quranHtDown = true;
    await expect(m.runRoutine('mutqin-backcheck')).rejects.toThrow(/Cannot run Kreyòl back-check/);
    quranHtDown = false;

    // Now back-check passes!
    await fsp.writeFile(path.join(home, 'answers/Mutqin.md'), answer('Kreyòl faithful.', {
      agent: 'quranic-validator', mode: 'back-check', verdict: 'pass', summary: 'Faithful to approved English.',
      faithfulness: { meaning_preserved: true, scripture_accurate: true, no_doctrinal_drift: true },
      issues: [], for_peer_reviewer: 'Natural cadence.',
    }));
    await m.runRoutine('mutqin-backcheck');
    await settle(m, rs => rs.some(r => r.routine?.id === 'mutqin-backcheck' && r.routine.processed === 'done'));

    const { states: afterBc } = await m.validationStates(root(), 'khatib-scripts');
    expect(afterBc[0].stage).toBe('ready-for-peer-review');
    expect(afterBc[0].scholar?.scholar).toBe('Imam Jean');
  });
});
