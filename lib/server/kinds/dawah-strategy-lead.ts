import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildingFolder } from '../buildings';
import { readRoster } from '../roster';
import { dispatch, readInbox, readPlans, teamRoutines } from '../team';
import { readLedger, readRoutines, RoutineError, withLedger, type StrategyLeadRoutine } from '../routine-store';
import { listRuns } from '../runs';
import { lastJsonBlock } from '../../leads';
import { teamContract } from '../../team';
import { showTime } from '../../routine';
import { checkReview } from '../../dawah-review';
import { curriculumDirs, evidenceFor, lessonStates, readJson, reviewFile, type LessonState, type StoredReview } from './dawah-script';
import { finishPlan } from './lead-plan';
import type { FinishFail, FinishOk, Kind } from './types';

// Mudabbir, the Strategy Manager of the Haitian dawah curriculum: the lead of the Dawah Strategist (Murshid) and
// the Scriptwriter (Khatib). One kind, two routines:
//   mode "plan": sees which dossiers the Strategist hasn't read and where every lesson of the series stands
//     (no draft, awaiting review, revise, ready for validation, needs the owner) and hands out the Strategy
//     team's work through the team dispatch.
//   mode "review": judges the Scriptwriter's newest draft of a lesson against its lesson plan and the research.
//     Agent Hub checks the verdict agrees with what he found (lib/dawah-review.ts) and writes
//     <draft>.review.json and .review.md beside the draft. It starts by itself 2 s after a draft lands; after a
//     review it hands the Scriptwriter the next lesson that needs work (`nextDraft`), so drafting runs on its own
//     until every lesson is ready, or waits on the owner.

const TZ = 'America/New_York';

function root(rt: StrategyLeadRoutine) {
  const folder = buildingFolder(rt.buildingId)?.folder;
  if (!folder && !rt.rootDir) throw new RoutineError('The building has no folder on this Mac.');
  return rt.rootDir || folder!;
}
const curriculum = (rt: StrategyLeadRoutine, f: string) => fsp.readFile(path.join(root(rt), 'agents', f), 'utf8').catch(() => '');
const draftJson = (md: string) => md.replace(/\.md$/, '.json');

/** The first lesson, in series order, whose newest draft has no review yet. */
async function nextReview(rt: StrategyLeadRoutine) {
  const { doc, states } = await lessonStates(root(rt), rt.scriptRoutineId);
  return { doc, states, next: states.find(s => s.state === 'awaiting review') ?? null };
}

/** Start the review routine when a draft is waiting and no review is in flight (called when a draft or a review finishes). */
export async function maybeStartReview(): Promise<void> {
  const { routines } = await readRoutines();
  const runs = await listRuns();
  for (const rt of routines) {
    if (rt.kind !== 'dawah-strategy-lead' || rt.mode !== 'review' || rt.paused) continue;
    if (runs.some(r => r.routine?.id === rt.id && (r.status === 'running' || r.routine.processed !== 'done'))) continue;
    if (!(await nextReview(rt).catch(() => null))?.next) continue;
    const { runRoutine } = await import('../routines');
    await runRoutine(rt.id, { trigger: 'dispatch' }).catch(e => console.error('[agent-hub] review start', e));
  }
}

const stateLine = (s: LessonState) => `${s.lesson.order}. ${s.lesson.id} “${s.lesson.title}” (${s.lesson.theme}): ${s.state}${s.drafts.length > 1 ? `, ${s.drafts.length - 1} revision${s.drafts.length > 2 ? 's' : ''}` : ''}${s.review?.summary ? ` — ${s.review.summary.slice(0, 200)}` : ''}`;

