import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { checkPeerReview } from '@/lib/dawah-peer';
import type { Lesson } from '@/lib/dawah-strategy';

// Adib, the Peer Reviewer (Claude): final Kreyòl review after Mutqin's back-check passes.
// Enforces the 6-item checklist in code, downgrades approve when any check fails, loops back through
// Baligh → Mutqin back-check on revise-creole (up to maxRevisions, then needs-owner), and writes
// approved lessons into lessons/<id>-<slug>.md + .json with full provenance.

const ALL = { natural_kreyol: true, pastoral_tone: true, audience_fit: true, glossary_ok: true, spoken_flow: true, scripture_untouched: true };
const HT_APPROVED_1_1 = 'Nan non Allah, Sila a ki Gen anpil Mizèrikòd la, Sila a ki Toujou Gen Mizèrikòd la.';
const KREYOL_SECTIONS = [
  { name: 'Ouvèti', text: `Frè m ak sè m yo, nou deja konnen Bondye. “${HT_APPROVED_1_1}” (Koran 1:1)` },
  { name: 'Kiyès Bondye ye', text: 'Li se sèl Kreyatè ki tande lapriyè ou san entèmedyè.' },
  { name: 'Refleksyon', text: 'Aswè a, lè w gen kè sote, kiyès w ap rele?' },
];

describe('pure checks: checkPeerReview', () => {
  it('approves a clean Kreyòl lesson as ready-to-publish', () => {
    const r = checkPeerReview({
      verdict: 'approve', summary: 'Warm, natural Kreyòl.', checklist: ALL, changes: [], publish_notes: 'Pause before the closing question.',
    }, { sections: KREYOL_SECTIONS, avoidTerms: ['lwa'], allowedScriptureTexts: [HT_APPROVED_1_1], creoleRevision: 0, maxRevisions: 2 });
    if ('fail' in r) throw new Error(r.fail);
    expect(r.review).toMatchObject({ verdict: 'approve', status: 'ready-to-publish', publish_notes: 'Pause before the closing question.' });
    expect(r.notes).toEqual([]);
  });

  it('catches missing ?, avoid terms, and leftover [QURAN …] placeholders, downgrading approve to revise-creole', () => {
    const badSections = [
      { name: 'Ouvèti', text: 'Nou kòmanse ak [QURAN 112:1-4] e nou pa sèvi lwa.' },
      { name: 'Kò', text: 'Tande byen.' },
      { name: 'Fen', text: 'Ale an pè.' },
    ];
    const r = checkPeerReview({ verdict: 'approve', summary: 'Looks good.', checklist: ALL, changes: [] }, {
      sections: badSections, avoidTerms: ['lwa'], allowedScriptureTexts: [], creoleRevision: 0, maxRevisions: 2,
    });
    if ('fail' in r) throw new Error(r.fail);
    expect(r.review.status).toBe('peer-revise-creole');
    expect(r.review.checklist).toMatchObject({ spoken_flow: false, glossary_ok: false, scripture_untouched: false });
    expect(r.notes.some(n => /approve → revise-creole/.test(n))).toBe(true);
  });

  it('validates section names and quotes, escalates at maxRevisions, and refuses invented scripture quotes', () => {
    const r = checkPeerReview({
      verdict: 'revise-creole', summary: 'Too stiff.', checklist: ALL,
      changes: [
        { section: 'ouvèti', quote: 'nou deja konnen Bondye', ask: 'Soften the greeting.' },
        { section: 'Ouvèti', quote: 'words not there', ask: 'Add a pause.' },
        { section: 'Nowhere', quote: '', ask: 'Drop me.' },
      ],
    }, { sections: KREYOL_SECTIONS, avoidTerms: [], allowedScriptureTexts: [HT_APPROVED_1_1], creoleRevision: 2, maxRevisions: 2 });
    if ('fail' in r) throw new Error(r.fail);
    expect(r.review.status).toBe('needs-owner');
    expect(r.review.changes).toEqual([
      { section: 'Ouvèti', quote: 'nou deja konnen Bondye', ask: 'Soften the greeting.' },
      { section: 'Ouvèti', quote: '', ask: 'Add a pause.' },
    ]);

    expect(checkPeerReview({
      verdict: 'approve',
      summary: 'As Allah says in the Qur’an, "Indeed We have granted you abundance and eternal victory over every foe."',
      checklist: ALL, changes: [],
    }, { sections: KREYOL_SECTIONS, avoidTerms: [], allowedScriptureTexts: [HT_APPROVED_1_1], creoleRevision: 0, maxRevisions: 2 }))
      .toMatchObject({ fail: expect.stringMatching(/not in the approved lesson text/) });
  });
});

