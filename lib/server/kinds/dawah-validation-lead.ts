import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildingFolder } from '../buildings';
import { readRoster } from '../roster';
import { dispatch, readInbox, readPlans, teamRoutines } from '../team';
import { RoutineError, type ValidationLeadRoutine } from '../routine-store';
import { lastJsonBlock } from '../../leads';
import { teamContract } from '../../team';
import { showTime } from '../../routine';
import { filterValidationPlan, summarizeValidationBoard, type BoardEntry } from '../../dawah-validation-lead';
import { validationStates, type ValidationLessonState } from './dawah-validate';
import type { FinishFail, FinishOk, Kind } from './types';

// Mushrif, the Validation Manager of the Haitian dawah curriculum (Gemini / Antigravity):
// Leads Mutqin (Quranic Validator), Baligh (Haitian Creole Linguist), and Adib (Peer Reviewer), and reports
// to the Director. Reads the full validation board via validationStates(), surfaces every human-scholar hold
// and escalation, and hands out only tasks whose pre-stage queue actually has work (enforced in code by
// filterValidationPlan before team.ts dispatch, so no plan can bypass the human scholar gate).

const TZ = 'America/New_York';

function root(rt: Pick<ValidationLeadRoutine, 'buildingId' | 'rootDir'>) {
  const folder = buildingFolder(rt.buildingId)?.folder;
  if (!folder && !rt.rootDir) throw new RoutineError('The building has no folder on this Mac.');
  return rt.rootDir || folder!;
}
const curriculum = (rt: ValidationLeadRoutine, f: string) => fsp.readFile(path.join(root(rt), 'agents', f), 'utf8').catch(() => '');

const toEntry = (s: ValidationLessonState): BoardEntry => ({
  id: s.lesson.id, order: s.lesson.order, title: s.lesson.title, theme: s.lesson.theme, stage: s.stage,
  unresolved: (s.validation?.unresolved ?? []).map(u => u.key),
  scholarReasons: s.scholarReasons,
  missingCreoleQuran: s.backcheck?.missing_creole_quran ?? [],
  creoleRevision: s.creole?.revision ?? 0,
});

const entryLine = (e: BoardEntry) => {
  const extras: string[] = [];
  if (e.unresolved.length) extras.push(`unresolved: ${e.unresolved.join(', ')}`);
  if (e.missingCreoleQuran.length) extras.push(`unapproved Kreyòl ayahs: ${e.missingCreoleQuran.join(', ')}`);
  if (e.scholarReasons.length) extras.push(`gate: ${e.scholarReasons.join('; ')}`);
  if (e.creoleRevision > 0) extras.push(`Kreyòl rev ${e.creoleRevision}`);
  return `- ${e.order}. ${e.id} “${e.title}” (${e.theme}): **${e.stage}**${extras.length ? ` — ${extras.join(' | ')}` : ''}`;
};

