import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildingFolder } from '../buildings';
import { readRoutines, RoutineError, withLedger, type PeerReviewRoutine } from '../routine-store';
import { listRuns } from '../runs';
import { lastJsonBlock } from '../../leads';
import { slug } from '../../towns';
import { checkPeerReview, type PeerReview } from '../../dawah-peer';
import { curriculumDirs, readJson } from './dawah-script';
import { creoleFile, validatedFile, validationStates, type StoredValidatedScript, type ValidationLessonState } from './dawah-validate';
import type { FinishFail, FinishOk, Kind } from './types';

// Adib, the Peer Reviewer of the Haitian dawah curriculum (Claude):
// Final Kreyòl review after Mutqin's Kreyòl back-check passes ("ready-for-peer-review").
// Judges natural Kreyòl, pastoral tone, audience fit, glossary compliance, spoken flow and intact scripture.
// On approve: writes <draft>.peer.json/.md and publishes the final Kreyòl lesson to lessons/<id>-<slug>.md/.json.
// On revise-creole: writes <draft>.peer.json/.md (status "peer-revise-creole", or "needs-owner" at maxRevisions)
// and schedules Baligh's Kreyòl revision (which then passes back through Mutqin's back-check).

function root(rt: Pick<PeerReviewRoutine, 'buildingId' | 'rootDir'>) {
  const folder = buildingFolder(rt.buildingId)?.folder;
  if (!folder && !rt.rootDir) throw new RoutineError('The building has no folder on this Mac.');
  return rt.rootDir || folder!;
}
const curriculum = (rt: PeerReviewRoutine, f: string) => fsp.readFile(path.join(root(rt), 'agents', f), 'utf8').catch(() => '');

export const peerFile = (draftMd: string) => draftMd.replace(/\.md$/, '') + '.peer.json';
export type StoredPeerReview = PeerReview & { draft: string; creoleRun: string; backcheckRun: string; run: string; date: string; creoleRevision: number };

async function nextPeer(rt: PeerReviewRoutine): Promise<ValidationLessonState | null> {
  const { states } = await validationStates(root(rt), rt.scriptRoutineId);
  return states.find(s => s.stage === 'ready-for-peer-review') ?? null;
}

/** Auto-start Peer Review when a back-checked Kreyòl lesson is ready and no peer review is in flight. */
export async function maybeStartPeerReview(): Promise<void> {
  const { routines } = await readRoutines();
  const runs = await listRuns();
  for (const rt of routines) {
    if (rt.kind !== 'dawah-peer-review' || rt.paused) continue;
    if (runs.some(r => r.routine?.id === rt.id && (r.status === 'running' || r.routine.processed !== 'done'))) continue;
    if (!(await nextPeer(rt).catch(() => null))) continue;
    const { runRoutine } = await import('../routines');
    await runRoutine(rt.id, { trigger: 'dispatch' }).catch(e => console.error('[agent-hub] peer-review start', e));
  }
}

