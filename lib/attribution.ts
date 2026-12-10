// Who a run belongs to. Pure functions shared by the server and the canvas engine.
//
// An agent's identity is its provider plus the provider's session id (e.g. "cc:<uuid>").
// A message run belongs to exactly the session it was sent to; a summon run belongs to no avatar
// until the session it creates is discovered — until then it is "pending" at its building.

export type Provider = 'claude' | 'codex' | 'gemini' | 'antigravity';
export const PREFIX: Record<Provider, string> = { claude: 'cc:', codex: 'cx:', gemini: 'gm:', antigravity: 'ag:' };

export const agentKey = (provider: Provider, sessionId: string) => PREFIX[provider] + sessionId;

/** The minimal run shape these helpers need (a subset of lib/server/runs.ts Run). */
export type RunLike = {
  id: string; kind: 'message' | 'summon'; agent: Provider; buildingId: string;
  status: 'running' | 'done' | 'failed'; sessionId?: string; newSessionId?: string; agentId?: string; startedAt?: string;
};

/** The agent id a run belongs to, or null for a summon whose session isn't attributed to an avatar. */
export function runTarget(r: RunLike): string | null {
  if (r.kind !== 'message') return null;
  if (r.agentId) return r.agentId;
  return r.sessionId ? agentKey(r.agent, r.sessionId) : null; // records written before agentId existed
}

/** The newest running message run addressed to this exact agent. */
export function activeMessageFor<R extends RunLike>(runs: R[], agentId: string): R | undefined {
  let found: R | undefined;
  for (const r of runs) if (r.status === 'running' && runTarget(r) === agentId) found = r;
  return found;
}

/**
 * Running summons at a building. A summon whose new session is already on screen as an agent is
 * no longer pending (the avatar itself shows the work).
 */
export function pendingSummons<R extends RunLike>(runs: R[], buildingId: string, knownAgentIds: Set<string> = new Set()): R[] {
  return runs.filter(r => r.kind === 'summon' && r.status === 'running' && r.buildingId === buildingId
    && !(r.newSessionId && knownAgentIds.has(agentKey(r.agent, r.newSessionId))));
}
