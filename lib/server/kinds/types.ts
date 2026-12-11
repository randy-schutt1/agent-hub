import type { Run } from '../runs';
import type { Counts, Routine } from '../routine-store';
import type { Window } from '../../routine';

// What every routine kind provides. The engine (../routines.ts) owns everything shared: starting the
// run, CLI fallback, the failure path, the report header, ledger runs, lastSuccessAt and the team hook.

export type ContextFile = { name: string; about: string };
export type Writer = (name: string, data: string, about: string) => Promise<void>;
export type PromptCtx = {
  agentName: string; brief: string; runLabel: string; trigger: 'manual' | 'schedule' | 'fallback' | 'dispatch';
  window: Window; tz: string; today: string; contextDir: string; files: ContextFile[];
  /** text `prepare` returned for the prompt (e.g. a lead's team and the dispatch contract) */
  extra?: string;
};
export type FinishCtx = { agentName: string; tz: string; today: string };
/** A run Agent Hub handled: `body` is the report under the engine's header, `summary` one line for the team inbox. */
export type FinishOk = { outcome: 'success' | 'held'; counts: Counts; body: string; summary: string; note?: string };
/** The answer couldn't be used: the run is marked Failed with this note and nothing moves. */
export type FinishFail = { fail: string };

export interface Kind<R extends Routine = Routine> {
  /** write this run's read-only inputs; may return text for the prompt */
  prepare(rt: R, dir: string, write: Writer, files: ContextFile[]): Promise<void | { extra?: string }>;
  prompt(rt: R, c: PromptCtx): string;
  finish(rt: R, r: Run, text: string, c: FinishCtx): Promise<FinishOk | FinishFail>;
  /** finishing takes minutes (e.g. driving a browser): the engine runs it in the background instead of in the request that noticed the run ended */
  slow?: boolean;
  /** the search window: leads use the routine's own settings, others look back this many days on a first run */
  window?: (rt: R) => { lookbackDays: number; overlapHours: number };
}
