import type { Provider } from './attribution';

// Pure helpers for balancing roster agents, assignments and routines across CLIs/subscriptions
// (Claude, Codex, Antigravity, plus Gemini CLI when used). Shared by API routes, the Balance UI and tests.

export const CORE_PROVIDERS: Provider[] = ['claude', 'codex', 'antigravity'];
export const ALL_PROVIDERS: Provider[] = ['claude', 'codex', 'antigravity', 'gemini'];

export const PROVIDER_LABEL: Record<Provider, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  gemini: 'Gemini CLI',
};

export const PROVIDER_SHORT: Record<Provider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  gemini: 'Gemini',
};

export const isProvider = (v: unknown): v is Provider => ALL_PROVIDERS.includes(v as Provider);

/** Antigravity runs headless research in plan mode (no file reads), so only inline kinds can use it. */
export const allowedProvidersFor = (inline: boolean): Provider[] =>
  inline ? ALL_PROVIDERS : ['claude', 'codex', 'gemini'];

/** Validate and deduplicate a routine's provider fallback list. */
export function normalizeRoutineProviders(
  input: unknown,
  inline: boolean,
): { ok: true; providers: Provider[] } | { ok: false; error: string } {
  if (!Array.isArray(input) || !input.length) {
    return { ok: false, error: 'Pick at least one CLI for this routine.' };
  }
  const out: Provider[] = [];
  for (const raw of input) {
    if (!isProvider(raw)) return { ok: false, error: `Unknown CLI “${String(raw)}”.` };
    if (!inline && raw === 'antigravity') {
      return {
        ok: false,
        error: 'Antigravity can only run routines whose prompt carries all inputs (inline). Pick Claude, Codex or Gemini.',
      };
    }
    if (!out.includes(raw)) out.push(raw);
  }
  return { ok: true, providers: out };
}

/** Set the primary CLI (index 0) while preserving existing fallbacks in order. */
export function setPrimaryProvider(providers: Provider[], next: Provider, inline = true): Provider[] {
  const allowed = new Set(allowedProvidersFor(inline));
  if (!allowed.has(next)) return providers.slice();
  return [next, ...providers.filter(p => p !== next && allowed.has(p))];
}

/** Append a fallback CLI if allowed and not already in the list. */
export function addFallbackProvider(providers: Provider[], fb: Provider, inline = true): Provider[] {
  const allowed = new Set(allowedProvidersFor(inline));
  if (!allowed.has(fb) || providers.includes(fb)) return providers.slice();
  return [...providers, fb];
}

/** Remove a CLI from the list (never removes the last remaining CLI). */
export function removeProvider(providers: Provider[], target: Provider): Provider[] {
  if (providers.length <= 1) return providers.slice();
  const next = providers.filter(p => p !== target);
  return next.length ? next : providers.slice();
}

/** Move a CLI left (-1) or right (+1) in the priority/fallback order. */
export function moveProvider(providers: Provider[], index: number, delta: -1 | 1): Provider[] {
  const to = index + delta;
  if (index < 0 || index >= providers.length || to < 0 || to >= providers.length) return providers.slice();
  const next = providers.slice();
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

export type BalanceAgentLike = { provider: Provider; assignments: { provider: Provider }[] };
export type BalanceRoutineLike = { providers: Provider[]; paused?: boolean };

export type ProviderCount = {
  provider: Provider;
  /** active (non-paused) routines whose primary CLI is this provider */
  routines: number;
  /** paused routines whose primary CLI is this provider */
  pausedRoutines: number;
  /** active (non-paused) routines that list this provider as a fallback (index > 0) */
  fallbacks: number;
  /** live assignments whose primary CLI is this provider */
  assignments: number;
  /** active roster agents whose default CLI is this provider */
  agents: number;
};

/** Count load across providers so the user can see how agents, assignments and routines are distributed. */
export function providerCounts(
  agents: BalanceAgentLike[],
  routines: BalanceRoutineLike[],
): Record<Provider, ProviderCount> {
  const counts = Object.fromEntries(
    ALL_PROVIDERS.map(p => [p, { provider: p, routines: 0, pausedRoutines: 0, fallbacks: 0, assignments: 0, agents: 0 }]),
  ) as Record<Provider, ProviderCount>;

  for (const a of agents) {
    if (counts[a.provider]) counts[a.provider].agents++;
    for (const s of a.assignments) {
      if (counts[s.provider]) counts[s.provider].assignments++;
    }
  }
  for (const rt of routines) {
    const primary = rt.providers[0];
    if (primary && counts[primary]) {
      if (rt.paused) counts[primary].pausedRoutines++;
      else counts[primary].routines++;
    }
    if (!rt.paused) {
      for (const fb of rt.providers.slice(1)) {
        if (counts[fb]) counts[fb].fallbacks++;
      }
    }
  }
  return counts;
}
