import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildingFolder } from '../buildings';
import { readRoster } from '../roster';
import { dispatch, readInbox, readPlans, teamRoutines } from '../team';
import { readLedger, RoutineError, type DirectorRoutine } from '../routine-store';
import { lastJsonBlock } from '../../leads';
import { teamContract } from '../../team';
import { showTime } from '../../routine';
import { filterDirectorPlan, MECCAN_THEMES, summarizeCurriculum } from '../../dawah-director';
import type { BoardEntry } from '../../dawah-validation-lead';
import { curriculumDirs } from './dawah-script';
import { validationStates, type ValidationLessonState } from './dawah-validate';
import type { FinishFail, FinishOk, Kind } from './types';

// Qayyim, the Director of the 13-agent Haitian dawah curriculum team (Claude):
// Leads Naqib (Research Manager), Mudabbir (Strategy Manager), and Mushrif (Validation Manager), reporting
// directly to the owner. Reads end-to-end Meccan Master Plan coverage, research/strategy/validation status,
// human-scholar holds and escalations, and dispatches through the three module managers only (enforced in
// code by filterDirectorPlan before team.ts dispatch).

const TZ = 'America/New_York';

function root(rt: Pick<DirectorRoutine, 'buildingId' | 'rootDir'>) {
  const folder = buildingFolder(rt.buildingId)?.folder;
  if (!folder && !rt.rootDir) throw new RoutineError('The building has no folder on this Mac.');
  return rt.rootDir || folder!;
}
const curriculum = (rt: DirectorRoutine, f: string) => fsp.readFile(path.join(root(rt), 'agents', f), 'utf8').catch(() => '');

const toEntry = (s: ValidationLessonState): BoardEntry => ({
  id: s.lesson.id, order: s.lesson.order, title: s.lesson.title, theme: s.lesson.theme, stage: s.stage,
  unresolved: (s.validation?.unresolved ?? []).map(u => u.key),
  scholarReasons: s.scholarReasons,
  missingCreoleQuran: s.backcheck?.missing_creole_quran ?? [],
  creoleRevision: s.creole?.revision ?? 0,
});

async function loadState(rt: DirectorRoutine) {
  const d = curriculumDirs(root(rt));
  const [inboxFiles, dossierFiles, stratLedger, { states }] = await Promise.all([
    fsp.readdir(d.inbox).catch(() => [] as string[]),
    fsp.readdir(d.dossiers).catch(() => [] as string[]),
    readLedger(rt.strategyRoutineId),
    validationStates(d.root, rt.scriptRoutineId),
  ]);
  const scoutFiles = inboxFiles.filter(f => /-scout-.*\.json$/.test(f)).sort();
  const dossiers = dossierFiles.filter(f => f.endsWith('.json')).sort();
  const readSet = new Set((stratLedger.items ?? []).filter(i => i.kind === 'dawah-strategy').map(i => i.key));
  const unreadDossiers = dossiers.filter(f => !readSet.has(f));
  const entries = states.map(toEntry);
  return summarizeCurriculum({
    scoutFiles: scoutFiles.length,
    dossiers: dossiers.length,
    unreadDossiers,
    entries,
    maxCreoleRevisions: rt.maxCreoleRevisions ?? 2,
  });
}

const entryLine = (e: BoardEntry) => {
  const notes: string[] = [];
  if (e.unresolved.length) notes.push(`unresolved: ${e.unresolved.join(', ')}`);
  if (e.missingCreoleQuran.length) notes.push(`unapproved Kreyòl ayahs: ${e.missingCreoleQuran.join(', ')}`);
  if (e.scholarReasons.length) notes.push(`gate: ${e.scholarReasons.join('; ')}`);
  return `- ${e.order}. ${e.id} “${e.title}” (${e.theme}): **${e.stage}**${notes.length ? ` — ${notes.join(' | ')}` : ''}`;
};

