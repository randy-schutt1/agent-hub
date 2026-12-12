// Models for runs. Pure, shared by the server, the Roster Book, the canvas engine and tests.
//
// Which model a run asks for, highest priority first:
//   1. the choice made for this one run        (source 'run')
//   2. the agent's own default for that CLI     (source 'agent')
//   3. Agent Hub's default for that CLI (.env)  (source 'hub')
//   4. nothing: the CLI's own default           (source 'cli')
// The choice only ever becomes a command-line flag for that run. It never changes the agent's default,
// Agent Hub's defaults, or the CLI's own settings.

export type PickProvider = 'claude' | 'codex' | 'gemini' | 'antigravity';
export const PICK_PROVIDERS: PickProvider[] = ['claude', 'codex', 'gemini', 'antigravity'];
export const isPickProvider = (p: unknown): p is PickProvider => PICK_PROVIDERS.includes(p as PickProvider);
export type ModelSource = 'run' | 'agent' | 'hub' | 'cli';
export const SOURCE_LABEL: Record<ModelSource, string> = { run: 'chosen for this run', agent: 'agent default', hub: 'Agent Hub default', cli: 'CLI default' };

/** A model id we will pass on a command line. Must not start with '-' (it would read as a flag). */
export const isModelId = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,79}$/.test(s);

export function resolveModel(perRun: string | undefined | null, agentDefault: string | undefined | null, hubDefault: string | undefined | null): { model?: string; source: ModelSource } {
  const pick = (v: string | undefined | null) => (v && v.trim()) || '';
  if (pick(perRun)) return { model: pick(perRun), source: 'run' };
  if (pick(agentDefault)) return { model: pick(agentDefault), source: 'agent' };
  if (pick(hubDefault)) return { model: pick(hubDefault), source: 'hub' };
  return { source: 'cli' };
}

/**
 * Which model a finished run actually used, from the CLI's own report (Claude `modelUsage`, Gemini
 * `stats.models`). A CLI can use a small helper model alongside the main one, so: the requested model
 * if it is in the report, otherwise the one that produced the most output.
 */
export function ranModelFrom(usage: Record<string, unknown> | null | undefined, requested?: string, outputOf: (v: unknown) => number = v => {
  const o = v as { outputTokens?: number; tokens?: { candidates?: number; total?: number } };
  return Number(o?.outputTokens ?? o?.tokens?.candidates ?? o?.tokens?.total ?? 0);
}): string | undefined {
  const keys = Object.keys(usage || {});
  if (!keys.length) return undefined;
  if (requested && keys.includes(requested)) return requested;
  return keys.sort((a, b) => outputOf(usage![b]) - outputOf(usage![a]))[0];
}

/** Does the model that ran differ from the one asked for? Aliases (e.g. "opus") count as matching their full ids. */
export function modelMismatch(asked?: string | null, ran?: string | null): boolean {
  if (!asked || !ran) return false;
  const a = asked.toLowerCase(), r = ran.toLowerCase();
  return !(r === a || r.startsWith(a + '-') || r.includes(`-${a}-`) || r.endsWith(`-${a}`));
}

export type ModelRun = { status: 'running' | 'done' | 'failed'; model?: string | null; modelSource?: ModelSource | null; ranModel?: string | null } | null | undefined;

/**
 * The label for a run: what Agent Hub asked for until something confirms what actually ran — the run's
 * own report first, then the session's log. A different model is never shown quietly.
 */
export function modelLabel(run: ModelRun, sessionRan?: string | null): string {
  const asked = run?.model;
  const src = run?.modelSource && run.modelSource !== 'run' && run.modelSource !== 'cli' ? `, ${SOURCE_LABEL[run.modelSource]}` : '';
  const ran = run?.ranModel || (run?.status === 'done' ? sessionRan : null) || (!run ? sessionRan : null);
  if (run && run.status !== 'done') return `${asked || 'CLI default'} (requested${src})`; // not confirmed yet, or it failed: nothing ran
  if (ran) return modelMismatch(asked, ran) ? `⚠ ran ${ran}, not requested ${asked}` : ran;
  return asked ? `${asked} (requested${src})` : run ? 'CLI default (requested)' : '';
}

/* ---------- what the pickers show ---------- */
export type ModelOption = { id: string; label?: string; note?: string };
export type ProviderModels = {
  /** true: `models` is the account's own list; only those are offered. false: `models` ran on this Mac before; a custom id is allowed. */
  verified: boolean;
  source: string;
  models: ModelOption[];
  hubDefault: string | null;
  error?: string;
};
export type ModelsReport = Record<PickProvider, ProviderModels>;
