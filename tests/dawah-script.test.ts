import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkScript, scriptRefs } from '@/lib/dawah-script';
import type { Lesson } from '@/lib/dawah-strategy';

// Khatib, the Scriptwriter (Codex): drafts the next lesson of the current series. A draft that quotes Qur'an or
// hadith wording is refused (placeholders only); the rest is noted for the Validator and the Creole Linguist.

const LESSON: Lesson = { id: 'L1', order: 1, title: 'Bondye se Youn', title_ht: 'Bondye se Youn', theme: 'who-god-is', goal: 'Know God is one.', starts_from: 'Bondye as Creator',
  path: ['Open with Bondye', 'Signs in creation', 'His mercy'], quran: ['Qur’an 112:1-4 (to verify)', 'Qur’an 2:186 (to verify)'], bible_bridges: ['Deuteronomy 6:4'], meets: [], cautions: [],
  words: { use: ['Bondye'], avoid: ['lwa'] }, reflection: 'Who do you call on?', builds_on: [], supports: ['D1/F1'] };
const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ');
const SCRIPT = { lesson: 'L1', title: 'God Is One', sections: [
  { name: 'Opening', text: `My brothers and sisters, you already call Him Bondye. ${words(400)}` },
  { name: 'The signs', text: `Look at the sky over Port-au-Prince. [QURAN 112:1-4] This chapter tells us He is One. [BIBLE Deuteronomy 6:4] ${words(500)}` },
  { name: 'His nearness', text: `He is near to the one who calls. [QURAN 50:16] ${words(500)}` },
  { name: 'Reflection', text: 'Tonight, when you are afraid, who will you call on?' },
], notes_for_validator: 'Check 50:16.', notes_for_linguist: 'Careful with "Lord".' };

