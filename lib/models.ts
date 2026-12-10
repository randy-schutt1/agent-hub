// Which model to show for a run: what Agent Hub asked for, until the session confirms what actually ran.
// Pure, shared by the Roster Book and its tests.

export type ModelRun = { status: 'running' | 'done' | 'failed'; model?: string | null } | null | undefined;

/** `asked` comes from the run (unset = the CLI's own default); `ran` from the session's own log. */
export function modelLabel(run: ModelRun, ran?: string | null): string {
  const asked = run?.model;
  if (run && run.status !== 'done') return `${asked || 'CLI default'} (requested)`; // not confirmed yet, or it failed
  if (ran) return asked && asked !== ran ? `${ran} (requested ${asked})` : ran;
  return asked ? `${asked} (requested)` : run ? 'CLI default (requested)' : '';
}
