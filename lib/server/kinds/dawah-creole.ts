import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildingFolder } from '../buildings';
import { readRoutines, RoutineError, withLedger, type CreoleRoutine } from '../routine-store';
import { listRuns } from '../runs';
import { lastJsonBlock } from '../../leads';
import { parseSeed } from '../../dawah-research';
import { scriptRefs } from '../../dawah-script';
import { checkCreole, type GlossaryDecision } from '../../dawah-creole';
import { resolveDraftQuranRefs } from '../quran-source';
import { curriculumDirs, readJson } from './dawah-script';
import {
  creoleFile, maybeStartBackcheck, validatedFile, validationStates,
  type StoredCreoleDraft, type StoredValidatedScript, type ValidationLessonState,
} from './dawah-validate';
import type { ResolvedQuranRef } from '../../dawah-validate';
import type { FinishFail, FinishOk, Kind } from './types';

// Baligh, the Haitian Creole Linguist (Claude): transcreates each scholar-approved English lesson into
// natural spoken Haitian Creole (Kreyòl) using research/glossary.json and reference/vokabile-seed.tsv,
// approves Lisan's glossary proposals, and hands off to Mutqin's Kreyòl back-check.
// Hard gate: never starts on any draft whose <draft>.scholar.json fails checkScholarApproval.
// Code splices verbatim imam-approved Kreyòl from quran_ht (or scholar creole_overrides) into [QURAN …]
// placeholders; unapproved ayahs stay as placeholders for the human scholar.

function root(rt: Pick<CreoleRoutine, 'buildingId' | 'rootDir'>) {
  const folder = buildingFolder(rt.buildingId)?.folder;
  if (!folder && !rt.rootDir) throw new RoutineError('The building has no folder on this Mac.');
  return rt.rootDir || folder!;
}
const curriculum = (rt: CreoleRoutine, f: string) => fsp.readFile(path.join(root(rt), 'agents', f), 'utf8').catch(() => '');
const draftJson = (md: string) => md.replace(/\.md$/, '.json');

type TeamGlossaryEntry = {
  id?: string; term: string; variants?: string[]; en?: string; sense?: string;
  dawah_use: 'use' | 'use-with-care' | 'avoid'; instead?: string | null;
  status?: string; notes?: string | null;
  approved_by?: string; approved_date?: string; approved_run?: string;
  [k: string]: unknown;
};
type TeamGlossary = { version?: number; entries: TeamGlossaryEntry[] };

async function nextCreole(rt: CreoleRoutine): Promise<ValidationLessonState | null> {
  const { states } = await validationStates(root(rt), rt.scriptRoutineId);
  const maxRev = rt.maxRevisions ?? 2;
  return states.find(s =>
    s.stage === 'scholar-approved' || ((s.stage === 'revise-creole' || s.stage === 'peer-revise-creole') && (s.creole?.revision ?? 0) < maxRev),
  ) ?? null;
}

/** Auto-start the Creole Linguist when a scholar-approved or revise-creole lesson is waiting and no run is in flight. */
export async function maybeStartCreole(): Promise<void> {
  const { routines } = await readRoutines();
  const runs = await listRuns();
  for (const rt of routines) {
    if (rt.kind !== 'dawah-creole' || rt.paused) continue;
    if (runs.some(r => r.routine?.id === rt.id && (r.status === 'running' || r.routine.processed !== 'done'))) continue;
    if (!(await nextCreole(rt).catch(() => null))) continue;
    const { runRoutine } = await import('../routines');
    await runRoutine(rt.id, { trigger: 'dispatch' }).catch(e => console.error('[agent-hub] creole start', e));
  }
}

async function applyGlossaryApprovals(glossaryPath: string, decisions: GlossaryDecision[], meta: { by: string; date: string; run: string }) {
  const approved = decisions.filter(d => d.decision === 'approved');
  if (!approved.length) return 0;
  const g = await readJson<TeamGlossary>(glossaryPath, { version: 1, entries: [] });
  let count = 0;
  for (const d of approved) {
    const entry = g.entries.find(e => e.term === d.term);
    if (!entry) continue;
    entry.status = 'approved';
    entry.approved_by = meta.by;
    entry.approved_date = meta.date;
    entry.approved_run = meta.run;
    if (d.dawah_use) entry.dawah_use = d.dawah_use;
    if (d.instead !== undefined) entry.instead = d.instead;
    if (d.notes !== undefined && d.notes !== null) entry.notes = d.notes;
    count++;
  }
  if (count) await fsp.writeFile(glossaryPath, JSON.stringify(g, null, 2) + '\n');
  return count;
}