export const validationLeadKind: Kind<ValidationLeadRoutine> = {
  inline: true, freshSession: true,

  async prepare(rt) {
    const [mission, role] = await Promise.all([curriculum(rt, 'shared/mission.md'), curriculum(rt, 'roles/validation-manager.md')]);
    if (!role) throw new RoutineError('The curriculum file agents/roles/validation-manager.md is missing.');
    const [roster, { states }, plans, inbox] = await Promise.all([
      readRoster(), validationStates(root(rt), rt.scriptRoutineId), readPlans(), readInbox(rt.lastSuccessAt),
    ]);
    const me = roster.agents.find(a => a.id === rt.agentId);
    if (!me) throw new RoutineError('The Validation Manager isn’t on the roster.');

    const entries = states.map(toEntry);
    const board = summarizeValidationBoard(entries, rt.maxCreoleRevisions ?? 2);

    return {
      extra: `${mission}\n\n${role}

## Validation Board (${entries.length} lesson${entries.length === 1 ? '' : 's'} in current series)
### Ready for English validation (\`${rt.validateRoutineId}\`)
${board.queues.englishValidation.map(entryLine).join('\n') || '- none'}

### Waiting on HUMAN SCHOLAR (DO NOT dispatch downstream)
${board.scholarHolds.map(entryLine).join('\n') || '- none'}

### Ready for Kreyòl transcreation / revision (\`${rt.creoleRoutineId}\`)
${board.queues.creole.map(entryLine).join('\n') || '- none'}

### Ready for Kreyòl back-check (\`${rt.backcheckRoutineId}\`)
${board.queues.backcheck.map(entryLine).join('\n') || '- none'}

### Ready for Peer Review (\`${rt.peerRoutineId}\`)
${board.queues.peerReview.map(entryLine).join('\n') || '- none'}

### Escalations (Strategy / Owner attention)
${board.escalations.map(entryLine).join('\n') || '- none'}

### Ready to publish (\`lessons/\`)
${board.published.map(entryLine).join('\n') || '- none'}

### Still in Strategy (upstream)
${board.upstream.map(entryLine).join('\n') || '- none'}

## Finished since your last plan
${inbox.slice(-40).map(e => `- ${showTime(e.at, TZ)} ${e.agentName}${e.routineName ? ` (${e.routineName})` : ''}: ${e.status} — ${e.summary}`).join('\n') || '- nothing'}

## Your last plans
${plans.plans.filter(p => p.by === rt.agentId).slice(-3).map(p => `- ${showTime(p.createdAt, TZ)}: ${p.brief} — ${p.tasks.map(t => `${t.agentName ?? t.agent} ${t.state}${t.reason ? ` (${t.reason})` : ''}`).join(', ')}`).join('\n') || '- none'}

${teamContract(me, roster.agents, await teamRoutines(), rt.maxTasks)}`,
    };
  },

  prompt: (_rt, c) => `You are ${c.agentName}, the Validation Manager of the Haitian dawah curriculum team. This is an Agent Hub routine run (${c.runLabel}, ${c.trigger}), stage: validation. Today is ${c.today}.

${c.extra}

<standing-brief>
${c.brief.trim()}
</standing-brief>

## Your job in this run: plan the Linguistic & Validation team's next work
- Dispatch only routines whose queue above is non-empty (at most once per routine).
- NEVER try to dispatch Kreyòl transcreation, back-check, or peer review for a lesson waiting on the human scholar. Agent Hub enforces every stage gate in code and blocks any task whose queue is empty.
- List clearly in your note every lesson waiting on the human scholar (with its unresolved references or missing Kreyòl ayahs) and any escalations.
- If no queue has work, return \`"tasks": []\` and explain what is waiting.

## Your answer
1. A short status brief in plain English (dispatches, human-scholar holds, escalations).
2. Then, last, the JSON block described under "Handing out work". Nothing after it.`,

  async finish(rt, r, text, c): Promise<FinishOk | FinishFail> {
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `${rt.name} finished without a usable plan: ${parsed.error.replace('lead list', 'task list')}` };
    const { states } = await validationStates(root(rt), rt.scriptRoutineId);
    const board = summarizeValidationBoard(states.map(toEntry), rt.maxCreoleRevisions ?? 2);
    const { cleanedJson, blocked } = filterValidationPlan(parsed.json, board, {
      validateRoutineId: rt.validateRoutineId,
      creoleRoutineId: rt.creoleRoutineId,
      backcheckRoutineId: rt.backcheckRoutineId,
      peerRoutineId: rt.peerRoutineId,
    });
    const plan = await dispatch(rt.agentId, cleanedJson, { runId: r.id, kind: 'routine', maxTasks: rt.maxTasks });
    if ('error' in plan) return { fail: `${rt.name}’s plan couldn’t be used: ${plan.error}` };

    const started = plan.tasks.filter(t => t.state !== 'refused' && t.state !== 'failed');
    const refused = plan.tasks.filter(t => t.state === 'refused' || t.state === 'failed');
    const totalRefused = refused.length + blocked.length;
    const body = [
      `- Plan ${plan.id}: **${started.length} task${started.length === 1 ? '' : 's'}** handed out${totalRefused ? `, ${totalRefused} refused or gate-blocked` : ''} · **${board.scholarHolds.length}** waiting on human scholar · **${board.published.length}** ready to publish`,
      plan.brief ? `\n> ${plan.brief}` : '',
      '',
      '## Tasks',
      plan.tasks.length ? plan.tasks.map(t => `- ${t.i}. ${t.agentName ?? t.agent}: ${t.routineName ? `“${t.routineName}”` : `message “${(t.message || '').slice(0, 120)}”`}${t.after !== undefined ? ` (after ${t.after})` : ''} — **${t.state}**${t.reason ? `: ${t.reason}` : ''}`).join('\n') : '- None.',
      ...(blocked.length ? ['', '## Blocked by stage / scholar gate', ...blocked.map(b => `- ${b.agent || '(agent)'} / ${b.routine}: **blocked** — ${b.reason}`)] : []),
      ...(board.scholarHolds.length ? ['', '## Waiting on human scholar', ...board.scholarHolds.map(entryLine)] : []),
      ...(board.escalations.length ? ['', '## Escalations', ...board.escalations.map(entryLine)] : []),
      '',
      `## ${c.agentName}’s note`,
      '',
      parsed.report || '(no note)',
    ].join('\n');

    return {
      outcome: 'success',
      counts: { tasks: started.length, refused: totalRefused, scholarHolds: board.scholarHolds.length, published: board.published.length },
      summary: started.length
        ? `Planned ${started.length} validation task${started.length === 1 ? '' : 's'}${totalRefused ? ` (${totalRefused} blocked)` : ''}${board.scholarHolds.length ? `, ${board.scholarHolds.length} awaiting scholar` : ''}`
        : `No validation tasks to start${board.scholarHolds.length ? ` (${board.scholarHolds.length} awaiting scholar)` : ''}`,
      body,
    };
  },
};
