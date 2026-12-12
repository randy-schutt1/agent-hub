// Pure board summary and pre-dispatch gate for the Validation Manager (kinds/dawah-validation-lead.ts).
// Guarantees in code that the Validation Manager can never jump the human scholar gate or dispatch a
// downstream stage (Baligh, Mutqin back-check, Adib) unless at least one lesson is genuinely in that
// stage's valid input queue. No I/O; tested in tests/dawah-validation-lead.test.ts.

import type { PipelineStage } from './server/kinds/dawah-validate';

export type BoardEntry = {
  id: string; order: number; title: string; theme: string; stage: PipelineStage;
  unresolved: string[]; scholarReasons: string[]; missingCreoleQuran: string[]; creoleRevision: number;
};

export type ValidationBoard = {
  queues: {
    englishValidation: BoardEntry[];
    creole: BoardEntry[];
    backcheck: BoardEntry[];
    peerReview: BoardEntry[];
  };
  scholarHolds: BoardEntry[];
  escalations: BoardEntry[];
  published: BoardEntry[];
  upstream: BoardEntry[];
};

export function summarizeValidationBoard(entries: BoardEntry[], maxCreoleRevisions = 2): ValidationBoard {
  const englishValidation: BoardEntry[] = [];
  const creole: BoardEntry[] = [];
  const backcheck: BoardEntry[] = [];
  const peerReview: BoardEntry[] = [];
  const scholarHolds: BoardEntry[] = [];
  const escalations: BoardEntry[] = [];
  const published: BoardEntry[] = [];
  const upstream: BoardEntry[] = [];

  for (const e of entries) {
    switch (e.stage) {
      case 'awaiting-validation':
        englishValidation.push(e); break;
      case 'awaiting-scholar':
      case 'needs-scholar':
        scholarHolds.push(e); break;
      case 'scholar-approved':
        creole.push(e); break;
      case 'revise-creole':
      case 'peer-revise-creole':
        if (e.creoleRevision < maxCreoleRevisions) creole.push(e);
        else escalations.push(e);
        break;
      case 'awaiting-backcheck':
        backcheck.push(e); break;
      case 'ready-for-peer-review':
        peerReview.push(e); break;
      case 'ready-to-publish':
        published.push(e); break;
      case 'validation-revise':
      case 'needs-owner':
        escalations.push(e); break;
      default:
        upstream.push(e); break;
    }
  }
  return { queues: { englishValidation, creole, backcheck, peerReview }, scholarHolds, escalations, published, upstream };
}

export type ValidationRoutineIds = {
  validateRoutineId: string;
  creoleRoutineId: string;
  backcheckRoutineId: string;
  peerRoutineId: string;
};

export type BlockedTask = { routine: string; agent: string; reason: string };

/**
 * Filter a Validation Manager dispatch plan before team.ts `dispatch`:
 * blocks any task targeting a validation routine whose input queue is currently empty
 * (so no plan can ever push a lesson past the human scholar gate or skip back-check),
 * and re-indexes or drops tasks chained via `after` onto a blocked task.
 */
export function filterValidationPlan(json: unknown, board: ValidationBoard, ids: ValidationRoutineIds) {
  const j = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const rawTasks = Array.isArray(j.tasks) ? j.tasks as Record<string, unknown>[] : [];
  const kept: Record<string, unknown>[] = [];
  const blocked: BlockedTask[] = [];
  const indexMap = new Map<number, number>();

  const gateReason = (routineId: string): string | null => {
    if (routineId === ids.validateRoutineId && !board.queues.englishValidation.length) {
      return 'no draft is waiting for English Quranic validation';
    }
    if (routineId === ids.creoleRoutineId && !board.queues.creole.length) {
      return board.scholarHolds.some(h => h.stage === 'awaiting-scholar')
        ? 'human scholar gate is closed (no scholar-approved lesson is ready for Kreyòl transcreation)'
        : 'no scholar-approved or revisable lesson is waiting for Kreyòl transcreation';
    }
    if (routineId === ids.backcheckRoutineId && !board.queues.backcheck.length) {
      return 'no scholar-approved Kreyòl transcreation is waiting for back-check';
    }
    if (routineId === ids.peerRoutineId && !board.queues.peerReview.length) {
      return 'no back-checked Kreyòl lesson is ready for peer review';
    }
    return null;
  };

  for (let i = 0; i < rawTasks.length; i++) {
    const t = rawTasks[i] ?? {};
    const routine = typeof t.routine === 'string' ? t.routine.trim() : '';
    const agent = typeof t.agent === 'string' ? t.agent.trim() : '';
    const reason = routine ? gateReason(routine) : null;
    if (reason) {
      blocked.push({ routine, agent, reason });
      continue;
    }
    const copy = { ...t };
    if (copy.after !== undefined && copy.after !== null) {
      const prev = Number(copy.after);
      if (Number.isInteger(prev) && prev >= 0 && prev < i) {
        const mapped = indexMap.get(prev);
        if (mapped === undefined) {
          blocked.push({ routine: routine || '(message)', agent, reason: `depends on blocked task ${prev}` });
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