export const creoleKind: Kind<CreoleRoutine> = {
  inline: true, freshSession: true,

  async prepare(rt, _dir, write) {
    const [mission, role] = await Promise.all([curriculum(rt, 'shared/mission.md'), curriculum(rt, 'roles/creole-linguist.md')]);
    if (!role) throw new RoutineError('The curriculum file agents/roles/creole-linguist.md is missing.');
    const next = await nextCreole(rt);
    if (!next) throw new RoutineError('No scholar-approved lesson is waiting for Kreyòl transcreation.', 409);

    const file = next.latest!.data!.file!;
    const validated = await readJson<StoredValidatedScript | null>(validatedFile(file), null);
    if (!validated || !validated.sections?.length) throw new RoutineError(`Validated English script missing for ${path.basename(file)}.`);
    const origDraft = await readJson<{ sections?: { name: string; text: string }[]; minutes?: number; notes_for_linguist?: string }>(draftJson(file), {});
    const origRefs = scriptRefs((origDraft.sections ?? []).map(s => s.text).join('\n\n'));
    const { resolved, quranHt } = await resolveDraftQuranRefs(origRefs.quran);
    if (origRefs.quran.length && !quranHt.reachable) {
      throw new RoutineError(`Cannot transcreate without reading imam-approved Kreyòl from quran_ht (${quranHt.note || 'unreachable'}).`);
    }

    const d = curriculumDirs(root(rt));
    const glossary = await readJson<TeamGlossary>(d.glossary, { version: 1, entries: [] });
    const seedPath = rt.seedFile || path.join(d.root, 'reference', 'vokabile-seed.tsv');
    const seedRaw = await fsp.readFile(seedPath, 'utf8').catch(() => '');
    const seeds = seedRaw ? parseSeed(seedRaw) : [];

    const scholar = next.scholar!;
    const revision = next.creole ? (next.creole.revision ?? 0) + 1 : 0;
    const prevMd = next.creole ? await fsp.readFile(creoleFile(file).replace(/\.json$/, '.md'), 'utf8').catch(() => '') : '';

    await write('input.json', JSON.stringify({
      key: next.key, lesson: next.lesson.id, draft: file, revision,
      validationRun: next.validation!.run, scholar: scholar.scholar,
      resolvedQuran: resolved, scholarCreoleOverrides: scholar.creole_overrides ?? {},
      englishSections: validated.sections, minutes: origDraft.minutes || 12,
    }), 'scholar-approved English, glossary, seed list, and imam-approved Kreyòl Qur’an pack');

    const kreyolPack = resolved.map(r => {
      const label = r.normalized || r.raw;
      const override = scholar.creole_overrides?.[r.raw] || scholar.creole_overrides?.[label];
      if (r.htApprovedComplete && r.htApprovedText) {
        return `- **[QURAN ${r.raw}]** (imam-approved in quran_ht — keep \`[QURAN ${r.raw}]\` placeholder; Agent Hub splices verbatim): “${r.htApprovedText}”`;
      }
      if (override) {
        return `- **[QURAN ${r.raw}]** (scholar Kreyòl override — keep \`[QURAN ${r.raw}]\` placeholder; Agent Hub splices verbatim): “${override}”`;
      }
      return `- **[QURAN ${r.raw}]** — NO imam-approved Kreyòl yet (${Object.entries(r.htStatuses ?? {}).map(([k, v]) => `${k}: ${v}`).join(', ') || 'unapproved'}). MUST keep \`[QURAN ${r.raw}]\` placeholder untouched — do NOT translate this ayah.`;
    }).join('\n') || '- no Qur’an references in this lesson';

    const resolvedScholarRefs = Object.entries(scholar.resolved_refs ?? {}).map(([k, v]) => `- **${k}** (scholar-approved English): “${v}”`).join('\n');
    const redo = revision && next.stage === 'peer-revise-creole' && next.peer
      ? `\n\n## This is revision ${revision}: the Peer Reviewer sent your last Kreyòl draft back
${next.peer.summary ? `${next.peer.summary}\n` : ''}${next.peer.changes.map(ch => `- ${ch.section ? `**${ch.section}**: ` : ''}${ch.quote ? `“${ch.quote}” → ` : ''}${ch.ask}`).join('\n')}

### Your previous Kreyòl draft
${prevMd.replace(/\n## Agent Hub's checks[\s\S]*$/, '').trim()}`
      : revision && next.backcheck
        ? `\n\n## This is revision ${revision}: the Quranic Validator sent your last Kreyòl draft back
${next.backcheck.summary ? `${next.backcheck.summary}\n` : ''}${next.backcheck.issues.map(i => `- [${i.severity}] **${i.section}**: ${i.quote ? `“${i.quote}” — ` : ''}${i.issue}${i.fix ? ` → ${i.fix}` : ''}`).join('\n')}

### Your previous Kreyòl draft
${prevMd.replace(/\n## Agent Hub's checks[\s\S]*$/, '').trim()}`
        : '';

    return {
      extra: `${mission}\n\n${role}

## The lesson plan
\`\`\`json
${JSON.stringify(next.lesson, null, 1)}
\`\`\`

## Human scholar sign-off (verified by Agent Hub)
- Signed by: ${scholar.scholar} on ${scholar.date}${scholar.notes ? `\n- Notes: ${scholar.notes}` : ''}
${resolvedScholarRefs ? `\n### Scholar-supplied reference texts\n${resolvedScholarRefs}` : ''}

## Notes for the Creole Linguist
- From the Scriptwriter: ${origDraft.notes_for_linguist || '—'}

## Imam-approved Kreyòl Qur’an pack (read by Agent Hub in code)
${kreyolPack}

## Team glossary (${glossary.entries.length} entries; mark solid \`proposed\` entries \`approved\` in \`glossary_reviews\`)
${glossary.entries.map(e => `- **${e.term}** [${e.status || 'proposed'}] — ${e.dawah_use}${e.instead ? ` → ${e.instead}` : ''}${e.en ? ` (${e.en})` : ''}`).join('\n') || '- none yet'}

## Seed list: Vokabilè Islamik Ayisyen (${seeds.length} entries)
${seeds.slice(0, 260).map(s => `- ${s.kreyol} — ${s.transliteration} (${s.category})`).join('\n') || '- seed list not found'}

## Scholar-approved English script (${validated.sections.length} sections — match this exact section count and order)
${validated.sections.map((s, i) => `### ${i + 1}. ${s.name}\n${s.text}`).join('\n\n')}${redo}`,
    };
  },

  prompt: (_rt, c) => `You are ${c.agentName}, the Haitian Creole Linguist of the Haitian dawah curriculum team. This is an Agent Hub routine run (${c.runLabel}, ${c.trigger}), stage: creole. Today is ${c.today}.

${c.extra}

<standing-brief>
${c.brief.trim()}
</standing-brief>

## What Agent Hub checks
- Exact section count matching the scholar-approved English script (at least 3 sections with text).
- Any Qur'an or hadith wording quoted from memory (outside the code-supplied approved texts) is refused.
- Every Qur'an reference must remain represented: keep \`[QURAN …]\` placeholders in place so Agent Hub splices imam-approved Kreyòl verbatim in code. Unapproved ayahs MUST stay as \`[QURAN …]\` placeholders (translating them yourself is refused).
- Glossary \`avoid\` terms, missing closing reflection question (\`?\`), and spoken length outside ±30% are flagged.
- \`glossary_reviews\` updates only real entries already in \`research/glossary.json\`.

## Your answer
The Kreyòl lesson and short notes, then, last, the JSON block from your role file. Nothing after it.`,

  async finish(rt, r, text, c): Promise<FinishOk | FinishFail> {
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `The Creole Linguist’s answer had no usable JSON: ${parsed.error.replace('lead list', 'transcreation')}` };
    const input = JSON.parse(await fsp.readFile(path.join(r.routine!.contextDir, 'input.json'), 'utf8')) as {
      key: string; lesson: string; draft: string; revision: number; validationRun: string; scholar: string;
      resolvedQuran: ResolvedQuranRef[]; scholarCreoleOverrides: Record<string, string>;
      englishSections: { name: string; text: string }[]; minutes: number;
    };
    const { states } = await validationStates(root(rt), rt.scriptRoutineId);
    const st = states.find(s => s.key === input.key);
    if (!st) return { fail: `Lesson ${input.lesson} is no longer in the current series; nothing was saved.` };
    if (!st.scholar) return { fail: `Human scholar sign-off is no longer valid for ${path.basename(input.draft)}; nothing was saved.` };

    const d = curriculumDirs(root(rt));
    const glossary = await readJson<TeamGlossary>(d.glossary, { version: 1, entries: [] });
    const avoidTerms = glossary.entries.filter(e => e.dawah_use === 'avoid').map(e => e.term);
    const glossaryTerms = glossary.entries.map(e => e.term);

    const res = checkCreole(parsed.json, {
      lessonId: st.lesson.id, titleHt: st.lesson.title_ht || st.lesson.title,
      englishSections: input.englishSections, resolvedQuran: input.resolvedQuran,
      scholarCreoleOverrides: input.scholarCreoleOverrides, avoidTerms, glossaryTerms, minutes: input.minutes,
    });
    if ('fail' in res) return { fail: `Kreyòl transcreation refused: ${res.fail}.` };

    const { creole, glossaryReviews, notes } = res;
    const approvedGlossaryCount = await applyGlossaryApprovals(d.glossary, glossaryReviews, { by: c.agentName, date: c.today, run: r.id });

    const out = creoleFile(input.draft);
    const stored: StoredCreoleDraft & Record<string, unknown> = {
      agent: 'creole-linguist',
      lesson: st.lesson.id,
      title_ht: creole.title_ht,
      draft: path.basename(input.draft),
      validationRun: input.validationRun,
      scholar: input.scholar,
      run: r.id,
      date: c.today,
      revision: input.revision,
      status: 'awaiting-backcheck',
      sections: creole.sections,
      words: creole.words,
      minutes: creole.minutes,
      glossary_approved: glossaryReviews.filter(g => g.decision === 'approved').map(g => g.term),
      notes_for_backcheck: creole.notes_for_backcheck,
      notes_for_peer_reviewer: creole.notes_for_peer_reviewer,
      review_notes: notes,
    };
    await fsp.writeFile(out, JSON.stringify(stored, null, 2) + '\n');

    const md = `# ${st.lesson.order}. ${creole.title_ht} (Kreyòl)\n\n_Transcreation ${r.id}, ${c.today} — ${creole.words} words, about ${creole.minutes} spoken minutes.${input.revision ? ` Revision ${input.revision}.` : ''} Signed by scholar ${input.scholar}. Status: awaiting Quranic Validator back-check._\n\n${creole.sections.map(s => `## ${s.name}\n\n${s.text}`).join('\n\n')}\n\n---\n\n**Glossary entries approved:** ${approvedGlossaryCount ? (stored.glossary_approved as string[]).join(', ') : '—'}\n\n**For the Quranic Validator (back-check):** ${creole.notes_for_backcheck || '—'}\n\n**For the Peer Reviewer:** ${creole.notes_for_peer_reviewer || '—'}\n\n## Agent Hub's checks\n${notes.map(n => `- ${n}`).join('\n') || '- nothing to flag'}\n`;
    await fsp.writeFile(out.replace(/\.json$/, '.md'), md);

    const at = new Date().toISOString();
    await withLedger(rt.id, l => {
      l.items = [...(l.items ?? []), {
        kind: rt.kind, key: `${input.draft}|${input.revision}`, runId: r.id, at, outcome: 'transcreated',
        data: { lesson: input.key, revision: input.revision, words: creole.words, glossaryApproved: approvedGlossaryCount },
      }];
    });

    setTimeout(() => { void maybeStartBackcheck().catch(() => {}); }, 2000).unref?.();
    setTimeout(() => { void maybeStartCreole().catch(() => {}); }, 2000).unref?.();

    return {
      outcome: 'success',
      counts: { words: creole.words, sections: creole.sections.length, flagged: notes.length, glossaryApproved: approvedGlossaryCount },
      summary: `${input.revision ? `Revised (${input.revision})` : 'Transcreated'} lesson ${st.lesson.order} “${creole.title_ht}” (${creole.words} words${approvedGlossaryCount ? `, ${approvedGlossaryCount} glossary approved` : ''}${notes.length ? `, ${notes.length} flagged` : ''})`,
      body: `\n## Kreyòl Transcreation (${c.agentName})\n\n${md}\nSaved: ${out} and .md\n`,
    };
  },
};