export const directorKind: Kind<DirectorRoutine> = {
  inline: true, freshSession: true,

  async prepare(rt) {
    const [mission, role] = await Promise.all([curriculum(rt, 'shared/mission.md'), curriculum(rt, 'roles/director.md')]);
    if (!role) throw new RoutineError('The curriculum file agents/roles/director.md is missing.');
    const [roster, summary, plans, inbox, allRoutines] = await Promise.all([
      readRoster(), loadState(rt), readPlans(), readInbox(rt.lastSuccessAt), teamRoutines(),
    ]);
    const me = roster.agents.find(a => a.id === rt.agentId);
    if (!me) throw new RoutineError('The Director isn’t on the roster.');

    // Present only direct reports (the three module managers) in the team contract so chain of command is crystal clear
    const directAgents = roster.agents.filter(a => a.id === me.id || a.reportsTo === me.id);
    const allowedPlanIds = new Set([rt.researchPlanId, rt.strategyPlanId, rt.validationPlanId]);
    const managerRoutines = allRoutines.filter(r => allowedPlanIds.has(r.id));

    const themeLines = MECCAN_THEMES.map(t => `- **${t}**: ${summary.themeCoverage[t].total} planned, ${summary.themeCoverage[t].published} ready to publish`);

    return {
      extra: `${mission}\n\n${role}

## Curriculum Executive Board
### Meccan Master Plan coverage (${summary.totalLessons} lesson${summary.totalLessons === 1 ? '' : 's'} in series)
${themeLines.join('\n')}

### Module 1 — Research (\`${rt.researchPlanId}\`)
- Scout records: ${summary.research.scoutFiles} · Dossiers: ${summary.research.dossiers} · Unread by Strategist: ${summary.research.unreadDossiers.length}${summary.research.unreadDossiers.length ? ` (${summary.research.unreadDossiers.join(', ')})` : ''}

### Module 2 — Strategy (\`${rt.strategyPlanId}\`) — ${summary.strategy.hasWork ? '**work ready**' : 'idle'}
- Unread dossiers: ${summary.research.unreadDossiers.length} · Undrafted lessons: ${summary.strategy.undrafted} · Awaiting Mudabbir review: ${summary.strategy.awaitingReview} · Sent back (revise): ${summary.strategy.revise}

### Module 3 — Linguistic & Validation (\`${rt.validationPlanId}\`) — ${summary.validation.hasWork ? '**work ready**' : 'idle / waiting on scholar'}
- English validation queue: ${summary.validation.queues.englishValidation.length}
- Kreyòl transcreation / revision queue: ${summary.validation.queues.creole.length}
- Kreyòl back-check queue: ${summary.validation.queues.backcheck.length}
- Peer review queue: ${summary.validation.queues.peerReview.length}
- Ready to publish (\`lessons/\`): ${summary.validation.published.length}

### Waiting on HUMAN SCHOLAR (${summary.validation.scholarHolds.length})
${summary.validation.scholarHolds.map(entryLine).join('\n') || '- none'}

### Escalations needing Owner / Strategy (${summary.validation.escalations.length})
${summary.validation.escalations.map(entryLine).join('\n') || '- none'}

## Finished since your last plan
${inbox.slice(-40).map(e => `- ${showTime(e.at, TZ)} ${e.agentName}${e.routineName ? ` (${e.routineName})` : ''}: ${e.status} — ${e.summary}`).join('\n') || '- nothing'}

## Your last plans
${plans.plans.filter(p => p.by === rt.agentId).slice(-3).map(p => `- ${showTime(p.createdAt, TZ)}: ${p.brief} — ${p.tasks.map(t => `${t.agentName ?? t.agent} ${t.state}${t.reason ? ` (${t.reason})` : ''}`).join(', ')}`).join('\n') || '- none'}

${teamContract(me, directAgents, managerRoutines, rt.maxTasks)}`,
    };
  },

  prompt: (rt, c) => `You are ${c.agentName}, the Director of the Haitian dawah curriculum team. This is an Agent Hub routine run (${c.runLabel}, ${c.trigger}), stage: director. Today is ${c.today}.

${c.extra}

<standing-brief>
${c.brief.trim()}
</standing-brief>

## Your job in this run: direct the three module managers
- Keep the curriculum faithful to the Meccan Master Plan across all four themes (who-god-is, unseen, afterlife, prophets).
- Work strictly through your three module managers: \`${rt.researchPlanId}\` (Naqib), \`${rt.strategyPlanId}\` (Mudabbir), and \`${rt.validationPlanId}\` (Mushrif). Agent Hub blocks any task that bypasses a manager or targets Strategy/Validation when its module has no ready work.
- Surface every human-scholar hold and owner escalation clearly at the top of your brief.
- If no module needs action right now, return \`"tasks": []\` and explain what is waiting.

## Your answer
1. A short executive brief in plain English (Master Plan coverage, human-scholar/owner needs, module dispatches).
2. Then, last, the JSON block described under "Handing out work". Nothing after it.`,

  async finish(rt, r, text, c): Promise<FinishOk | FinishFail> {
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `${rt.name} finished without a usable plan: ${parsed.error.replace('lead list', 'task list')}` };
    const [roster, summary] = await Promise.all([readRoster(), loadState(rt)]);
    const managers = roster.agents.filter(a => !a.retiredAt && a.reportsTo === rt.agentId).map(a => ({ id: a.id, name: a.name }));
    const { cleanedJson, blocked } = filterDirectorPlan(parsed.json, summary, {
      researchPlanId: rt.researchPlanId,
      strategyPlanId: rt.strategyPlanId,
      validationPlanId: rt.validationPlanId,
      managers,
    });
    const plan = await dispatch(rt.agentId, cleanedJson, { runId: r.id, kind: 'routine', maxTasks: rt.maxTasks });
    if ('error' in plan) return { fail: `${rt.name}’s plan couldn’t be used: ${plan.error}` };

    const started = plan.tasks.filter(t => t.state !== 'refused' && t.state !== 'failed');
    const refused = plan.tasks.filter(t => t.state === 'refused' || t.state === 'failed');
    const totalRefused = refused.length + blocked.length;
    const body = [
      `- Plan ${plan.id}: **${started.length} module task${started.length === 1 ? '' : 's'}** handed out${totalRefused ? `, ${totalRefused} refused or gate-blocked` : ''} · **${summary.validation.published.length}/${summary.totalLessons}** ready to publish · **${summary.validation.scholarHolds.length}** awaiting human scholar`,
      plan.brief ? `\n> ${plan.brief}` : '',
      '',
      '## Dispatched to module managers',
      plan.tasks.length ? plan.tasks.map(t => `- ${t.i}. ${t.agentName ?? t.agent}: ${t.routineName ? `“${t.routineName}”` : `message “${(t.message || '').slice(0, 120)}”`}${t.after !== undefined ? ` (after ${t.after})` : ''} — **${t.state}**${t.reason ? `: ${t.reason}` : ''}`).join('\n') : '- None.',
      ...(blocked.length ? ['', '## Blocked by chain-of-command / readiness gate', ...blocked.map(b => `- ${b.agent || '(agent)'} / ${b.target}: **blocked** — ${b.reason}`)] : []),
      ...(summary.validation.scholarHolds.length ? ['', '## Waiting on human scholar', ...summary.validation.scholarHolds.map(entryLine)] : []),
      ...(summary.validation.escalations.length ? ['', '## Escalations', ...summary.validation.escalations.map(entryLine)] : []),
      '',
      `## ${c.agentName}’s executive brief`,
      '',
      parsed.report || '(no brief)',
    ].join('\n');

    return {
      outcome: 'success',
      counts: {
        tasks: started.length,
        refused: totalRefused,
        scholarHolds: summary.validation.scholarHolds.length,
        published: summary.validation.published.length,
      },
      summary: started.length
        ? `Directed ${started.length} module${started.length === 1 ? '' : 's'}${totalRefused ? ` (${totalRefused} blocked)` : ''} · ${summary.validation.published.length}/${summary.totalLessons} ready to publish`
        : `No module dispatches${summary.validation.scholarHolds.length ? ` (${summary.validation.scholarHolds.length} awaiting scholar)` : ''}`,
      body,
    };
  },
};
