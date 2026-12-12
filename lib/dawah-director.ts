// Pure executive summary and chain-of-command / readiness gate for the Director (kinds/dawah-director.ts).
// Keeps the 13-agent curriculum aligned on the Meccan Master Plan (4 themes), surfaces human-scholar holds
// and escalations, and enforces in code that the Director works through the three module managers
// (Naqib, Mudabbir, Mushrif) rather than bypassing them or pushing past empty queues / scholar gates.
// No I/O; tested in tests/dawah-director.test.ts.

import { summarizeValidationBoard, type BoardEntry, type ValidationBoard } from './dawah-validation-lead';

export const MECCAN_THEMES = ['who-god-is', 'unseen', 'afterlife', 'prophets'] as const;
export type MeccanTheme = typeof MECCAN_THEMES[number];

export type CurriculumSummary = {
  themeCoverage: Record<MeccanTheme, { total: number; published: number }>;
  research: { scoutFiles: number; dossiers: number; unreadDossiers: string[] };
  strategy: { undrafted: number; awaitingReview: number; revise: number; hasWork: boolean };
  validation: ValidationBoard & { hasWork: boolean };
  totalLessons: number;
};

export function summarizeCurriculum(input: {
  scoutFiles: number;
  dossiers: number;
  unreadDossiers: string[];
  entries: BoardEntry[];
  maxCreoleRevisions?: number;
}): CurriculumSummary {
  const validation = summarizeValidationBoard(input.entries, input.maxCreoleRevisions ?? 2);
  const themeCoverage = Object.fromEntries(MECCAN_THEMES.map(t => [t, { total: 0, published: 0 }])) as Record<MeccanTheme, { total: number; published: number }>;
  let undrafted = 0, awaitingReview = 0, revise = 0;

  for (const e of input.entries) {
    if (e.theme in themeCoverage) {
      const slot = themeCoverage[e.theme as MeccanTheme];
      slot.total++;
      if (e.stage === 'ready-to-publish') slot.published++;
    }
    if (e.stage === 'not drafted') undrafted++;
    else if (e.stage === 'awaiting review') awaitingReview++;
    else if (e.stage === 'revise') revise++;
  }

  const strategyHasWork = input.unreadDossiers.length > 0 || undrafted > 0 || revise > 0;
  const validationHasWork =
    validation.queues.englishValidation.length > 0
    || validation.queues.creole.length > 0
    || validation.queues.backcheck.length > 0
    || validation.queues.peerReview.length > 0;

  return {
    themeCoverage,
    research: { scoutFiles: input.scoutFiles, dossiers: input.dossiers, unreadDossiers: input.unreadDossiers },
    strategy: { undrafted, awaitingReview, revise, hasWork: strategyHasWork },
    validation: { ...validation, hasWork: validationHasWork },
    totalLessons: input.entries.length,
  };
}

export type DirectorGateIds = {
  researchPlanId: string;
  strategyPlanId: string;
  validationPlanId: string;
  managers: { id: string; name: string }[];
};

export type DirectorBlockedTask = { agent: string; target: string; reason: string };

/**
 * Enforce chain of command and module readiness before team.ts `dispatch`:
 * - Routine tasks may target only the three module manager planning routines (naqib-plan, mudabbir-plan, mushrif-plan).
 * - Direct messages may target only the three module managers.
 * - mudabbir-plan is blocked if Strategy has no unread dossiers and no undrafted/revise lessons.
 * - mushrif-plan is blocked if Validation has no actionable queue items (never pushes past the human scholar gate).
 */
export function filterDirectorPlan(json: unknown, summary: CurriculumSummary, ids: DirectorGateIds) {
  const j = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const rawTasks = Array.isArray(j.tasks) ? j.tasks as Record<string, unknown>[] : [];
  const allowedRoutines = new Set([ids.researchPlanId, ids.strategyPlanId, ids.validationPlanId]);
  const isManager = (who: string) => {
    const low = who.trim().toLowerCase();
    return ids.managers.some(m => m.id.toLowerCase() === low || m.name.toLowerCase() === low);
  };

  const kept: Record<string, unknown>[] = [];
  const blocked: DirectorBlockedTask[] = [];
  const indexMap = new Map<number, number>();

  for (let i = 0; i < rawTasks.length; i++) {
    const t = rawTasks[i] ?? {};
    const routine = typeof t.routine === 'string' ? t.routine.trim() : '';
    const agent = typeof t.agent === 'string' ? t.agent.trim() : '';

    let reason: string | null = null;
    if (routine) {
      if (!allowedRoutines.has(routine)) {
        reason = `chain of command: Director dispatches only module manager routines (${[ids.researchPlanId, ids.strategyPlanId, ids.validationPlanId].join(', ')}), not “${routine}” directly`;
      } else if (routine === ids.strategyPlanId && !summary.strategy.hasWork) {
        reason = 'Strategy has no unread dossiers and no undrafted or revise lessons';
      } else if (routine === ids.validationPlanId && !summary.validation.hasWork) {
        reason = summary.validation.scholarHolds.length
          ? `no actionable validation queue is ready (${summary.validation.scholarHolds.length} lesson${summary.validation.scholarHolds.length === 1 ? '' : 's'} waiting on human scholar)`
          : 'no actionable validation queue has work';
      }
    } else if (!isManager(agent)) {
      reason = `chain of command: Director messages only module managers (${ids.managers.map(m => m.name).join(', ')}), not “${agent || '(none)'}” directly`;
    }

    if (reason) {
      blocked.push({ agent, target: routine || '(message)', reason });
      continue;
    }

    const copy = { ...t };
    if (copy.after !== undefined && copy.after !== null) {
      const prev = Number(copy.after);
      if (Number.isInteger(prev) && prev >= 0 && prev < i) {
        const mapped = indexMap.get(prev);
        if (mapped === undefined) {
          blocked.push({ agent, target: routine || '(message)', reason: `depends on blocked task ${prev}` });
          continue;
        }
        copy.after = mapped;
      }
    }
    indexMap.set(i, kept.length);
    kept.push(copy);
  }

  return { cleanedJson: { ...j, tasks: kept }, blocked };
}
