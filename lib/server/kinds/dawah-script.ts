import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildingFolder } from '../buildings';
import { readLedger, RoutineError, withLedger, type ScriptRoutine } from '../routine-store';
import { lastJsonBlock } from '../../leads';
import { norm } from '../../scout';
import { slug } from '../../towns';
import { checkScript } from '../../dawah-script';
import type { Lesson } from '../../dawah-strategy';
import type { Review, ReviewStatus } from '../../dawah-review';
import type { FinishFail, FinishOk, Kind } from './types';

// Khatib, the Scriptwriter: one run drafts the first lesson of the current series (strategy/series.json) that
// needs work: one with no draft yet, or one the Strategy Manager sent back for revision (its review sits beside
// the draft as <draft>.review.json). The prompt carries the lesson, the dossier findings it rests on and the
// sermon excerpts behind them, the glossary's cautions, and for a revision the last draft and the changes asked.
// Agent Hub refuses a draft that quotes Qur'an or hadith wording (placeholders only), notes everything else for
// the reviewers, writes drafts/<lesson>-<title>/<date>-<run>.md and .json, and starts the Strategy Manager's review.

const MAX_EXCERPTS = 12;

function dirs(rt: ScriptRoutine) {
  const folder = buildingFolder(rt.buildingId)?.folder;
  if (!folder && !rt.rootDir) throw new RoutineError('The building has no folder on this Mac.');
  return curriculumDirs(rt.rootDir || folder!);
}
export const curriculumDirs = (root: string) => ({ root, series: path.join(root, 'strategy', 'series.json'), drafts: path.join(root, 'drafts'), glossary: path.join(root, 'research', 'glossary.json'),
  dossiers: path.join(root, 'research', 'dossiers'), inbox: path.join(root, 'research', 'inbox') });
export const readJson = async <T,>(f: string, d: T): Promise<T> => JSON.parse(await fsp.readFile(f, 'utf8').catch(() => JSON.stringify(d)));
const json = readJson;
export const lessonKey = (l: Pick<Lesson, 'id' | 'title'>) => `${l.id}|${norm(l.title)}`;

export type SeriesDoc = { run?: string; series?: { title?: string }; dossiers?: Record<string, string>; lessons?: Lesson[] };
export type DraftItem = { key: string; runId: string; at: string; data?: { file?: string; words?: number; revision?: number } };
export type StoredReview = Review & { draft: string; run: string; date: string; revision: number };
export type LessonState = { lesson: Lesson; key: string; drafts: DraftItem[]; latest: DraftItem | null; review: StoredReview | null; state: 'not drafted' | 'awaiting review' | ReviewStatus };

export const reviewFile = (draftMd: string) => draftMd.replace(/\.md$/, '') + '.review.json';

/** Where every lesson of the current series stands: drafts (from the Scriptwriter's ledger) and the latest draft's review. */
export async function lessonStates(root: string, scriptRoutineId: string): Promise<{ doc: SeriesDoc; states: LessonState[] }> {
  const doc = await json<SeriesDoc>(curriculumDirs(root).series, {});
  const items = ((await readLedger(scriptRoutineId)).items ?? []).filter(i => i.kind === 'dawah-script') as DraftItem[];
  const states: LessonState[] = [];
  for (const lesson of (doc.lessons ?? []).slice().sort((a, b) => a.order - b.order)) {
    const key = lessonKey(lesson);
    const drafts = items.filter(i => i.key === key && i.data?.file).sort((a, b) => a.at.localeCompare(b.at));
    const latest = drafts[drafts.length - 1] ?? null;
    const review = latest ? await json<StoredReview | null>(reviewFile(latest.data!.file!), null) : null;
    states.push({ lesson, key, drafts, latest, review, state: !latest ? 'not drafted' : !review ? 'awaiting review' : review.status });
  }
  return { doc, states };
}

async function nextLesson(rt: ScriptRoutine) {
  const { doc, states } = await lessonStates(dirs(rt).root, rt.id);
  if (!states.length) throw new RoutineError('There is no series yet: the Dawah Strategist writes strategy/series.json first.', 409);
  const next = states.find(s => s.state === 'not drafted' || s.state === 'revise');
  if (!next) throw new RoutineError(`No lesson needs a draft: all ${states.length} have one, and none was sent back for revision.`, 409);
  return { doc, lessons: states.map(s => s.lesson), lesson: next.lesson, revision: next.drafts.length, previous: next.state === 'revise' ? next : null };
}