export const peerKind: Kind<PeerReviewRoutine> = {
  inline: true, freshSession: true,

  async prepare(rt, _dir, write) {
    const [mission, role] = await Promise.all([curriculum(rt, 'shared/mission.md'), curriculum(rt, 'roles/peer-reviewer.md')]);
    if (!role) throw new RoutineError('The curriculum file agents/roles/peer-reviewer.md is missing.');
    const next = await nextPeer(rt);
    if (!next) throw new RoutineError('No back-checked Kreyòl lesson is waiting for peer review.', 409);

    const file = next.latest!.data!.file!;
    const validated = await readJson<StoredValidatedScript | null>(validatedFile(file), null);
    if (!validated) throw new RoutineError(`Validated English script missing for ${path.basename(file)}.`);
    const creole = next.creole!;
    const backcheck = next.backcheck!;
    const prevPeer = await readJson<StoredPeerReview | null>(peerFile(file), null);
    const d = curriculumDirs(root(rt));
    const glossary = await readJson<{ entries?: { term: string; dawah_use: string; instead?: string | null }[] }>(d.glossary, {});
    const care = (glossary.entries ?? []).filter(e => e.dawah_use !== 'use');
    const creoleFull = await readJson<{ title_ht?: string; notes_for_peer_reviewer?: string }>(creoleFile(file), {});

    await write('input.json', JSON.stringify({
      key: next.key, lesson: next.lesson.id, draft: file, creoleRun: creole.run,
      backcheckRun: backcheck.run, creoleRevision: creole.revision ?? 0,
    }), 'back-checked Kreyòl lesson and approved English reference');

    const prevBlock = prevPeer && prevPeer.creoleRun !== creole.run
      ? `\n\n## Your previous peer review of this lesson (before revision ${creole.revision ?? 0})\n${prevPeer.changes.map(ch => `- ${ch.section ? `**${ch.section}**: ` : ''}${ch.quote ? `“${ch.quote}” → ` : ''}${ch.ask}`).join('\n') || '- none'}`
      : '';

    return {
      extra: `${mission}\n\n${role}

## The lesson plan
\`\`\`json
${JSON.stringify(next.lesson, null, 1)}
\`\`\`

## Notes for the Peer Reviewer
- From the Creole Linguist: ${creoleFull.notes_for_peer_reviewer || '—'}
- From the Quranic Validator (back-check): ${backcheck.for_peer_reviewer || '—'}

## Glossary cautions
${care.map(e => `- ${e.term}: ${e.dawah_use}${e.instead ? ` → say ${e.instead}` : ''}`).join('\n') || '- none'}

## Scholar-approved English script (for reference)
${validated.sections.map(s => `### ${s.name}\n${s.text}`).join('\n\n')}

## Back-checked Kreyòl lesson to review: ${creoleFull.title_ht || next.lesson.title_ht || next.lesson.title} (run ${creole.run}, revision ${creole.revision ?? 0})
${creole.sections.map(s => `### ${s.name}\n${s.text}`).join('\n\n')}${prevBlock}`,
    };
  },

  prompt: (rt, c) => `You are ${c.agentName}, the Peer Reviewer of the Haitian dawah curriculum team. This is an Agent Hub routine run (${c.runLabel}, ${c.trigger}), stage: peer-review. Today is ${c.today}.

${c.extra}

<standing-brief>
${c.brief.trim()}
</standing-brief>

## What Agent Hub checks
- Verdict must be "approve" or "revise-creole".
- Any Qur'an or hadith wording quoted from memory (not already in the approved lesson text) fails the run.
- Missing closing "?" forces spoken_flow false; any glossary "avoid" term forces glossary_ok false; any leftover [QURAN …] placeholder forces scripture_untouched false.
- An "approve" with any checklist item false is downgraded to "revise-creole".
- Every change must name an exact Kreyòl section heading and quote words copied verbatim from that section.
- After ${rt.maxRevisions ?? 2} Kreyòl revision${(rt.maxRevisions ?? 2) === 1 ? '' : 's'}, an unapproved lesson goes to the owner ("needs-owner").

## Your answer
A short final review in plain English, then, last, the Peer Reviewer JSON block from your role file. Nothing after it.`,

  async finish(rt, r, text, c): Promise<FinishOk | FinishFail> {
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `The Peer Reviewer’s answer had no usable JSON: ${parsed.error.replace('lead list', 'peer review')}` };
    const input = JSON.parse(await fsp.readFile(path.join(r.routine!.contextDir, 'input.json'), 'utf8')) as {
      key: string; lesson: string; draft: string; creoleRun: string; backcheckRun: string; creoleRevision: number;
    };
    const { states } = await validationStates(root(rt), rt.scriptRoutineId);
    const st = states.find(s => s.key === input.key);
    if (!st) return { fail: `Lesson ${input.lesson} is no longer in the current series; nothing was saved.` };
    const creole = await readJson<{ title_ht?: string; run?: string; sections?: { name: string; text: string }[]; words?: number; minutes?: number } | null>(creoleFile(input.draft), null);
    if (!creole || !creole.sections?.length) return { fail: `The Kreyòl draft for ${path.basename(input.draft)} is missing.` };
    const validated = await readJson<StoredValidatedScript | null>(validatedFile(input.draft), null);
    const d = curriculumDirs(root(rt));
    const glossary = await readJson<{ entries?: { term: string; dawah_use: string }[] }>(d.glossary, {});
    const avoidTerms = (glossary.entries ?? []).filter(e => e.dawah_use === 'avoid').map(e => e.term);
    const allowedScriptureTexts = [
      ...creole.sections.map(s => s.text),
      ...(validated?.sections ?? []).map(s => s.text),
    ];

    const res = checkPeerReview(parsed.json, {
      sections: creole.sections,
      avoidTerms,
      allowedScriptureTexts,
      creoleRevision: input.creoleRevision,
      maxRevisions: rt.maxRevisions ?? 2,
    });
    if ('fail' in res) return { fail: `Peer review not usable: ${res.fail}.` };

    const { review, notes } = res;
    const stored: StoredPeerReview = {
      ...review, draft: input.draft, creoleRun: input.creoleRun, backcheckRun: input.backcheckRun,
      run: r.id, date: c.today, creoleRevision: input.creoleRevision,
    };
    const out = peerFile(input.draft);
    await fsp.writeFile(out, JSON.stringify({ agent: 'peer-reviewer', ...stored, check_notes: notes }, null, 2) + '\n');

    const label = {
      'ready-to-publish': 'Approved — ready to publish',
      'peer-revise-creole': 'Back to the Haitian Creole Linguist for revision',
      'needs-owner': 'Needs you: still not approved after the revisions allowed',
    }[review.status];
    const md = `# Peer Review: ${st.lesson.order}. ${creole.title_ht || st.lesson.title}\n\n_${label}. Review ${r.id}, ${c.today}, of Kreyòl run ${input.creoleRun}._\n\n${parsed.report}\n\n## Checklist\n${Object.entries(review.checklist).map(([k, v]) => `- ${k}: ${v ? '✓' : '✗'}`).join('\n')}\n\n## Changes\n${review.changes.map(ch => `- ${ch.section ? `**${ch.section}**: ` : ''}${ch.quote ? `“${ch.quote}” → ` : ''}${ch.ask}`).join('\n') || '- none'}\n\n**Publish notes:** ${review.publish_notes || '—'}\n\n## Agent Hub's checks\n- Verdict: ${review.verdict} → **${review.status}**.\n${notes.map(n => `- ${n}`).join('\n')}\n`;
    await fsp.writeFile(out.replace(/\.json$/, '.md'), md);

    let publishedNote = '';
    if (review.status === 'ready-to-publish') {
      const lessonsDir = path.join(root(rt), 'lessons');
      await fsp.mkdir(lessonsDir, { recursive: true });
      const titleHt = creole.title_ht || st.lesson.title_ht || st.lesson.title;
      const base = path.join(lessonsDir, `${st.lesson.id}-${slug(titleHt).slice(0, 50)}`);
      const publishedDoc = {
        lesson: st.lesson.id, order: st.lesson.order, theme: st.lesson.theme,
        title_en: st.lesson.title, title_ht: titleHt, date: c.today, status: 'ready-to-publish',
        words: creole.words ?? 0, minutes: creole.minutes ?? 0,
        sections: creole.sections,
        publish_notes: review.publish_notes,
        provenance: {
          draft: path.basename(input.draft),
          validationRun: st.validation?.run ?? null,
          scholar: st.scholar?.scholar ?? null,
          scholarDate: st.scholar?.date ?? null,
          creoleRun: input.creoleRun,
          backcheckRun: input.backcheckRun,
          peerReviewRun: r.id,
        },
      };
      await fsp.writeFile(`${base}.json`, JSON.stringify(publishedDoc, null, 2) + '\n');
      const pubMd = `# ${st.lesson.order}. ${titleHt}\n\n_Lesson ${st.lesson.id} (${st.lesson.theme}) · Ready to publish (${c.today}) · Human scholar: ${st.scholar?.scholar || 'verified'} (${st.scholar?.date || '—'}) · Peer review: ${r.id}._\n\n${creole.sections.map(s => `## ${s.name}\n\n${s.text}`).join('\n\n')}\n\n---\n\n**Delivery notes:** ${review.publish_notes || '—'}\n`;
      await fsp.writeFile(`${base}.md`, pubMd);
      publishedNote = `\nPublished final lesson: ${base}.md and .json`;
    }

    const at = new Date().toISOString();
    await withLedger(rt.id, l => {
      l.items = [...(l.items ?? []), {
        kind: rt.kind, key: `${input.draft}|${input.creoleRun}`, runId: r.id, at, outcome: review.status,
        data: { lesson: input.key, creoleRun: input.creoleRun, changes: review.changes.length },
      }];
    });

    if (review.status === 'peer-revise-creole') {
      setTimeout(() => { void import('./dawah-creole').then(m => m.maybeStartCreole()).catch(() => {}); }, 2000).unref?.();
    }
    setTimeout(() => { void maybeStartPeerReview().catch(() => {}); }, 2000).unref?.();

    return {
      outcome: 'success',
      counts: { changes: review.changes.length, published: review.status === 'ready-to-publish' ? 1 : 0 },
      summary: `Lesson ${st.lesson.order} “${creole.title_ht || st.lesson.title}”: ${review.status === 'ready-to-publish' ? 'ready to publish' : review.status === 'peer-revise-creole' ? `back to Creole Linguist (${review.changes.length} change${review.changes.length === 1 ? '' : 's'})` : 'needs you'}`,
      body: `\n## Peer Review (${c.agentName})\n\n${md}\nSaved: ${out} and .md${publishedNote}\n`,
    };
  },
};