/* ---------- E2E: back-check → Adib (revise-creole) → Baligh rev 1 → Mutqin back-check #2 → Adib (approve) → lessons/ ---------- */

let home: string;
let server: http.Server | null = null;
let serverUrl = '';

const root = () => path.join(home, 'curriculum');
const platformDir = () => path.join(home, 'quran-platform');
const answer = (report: string, j: unknown) => `${report}\n\n\`\`\`json\n${JSON.stringify(j)}\n\`\`\`\n`;

const LESSON: Lesson = {
  id: 'L1', order: 1, title: 'Bondye se Youn', title_ht: 'Bondye se Youn Sèl', theme: 'who-god-is', goal: 'Know God is one.',
  starts_from: 'Bondye as Creator', path: ['Open', 'Tawhid', 'Reflection'], quran: ['Qur’an 1:1 (to verify)'],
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
    ...await import('@/lib/server/kinds/dawah-creole'),
    ...await import('@/lib/server/kinds/dawah-peer'),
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

describe('Adib, the Peer Reviewer (E2E)', () => {
  beforeEach(async () => {
    home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-peer-'));
    for (const d of ['curriculum/agents/shared', 'curriculum/agents/roles', 'curriculum/research', 'curriculum/reference', 'curriculum/strategy', 'curriculum/drafts/L1-bondye-se-youn', 'quran-platform/lib/reference', 'answers']) {
      await fsp.mkdir(path.join(home, d), { recursive: true });
    }
    await fsp.writeFile(path.join(root(), 'agents/shared/mission.md'), '# The mission');
    await fsp.writeFile(path.join(root(), 'agents/roles/creole-linguist.md'), '# Creole Linguist');
    await fsp.writeFile(path.join(root(), 'agents/roles/quranic-validator.md'), '# Quranic Validator');
    await fsp.writeFile(path.join(root(), 'agents/roles/peer-reviewer.md'), '# Your role: the Peer Reviewer');
    await fsp.writeFile(path.join(root(), 'strategy/series.json'), JSON.stringify({ run: 's1', series: { title: 'Bondye se Youn' }, lessons: [LESSON] }));
    await fsp.writeFile(path.join(root(), 'research/glossary.json'), JSON.stringify({ version: 1, entries: [{ id: 'G301', term: 'lwa', dawah_use: 'avoid', instead: 'lespri', status: 'approved' }] }));
    await fsp.writeFile(path.join(root(), 'reference/vokabile-seed.tsv'), 'phase\tcategory\tarabic\ttransliteration\tkreyol\texplanation\nFaz 1\tKwayans\tتَوْحِيد\tTawhid\tInisite Allah\tFondasyon.\n');
    await fsp.writeFile(path.join(platformDir(), 'lib/reference/en-saheeh.json'), JSON.stringify({ '1:1': 'In the name of Allāh, the Entirely Merciful, the Especially Merciful.' }));

    server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ surah_number: 1, ayah_number: 1, arabic_text: 'بِسْمِ ٱللَّهِ', segments: [{ segment_number: 1, status: 'approved', translation_current: { current_text: HT_APPROVED_1_1 } }] }]));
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

  it('auto-starts after back-check, loops revise-creole through Baligh and Mutqin, then publishes approved lesson to lessons/', async () => {
    const m = await mods();
    const b = 'taqwa:haitian-dawah';
    const asg = async (id: string) => (await m.reserveAssignment(id, b, 'claude')).assignment;
    const khatib = await m.createAgent({ name: 'Khatib', provider: 'claude', persona: 'Scriptwriter.' });
    const mutqin = await m.createAgent({ name: 'Mutqin', provider: 'claude', persona: 'Validator.' });
    const baligh = await m.createAgent({ name: 'Baligh', provider: 'claude', persona: 'Creole Linguist.' });
    const adib = await m.createAgent({ name: 'Adib', provider: 'claude', persona: 'Peer Reviewer.' });

    await m.upsertRoutine({ id: 'khatib-scripts', name: 'Scripts', kind: 'dawah-script', agentId: khatib.id, assignmentId: (await asg(khatib.id)).id, buildingId: b, providers: ['claude'], minutes: 12, rootDir: root(), brief: '# Script' });
    await m.upsertRoutine({ id: 'mutqin-backcheck', name: 'Back-check', kind: 'dawah-validate', mode: 'back-check', agentId: mutqin.id, assignmentId: (await asg(mutqin.id)).id, buildingId: b, providers: ['claude'], scriptRoutineId: 'khatib-scripts', rootDir: root(), brief: '# Back-check' });
    await m.upsertRoutine({ id: 'baligh-creole', name: 'Creole', kind: 'dawah-creole', agentId: baligh.id, assignmentId: (await asg(baligh.id)).id, buildingId: b, providers: ['claude'], scriptRoutineId: 'khatib-scripts', maxRevisions: 2, rootDir: root(), brief: '# Creole' });
    await m.upsertRoutine({ id: 'adib-peer-review', name: 'Peer review', kind: 'dawah-peer-review', agentId: adib.id, assignmentId: (await asg(adib.id)).id, buildingId: b, providers: ['claude'], scriptRoutineId: 'khatib-scripts', maxRevisions: 2, rootDir: root(), brief: '# Peer review' });

    // Seed a scholar-approved draft + initial Kreyòl draft awaiting back-check
    const draftMd = path.join(root(), 'drafts/L1-bondye-se-youn/2026-12-11-d1.md');
    await fsp.writeFile(draftMd, '# Draft');
    await fsp.writeFile(draftMd.replace(/\.md$/, '.json'), JSON.stringify({
      lesson: 'L1', title: 'Bondye se Youn', minutes: 12,
      sections: [{ name: 'Opening', text: 'Know God. [QURAN 1:1]' }, { name: 'Body', text: 'He hears you.' }, { name: 'Reflection', text: 'Who do you call on?' }],
    }));
    await fsp.writeFile(draftMd.replace(/\.md$/, '.review.json'), JSON.stringify({ verdict: 'ready', status: 'ready-for-validation', summary: 'Ready', checklist: {}, path: [], changes: [], for_validator: '' }));
    await fsp.writeFile(m.validationFile(draftMd), JSON.stringify({ mode: 'english', verdict: 'pass', status: 'awaiting-scholar', summary: 'OK', references: [], unresolved: [], issues: [], for_scholar: '', draft: draftMd, run: 'v1', date: '2026-12-11', quran_sources: [], quran_ht_reachable: true }));
    await fsp.writeFile(m.validatedFile(draftMd), JSON.stringify({ agent: 'quranic-validator', lesson: 'L1', title: 'Bondye se Youn', draft: path.basename(draftMd), validationRun: 'v1', date: '2026-12-11', status: 'awaiting-scholar', sections: [{ name: 'Opening', text: 'Know God.' }, { name: 'Body', text: 'He hears you.' }, { name: 'Reflection', text: 'Who do you call on?' }], unresolved: [] }));
    await fsp.writeFile(m.scholarFile(draftMd), JSON.stringify({ approved: true, scholar: 'Imam Jean', date: '2026-12-11', draft: path.basename(draftMd), validationRun: 'v1', resolved_refs: {}, removed_refs: [], creole_overrides: {}, notes: '' }));
    await fsp.writeFile(m.creoleFile(draftMd), JSON.stringify({ agent: 'creole-linguist', lesson: 'L1', title_ht: 'Bondye se Youn Sèl', run: 'ht-0', revision: 0, sections: KREYOL_SECTIONS, words: 45, minutes: 0.3 }));
    await m.withLedger('khatib-scripts', l => { l.items = [{ kind: 'dawah-script', key: 'L1|bondye se youn', runId: 'd1', at: '2026-12-11T00:00:00Z', outcome: 'drafted', data: { file: draftMd, revision: 0 } }]; });

    // Before back-check passes, Adib refuses
    await expect(m.runRoutine('adib-peer-review')).rejects.toThrow(/No back-checked Kreyòl lesson/);

    await fsp.writeFile(path.join(home, 'answers/Mutqin.md'), answer('Faithful.', {
      agent: 'quranic-validator', mode: 'back-check', verdict: 'pass', summary: 'Faithful.',
      faithfulness: { meaning_preserved: true, scripture_accurate: true, no_doctrinal_drift: true }, issues: [], for_peer_reviewer: 'Check rhythm.',
    }));
    // First peer review sends it back to Baligh for a gentler opening
    await fsp.writeFile(path.join(home, 'answers/Adib.md'), answer('Soften opening.', {
      agent: 'peer-reviewer', verdict: 'revise-creole', summary: 'Warm up opening.',
      checklist: { ...ALL, natural_kreyol: false },
      changes: [{ section: 'Ouvèti', quote: 'nou deja konnen Bondye', ask: 'Open with a warmer Haitian greeting.' }],
      publish_notes: '',
    }));
    await fsp.writeFile(path.join(home, 'answers/Baligh.md'), answer('# Revised Kreyòl', {
      agent: 'creole-linguist', lesson: 'L1', title_ht: 'Bondye se Youn Sèl',
      sections: [
        { name: 'Ouvèti', text: 'Bonswa frè m ak sè m yo, ou deja konnen Bondye. [QURAN 1:1]' },
        { name: 'Kiyès Bondye ye', text: 'Li se sèl Kreyatè ki tande lapriyè ou san entèmedyè.' },
        { name: 'Refleksyon', text: 'Aswè a, lè w gen kè sote, kiyès w ap rele?' },
      ],
      glossary_reviews: [], notes_for_backcheck: 'Warmed greeting.', notes_for_peer_reviewer: 'Applied opening fix.',
    }));

    // Kick off back-check → auto-starts Adib (#1, revise-creole) → auto-starts Baligh (rev 1) → auto-starts Mutqin (#2)
    await m.runRoutine('mutqin-backcheck');
    let runs = await settle(m, rs => rs.some(r => r.routine?.id === 'baligh-creole' && r.routine.processed === 'done'));
    const balighRev = runs.find(r => r.routine?.id === 'baligh-creole')!;
    expect(balighRev.text).toContain('## This is revision 1: the Peer Reviewer sent your last Kreyòl draft back');
    expect(balighRev.text).toContain('Open with a warmer Haitian greeting.');

    // Now Adib approves the revised, re-back-checked Kreyòl lesson!
    await fsp.writeFile(path.join(home, 'answers/Adib.md'), answer('Ready to publish.', {
      agent: 'peer-reviewer', verdict: 'approve', summary: 'Warm, faithful, natural Kreyòl.',
      checklist: ALL, changes: [], publish_notes: 'Read slowly and warmly.',
    }));
    runs = await settle(m, rs => rs.filter(r => r.routine?.id === 'adib-peer-review' && r.routine.processed === 'done').length === 2);

    const { states } = await m.validationStates(root(), 'khatib-scripts');
    expect(states[0].stage).toBe('ready-to-publish');
    const pubFile = (await fsp.readdir(path.join(root(), 'lessons'))).find(f => f.endsWith('.json'))!;
    const pubJson = JSON.parse(await fsp.readFile(path.join(root(), 'lessons', pubFile), 'utf8'));
    expect(pubJson).toMatchObject({ lesson: 'L1', status: 'ready-to-publish', publish_notes: 'Read slowly and warmly.' });
    expect(pubJson.provenance).toMatchObject({ scholar: 'Imam Jean', validationRun: 'v1' });
    expect(pubJson.sections[0].text).toContain(`“${HT_APPROVED_1_1}” (Koran 1:1)`);
  });
});