/** The findings a lesson rests on, and the sermon excerpts behind them (through the analysts' evidence). */
export async function evidenceFor(root: string, doc: SeriesDoc, lesson: Lesson) {
  const d = curriculumDirs(root);
  const findings: string[] = [], excerpts: string[] = [];
  for (const s of lesson.supports) {
    const [label, fid] = s.split('/');
    const file = doc.dossiers?.[label];
    if (!file) continue;
    const dossier = await json<{ round?: string; analyses?: string[]; findings?: { id: string; finding: string; supports?: string[]; for_strategy?: string }[] }>(path.join(d.dossiers, file), {});
    const f = dossier.findings?.find(x => x.id === fid);
    if (!f) continue;
    findings.push(`- ${s}: ${f.finding}${f.for_strategy ? ` (for strategy: ${f.for_strategy})` : ''}`);
    if (!dossier.round) continue;
    const scout = await json<{ excerpts?: { id: string; text: string; gloss_en?: string; source: string }[]; sources?: { id: string; title: string; speaker?: string | null }[] }>(path.join(d.inbox, dossier.round), {});
    const text = new Map((scout.excerpts ?? []).map(e => [e.id, e]));
    const evidence = new Map<string, string[]>();
    for (const a of dossier.analyses ?? []) {
      const aj = await json<{ insights?: { id: string; evidence: string[] }[]; excerpts?: { id: string; text: string; gloss_en?: string; source: string }[] }>(path.join(d.inbox, a), {});
      for (const i of aj.insights ?? []) evidence.set(i.id, i.evidence);
      for (const e of aj.excerpts ?? []) text.set(e.id, e);
    }
    const ids = (f.supports ?? []).flatMap(x => (x.startsWith('E') ? [x] : (evidence.get(x) ?? []).filter(y => y.startsWith('E'))));
    for (const id of ids) {
      const e = text.get(id);
      if (!e || excerpts.length >= MAX_EXCERPTS) continue;
      const src = scout.sources?.find(x => x.id === e.source);
      const line = `- “${e.text}”${e.gloss_en ? ` — ${e.gloss_en}` : ''} (${src?.speaker || src?.title || e.source})`;
      if (!excerpts.includes(line)) excerpts.push(line);
    }
  }
  return { findings, excerpts };
}