export const strategyLeadKind: Kind<StrategyLeadRoutine> = {
  inline: true, freshSession: true,

  async prepare(rt, _dir, write) {
    const [mission, role] = await Promise.all([curriculum(rt, 'shared/mission.md'), curriculum(rt, 'roles/strategy-manager.md')]);
    if (!role) throw new RoutineError('The curriculum file agents/roles/strategy-manager.md is missing.');
    if (rt.mode === 'review') {
      const { doc, next } = await nextReview(rt);
      if (!next) throw new RoutineError('No draft is waiting for review.', 409);
      const file = next.latest!.data!.file!;
      const revision = next.drafts.length - 1;
      await write('input.json', JSON.stringify({ key: next.key, lesson: next.lesson.id, draft: file, revision }), 'the draft this run reviews');
      const draft = await fsp.readFile(file, 'utf8').catch(() => { throw new RoutineError(`The draft ${file} is missing.`); });
      const before = revision ? await readJson<StoredReview | null>(reviewFile(next.drafts[revision - 1].data!.file!), null) : null;
      const { findings } = await evidenceFor(root(rt), doc, next.lesson);
      return { extra: `${mission}\n\n${role}

## The lesson plan
\`\`\`json
${JSON.stringify(next.lesson, null, 1)}
\`\`\`

## What it rests on
${findings.join('\n') || '- (no findings found)'}
${before ? `\n## Your last review of this lesson (revision ${revision - 1}): check each change was made\n${before.changes.map(ch => `- ${ch.section ? `${ch.section}: ` : ''}${ch.quote ? `“${ch.quote}” → ` : ''}${ch.ask}`).join('\n')}\n` : ''}
## The draft to review (${revision ? `revision ${revision}` : 'first draft'}; Agent Hub's checks at the end)
${draft}` };
    }
    const [roster, { doc, states }, plans, inbox] = await Promise.all([readRoster(), lessonStates(root(rt), rt.scriptRoutineId), readPlans(), readInbox(rt.lastSuccessAt)]);
    const me = roster.agents.find(a => a.id === rt.agentId);
    if (!me) throw new RoutineError('The Strategy Manager isn’t on the roster.');
    const dossierDir = curriculumDirs(root(rt)).dossiers;
    const dossiers = (await fsp.readdir(dossierDir).catch(() => [] as string[])).filter(f => f.endsWith('.json')).sort();
    const read = new Set(((await readLedger(rt.strategyRoutineId)).items ?? []).filter(i => i.kind === 'dawah-strategy').map(i => i.key));
    return { extra: `${mission}\n\n${role}

## Research dossiers
${dossiers.map(f => `- ${f}: ${read.has(f) ? 'in the series' : '**not read by the Strategist yet**'}`).join('\n') || '- none yet'}

## The series: ${doc.series?.title ?? '(none yet)'}
${states.map(s => `- ${stateLine(s)}`).join('\n') || '- (no series yet: the Strategist writes it from the dossiers)'}

## Finished since your last plan
${inbox.slice(-40).map(e => `- ${showTime(e.at, TZ)} ${e.agentName}${e.routineName ? ` (${e.routineName})` : ''}: ${e.status} — ${e.summary}`).join('\n') || '- nothing'}

## Your last plans
${plans.plans.filter(p => p.by === rt.agentId).slice(-3).map(p => `- ${showTime(p.createdAt, TZ)}: ${p.brief} — ${p.tasks.map(t => `${t.agentName ?? t.agent} ${t.state}${t.reason ? ` (${t.reason})` : ''}`).join(', ')}`).join('\n') || '- none'}

${teamContract(me, roster.agents, await teamRoutines(), rt.maxTasks)}` };
  },

  prompt(rt, c) {
    const head = `You are ${c.agentName}, the Strategy Manager of the Haitian dawah curriculum team. This is an Agent Hub routine run (${c.runLabel}, ${c.trigger}), stage: ${rt.mode}. Today is ${c.today}.`;
    const brief = `<standing-brief>\n${c.brief.trim()}\n</standing-brief>`;
    if (rt.mode === 'review') return `${head}

${c.extra}

${brief}

## Your job in this run: review this draft
Judge it as your role file says. You don't rewrite it.

## What Agent Hub checks
- "path" must name, for every step of the lesson's path (numbered from 1), the section that carries it, by its exact heading. A step with no section means the path isn't met.
- A "ready" verdict with any checklist item not met, or any step not carried, is turned into "revise", and what you found goes back to the Scriptwriter.
- A change must name a section that exists; its quote must be words from that section, copied exactly, or it is kept without the quote.
- After ${rt.maxRevisions} revision${rt.maxRevisions === 1 ? '' : 's'}, a draft that still isn't ready goes to the owner.

## Your answer
The review your role file describes, then, last, its JSON block. Nothing after it.`;

    return `${head}

${c.extra}

${brief}

## Your job in this run: plan the Strategy team's next work
You plan and hand out work; you do none of it yourself. Agent Hub checks every task and starts only what passes.
- A dossier the Strategist hasn't read → his routine (a "note" can say what the series needs from it).
- Any lesson "not drafted" or "revise" → the Scriptwriter's routine, once. Each run takes the first lesson that needs work, and after your review of it Agent Hub hands him the next one by itself.
- Your reviews start by themselves when a draft lands; don't hand them out.
- A lesson that "needs-owner" waits for the owner: say so in your note.
- If the Strategist is rewriting the series, let the Scriptwriter wait for it ("after").
- If nothing is needed, hand out nothing and say why.

## Your answer
1. A short note: what you're starting and why.
2. Then, last, the JSON block described under "Handing out work".`;
  },

  async finish(rt, r, text, c): Promise<FinishOk | FinishFail> {
    if (rt.mode !== 'review') return finishPlan(rt, r, text, c, 'strategy');
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `The review had no usable JSON: ${parsed.error.replace('lead list', 'review')}` };
    const input = JSON.parse(await fsp.readFile(path.join(r.routine!.contextDir, 'input.json'), 'utf8')) as { key: string; lesson: string; draft: string; revision: number };
    const { states } = await lessonStates(root(rt), rt.scriptRoutineId);
    const st = states.find(s => s.key === input.key);
    if (!st) return { fail: `Lesson ${input.lesson} is no longer in the current series; nothing was saved.` };
    const draft = await readJson<{ sections?: { name: string; text: string }[] }>(draftJson(input.draft), {});
    const res = checkReview(parsed.json, { lesson: st.lesson, sections: draft.sections ?? [], revision: input.revision, maxRevisions: rt.maxRevisions });
    if ('fail' in res) return { fail: `Review not usable: ${res.fail}.` };
    const { review, notes } = res;
    const stored: StoredReview = { ...review, draft: input.draft, run: r.id, date: c.today, revision: input.revision };
    const out = reviewFile(input.draft);
    await fsp.writeFile(out, JSON.stringify({ agent: 'strategy-manager', ...stored, check_notes: notes }, null, 2) + '\n');
    const label = { 'ready-for-validation': 'Ready for the Quranic Validator', revise: 'Back to the Scriptwriter', 'needs-owner': 'Needs you: still not ready after the revisions allowed' }[review.status];
    const checks = `## Agent Hub's checks\n- Verdict: ${review.verdict} → **${review.status}**${input.revision ? ` (revision ${input.revision})` : ''}.\n- Checklist: ${Object.entries(review.checklist).map(([k, v]) => `${k} ${v ? '✓' : '✗'}`).join(', ')}.\n- Path: ${review.path.map(p => `${p.step} → ${p.section ?? '—'}`).join(', ')}.\n${notes.map(n => `- ${n}`).join('\n')}`;
    const md = `# Review: ${st.lesson.order}. ${st.lesson.title}\n\n_${label}. Review ${r.id}, ${c.today}, of ${path.basename(input.draft)}._\n\n${parsed.report}\n\n## Changes\n${review.changes.map(ch => `- ${ch.section ? `**${ch.section}**: ` : ''}${ch.quote ? `“${ch.quote}” → ` : ''}${ch.ask}`).join('\n') || '- none'}\n\n**For the Validator:** ${review.for_validator || '—'}\n\n${checks}\n`;
    await fsp.writeFile(out.replace(/\.json$/, '.md'), md);
    const at = new Date().toISOString();
    await withLedger(rt.id, l => { l.items = [...(l.items ?? []), { kind: rt.kind, key: input.draft, runId: r.id, at, outcome: review.status, data: { lesson: input.key, revision: input.revision } }]; });

    // keep drafting going: the Scriptwriter's next lesson that needs work, through the team dispatch
    let handed = '';
    const after = await lessonStates(root(rt), rt.scriptRoutineId);
    if (rt.nextDraft !== false && after.states.some(s => s.state === 'not drafted' || s.state === 'revise')) {
      const script = (await readRoutines()).routines.find(x => x.id === rt.scriptRoutineId);
      const plan = script && await dispatch(rt.agentId, { brief: `Next draft after the review of ${st.lesson.id}.`, tasks: [{ agent: script.agentId, routine: script.id }] }, { runId: r.id, kind: 'routine', maxTasks: 1 });
      handed = !plan ? '\n- The Scriptwriter’s routine is gone; nothing handed out.' : 'error' in plan ? `\n- Couldn’t hand out the next draft: ${plan.error}` : `\n- Next draft: ${plan.tasks.map(t => `${t.agentName ?? t.agent} ${t.state}${t.reason ? ` (${t.reason})` : ''}`).join(', ')}.`;
    }
    setTimeout(() => { void maybeStartReview().catch(() => {}); }, 2000).unref?.(); // another draft may be waiting
    if (review.status === 'ready-for-validation') setTimeout(() => { void import('./dawah-validate').then(m => m.maybeStartValidation()).catch(() => {}); }, 2000).unref?.();
    return { outcome: 'success', counts: { changes: review.changes.length, revision: input.revision },
      summary: `Lesson ${st.lesson.order} “${st.lesson.title}”: ${review.status === 'ready-for-validation' ? 'ready for validation' : review.status === 'revise' ? `back for revision (${review.changes.length} change${review.changes.length === 1 ? '' : 's'})` : 'needs you'}`,
      body: `\n## Review (${c.agentName})\n\n${md}${handed}\n\nSaved: ${out} and .md\n` };
  },
};