describe('checking a script', () => {
  it('takes references from the placeholders and notes what reviewers should check', () => {
    const r = checkScript(SCRIPT, LESSON, { avoid: ['lwa'], minutes: 12 });
    if ('fail' in r) throw new Error(r.fail);
    expect(r.script.references).toEqual({ quran: ['112:1-4', '50:16'], hadith: [], bible: ['Deuteronomy 6:4'] });
    expect(r.script.minutes).toBeCloseTo(11, 0);
    expect(r.notes).toEqual(['Qur’an placeholders not in the lesson’s list: 50:16 — Validator, check these first', 'the lesson lists Qur’an 2:186 but the draft doesn’t use it']);
  });
  it('refuses Qur’an or hadith wording, however it is quoted', () => {
    const quoted = { ...SCRIPT, sections: [...SCRIPT.sections.slice(0, 3), { name: 'Ending', text: 'The Qur’an says "He neither begets nor is born, nor is there to Him any equivalent." Who will you call?' }] };
    expect(checkScript(quoted, LESSON, { avoid: [], minutes: 12 })).toMatchObject({ fail: expect.stringMatching(/“Ending” quotes Qur’an or hadith wording/) });
    const says = { ...SCRIPT, sections: [...SCRIPT.sections.slice(0, 3), { name: 'Ending', text: 'The Prophet said, “The strong man is not the one who wrestles.” Who will you call?' }] };
    expect(checkScript(says, LESSON, { avoid: [], minutes: 12 })).toMatchObject({ fail: expect.stringMatching(/quotes Qur’an or hadith wording/) });
  });
  it('notes avoid words, written-out Bible verses, length and a missing question; needs 3 sections', () => {
    const r = checkScript({ ...SCRIPT, sections: [
      { name: 'Opening', text: 'The lwa cannot protect you.' },
      { name: 'Bridge', text: 'Deuteronomy 6:4 says "Hear O Israel the Lord our God the Lord is one".' },
      { name: 'End', text: 'Go in peace.' }] }, LESSON, { avoid: ['lwa'], minutes: 12 });
    if ('fail' in r) throw new Error(r.fail);
    expect(r.notes.map(n => n.split(';')[0].split(' (')[0])).toEqual([
      '“Bridge” quotes a Bible verse in words', 'the lesson lists Qur’an 112:1-4, 2:186 but the draft doesn’t use it', 'uses “lwa”, which the glossary marks avoid',
      'about 0.2 spoken minutes', 'it doesn’t end with the lesson’s reflection question']);
    expect(checkScript({ sections: [{ name: 'a', text: 'x' }] }, LESSON, { avoid: [], minutes: 12 })).toMatchObject({ fail: expect.stringMatching(/a lesson needs at least 3/) });
    expect(scriptRefs('[hadith Sahih Muslim 2577] [QURAN 1:1] [QURAN 1:1]')).toEqual({ quran: ['1:1'], hadith: ['Sahih Muslim 2577'], bible: [] });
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
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-script-'));
  for (const d of ['agents/shared', 'agents/roles', 'research/dossiers', 'research/inbox', 'strategy']) await fsp.mkdir(path.join(root(), d), { recursive: true });
  await fsp.writeFile(path.join(root(), 'agents/shared/mission.md'), '# The mission');
  await fsp.writeFile(path.join(root(), 'agents/roles/scriptwriter.md'), '# Your role: the Scriptwriter');
  await fsp.writeFile(path.join(root(), 'research/inbox/2026-12-11-scout-r1.json'), JSON.stringify({ sources: [{ id: 'S1', title: 'Sermon', speaker: 'Pastè Jan' }], excerpts: [{ id: 'E1', source: 'S1', text: 'Bondye se yon sèl Bondye', gloss_en: 'God is one God' }] }));
  await fsp.writeFile(path.join(root(), 'research/inbox/2026-12-11-ethnographer-e1.json'), JSON.stringify({ insights: [{ id: 'I101', evidence: ['E1'] }] }));
  await fsp.writeFile(path.join(root(), 'research/dossiers/2026-12-11-scout-r1.json'), JSON.stringify({ round: '2026-12-11-scout-r1.json', analyses: ['2026-12-11-ethnographer-e1.json'],
    findings: [{ id: 'F1', finding: 'Bondye is the shared word for the one Creator.', supports: ['I101'], for_strategy: 'Open with Bondye.' }] }));
  await fsp.writeFile(path.join(root(), 'research/glossary.json'), JSON.stringify({ entries: [{ term: 'lwa', dawah_use: 'avoid', instead: 'jinn' }, { term: 'Bondye', dawah_use: 'use' }] }));
  await fsp.writeFile(path.join(root(), 'strategy/series.json'), JSON.stringify({ run: 's1', series: { title: 'Bondye se Youn' }, dossiers: { D1: '2026-12-11-scout-r1.json' },
    lessons: [{ ...LESSON, id: 'L2', order: 2, title: 'The Unseen', theme: 'unseen' }, LESSON] }));
  await fsp.writeFile(path.join(home, 'answer.md'), `# God Is One\n...\n\n\`\`\`json\n${JSON.stringify(SCRIPT)}\n\`\`\`\n`);
  Object.assign(process.env, { AGENT_HUB_HOME: home, AGENT_HUB_CODEX_BIN: path.resolve(__dirname, 'fake-codex.mjs'), FAKE_ANSWER_FILE: path.join(home, 'answer.md'), FAKE_ARGS_FILE: path.join(home, 'args.json') });
  delete process.env.FAKE_MODE;
});
afterEach(async () => {
  const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval> };
  if (g.__agentHubRoutineWatch) { clearInterval(g.__agentHubRoutineWatch); g.__agentHubRoutineWatch = undefined; }
  await fsp.rm(home, { recursive: true, force: true });
});

describe('the Scriptwriter routine', () => {
  it('drafts the first undrafted lesson in series order on Codex (read-only, search), with the sermon voice behind it', async () => {
    const m = await mods();
    const a = await m.createAgent({ name: 'Khatib', provider: 'codex', persona: 'Scriptwriter.' });
    const { assignment } = await m.reserveAssignment(a.id, 'taqwa:haitian-dawah', 'codex');
    await m.upsertRoutine({ id: 'khatib-scripts', name: 'Lesson scripts', kind: 'dawah-script', agentId: a.id, assignmentId: assignment.id, buildingId: 'taqwa:haitian-dawah',
      providers: ['codex'], minutes: 12, rootDir: root(), brief: '# Script brief\nTwelve minutes.' });
    await m.runRoutine('khatib-scripts');
    const [r] = await settle(m);
    expect(r.routine).toMatchObject({ outcome: 'success', counts: { sections: 4, flagged: 2 } });
    const args = JSON.parse(await fsp.readFile(path.join(home, 'args.json'), 'utf8')) as string[];
    expect(args.slice(0, 2)).toEqual(['--search', 'exec']);
    expect(args).toContain('sandbox_mode="read-only"');
    expect(args).toContain('apps._default.destructive_enabled=false');
    expect(args).toContain('apps._default.open_world_enabled=false');
    const p = args[args.length - 1];
    expect(p).toContain('You are Khatib, the Scriptwriter');
    expect(p).toContain('1. Bondye se Youn (who-god-is)  ← this run'); // order 1 first, although listed second
    expect(p).toContain('- D1/F1: Bondye is the shared word for the one Creator. (for strategy: Open with Bondye.)');
    expect(p).toContain('- “Bondye se yon sèl Bondye” — God is one God (Pastè Jan)'); // through I101's evidence
    expect(p).toContain('- lwa: avoid → say jinn');
    const dir = (await fsp.readdir(path.join(root(), 'drafts')))[0];
    expect(dir).toBe('L1-bondye-se-youn');
    const md = await fsp.readFile(path.join(root(), 'drafts', dir, (await fsp.readdir(path.join(root(), 'drafts', dir))).find(f => f.endsWith('.md'))!), 'utf8');
    expect(md).toMatch(/Status: awaiting the Strategy Manager’s review/);
    expect(md).toMatch(/Qur’an placeholders not in the lesson’s list: 50:16/);
    // the next run takes lesson 2
    await m.runRoutine('khatib-scripts');
    await settle(m);
    const p2 = JSON.parse(await fsp.readFile(path.join(home, 'args.json'), 'utf8')) as string[];
    expect(p2[p2.length - 1]).toContain('2. The Unseen (unseen)  ← this run');
  });
});