export const scriptKind: Kind<ScriptRoutine> = {
  inline: true, freshSession: true,

  async prepare(rt, _dir, write) {
    const { doc, lessons, lesson, revision, previous } = await nextLesson(rt);
    await write('input.json', JSON.stringify({ lesson: lesson.id, key: lessonKey(lesson), seriesRun: doc.run ?? null, revision, replaces: previous?.latest?.data?.file ?? null }), 'the lesson this run drafts');
    const d = dirs(rt);
    const mission = await fsp.readFile(path.join(d.root, 'agents', 'shared', 'mission.md'), 'utf8').catch(() => '');
    const role = await fsp.readFile(path.join(d.root, 'agents', 'roles', 'scriptwriter.md'), 'utf8').catch(() => { throw new RoutineError('The curriculum file agents/roles/scriptwriter.md is missing.'); });
    const g = await json<{ entries?: { term: string; dawah_use: string; instead?: string | null; sense?: string }[] }>(d.glossary, {});
    const care = (g.entries ?? []).filter(e => e.dawah_use !== 'use');
    const { findings, excerpts } = await evidenceFor(d.root, doc, lesson);
    const last = previous ? await fsp.readFile(previous.latest!.data!.file!, 'utf8').catch(() => '') : '';
    const redo = previous ? `\n\n## This is revision ${revision}: the Strategy Manager sent your last draft back
${previous.review!.summary ? `${previous.review!.summary}\n` : ''}${previous.review!.changes.map(ch => `- ${ch.section ? `**${ch.section}**: ` : ''}${ch.quote ? `“${ch.quote}” → ` : ''}${ch.ask}`).join('\n')}

### Your last draft
${last.replace(/\n## Agent Hub's checks[\s\S]*$/, '').trim()}` : '';
    return { extra: `${mission}\n\n${role}

## The series: ${doc.series?.title ?? '(untitled)'}
${lessons.map(l => `${l.order}. ${l.title} (${l.theme})${l.id === lesson.id ? '  ← this run' : ''}`).join('\n')}

## The lesson to draft
\`\`\`json
${JSON.stringify(lesson, null, 1)}
\`\`\`

## What it rests on
${findings.join('\n') || '- (no findings found)'}

## How these preachers actually speak (sermon excerpts behind it; machine transcripts may have errors)
${excerpts.join('\n') || '- (none)'}

## Glossary cautions
${care.map(e => `- ${e.term}: ${e.dawah_use}${e.instead ? ` → say ${e.instead}` : ''}`).join('\n') || '- none yet'}${redo}` };
  },

  prompt: (rt, c) => `You are ${c.agentName}, the Scriptwriter of the Haitian dawah curriculum team. This is an Agent Hub routine run (${c.runLabel}, ${c.trigger}), stage: script. Today is ${c.today}.

${c.extra}

<run-brief>
${c.brief.trim()}
</run-brief>

## What Agent Hub checks
- A draft that puts Qur'an or hadith words in quotation marks, or writes "Allah says" / "the Prophet said" before a quotation, is refused: use [QURAN …] and [HADITH …] placeholders only.
- It needs at least 3 sections with text. Length is measured at ${130} spoken words a minute against ${rt.minutes} minutes.
- Noted for the reviewers: Qur'an placeholders not in the lesson's list, listed ones left out, Bible verses written out instead of [BIBLE …], glossary "avoid" terms, and a last section with no question.

## Your answer
The script, then, last, its JSON block. Nothing after it.`,

  async finish(rt, r, text, c): Promise<FinishOk | FinishFail> {
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `The Scriptwriter's answer had no usable JSON: ${parsed.error.replace('lead list', 'script')}` };
    const input = JSON.parse(await fsp.readFile(path.join(r.routine!.contextDir, 'input.json'), 'utf8')) as { lesson: string; key: string; revision?: number; replaces?: string | null };
    const revision = input.revision ?? 0;
    const doc = await json<SeriesDoc>(dirs(rt).series, {});
    const lesson = (doc.lessons ?? []).find(l => lessonKey(l) === input.key);
    if (!lesson) return { fail: `Lesson ${input.lesson} is no longer in the current series; nothing was saved.` };
    const g = await json<{ entries?: { term: string; dawah_use: string }[] }>(dirs(rt).glossary, {});
    const res = checkScript(parsed.json, lesson, { avoid: (g.entries ?? []).filter(e => e.dawah_use === 'avoid').map(e => e.term), minutes: rt.minutes });
    if ('fail' in res) return { fail: `Draft refused: ${res.fail}.` };
    const { script, notes } = res;
    const dir = path.join(dirs(rt).drafts, `${lesson.id}-${slug(lesson.title).slice(0, 50)}`);
    await fsp.mkdir(dir, { recursive: true });
    const base = path.join(dir, `${c.today}-${r.id}`);
    await fsp.writeFile(`${base}.json`, JSON.stringify({ agent: 'scriptwriter', date: c.today, run: r.id, status: 'draft: awaiting the Strategy Manager’s review', key: input.key, revision, replaces: input.replaces ?? null, ...script, review_notes: notes }, null, 2) + '\n');
    const md = `# ${lesson.order}. ${script.title}\n\n_Draft ${r.id}, ${c.today} — ${script.words} words, about ${script.minutes} spoken minutes.${revision ? ` Revision ${revision}.` : ''} Status: awaiting the Strategy Manager’s review._\n\n${script.sections.map(s => `## ${s.name}\n\n${s.text}`).join('\n\n')}\n\n---\n\n**References:** Qur'an ${script.references.quran.join(', ') || '—'} · Hadith ${script.references.hadith.join(', ') || '—'} · Bible ${script.references.bible.join(', ') || '—'}\n\n**For the Validator:** ${script.notes_for_validator || '—'}\n\n**For the Creole Linguist:** ${script.notes_for_linguist || '—'}\n\n## Agent Hub's checks\n${notes.map(n => `- ${n}`).join('\n') || '- nothing to flag'}\n`;
    await fsp.writeFile(`${base}.md`, md);
    const at = new Date().toISOString();
    await withLedger(rt.id, l => { l.items = [...(l.items ?? []), { kind: rt.kind, key: input.key, runId: r.id, at, outcome: 'drafted', data: { file: `${base}.md`, words: script.words, revision } }]; });
    setTimeout(() => { void import('./dawah-strategy-lead').then(m => m.maybeStartReview()).catch(() => {}); }, 2000).unref?.(); // the Strategy Manager reviews it
    return { outcome: 'success', counts: { words: script.words, sections: script.sections.length, flagged: notes.length },
      summary: `${revision ? `Revised (${revision})` : 'Drafted'} lesson ${lesson.order} “${script.title}” (${script.words} words, ~${script.minutes} min${notes.length ? `, ${notes.length} flagged` : ''})`,
      body: `\n## Draft (${c.agentName})\n\n${md}\n\nSaved: ${base}.md and .json\n` };
  },
};
