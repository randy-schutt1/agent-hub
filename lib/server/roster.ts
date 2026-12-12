import 'server-only';
import { randomUUID } from 'node:crypto';
import { readJson, withJson } from './store';
import { agentKey, type Provider } from '../attribution';
import { LOOKS, type Look } from '../looks';
import { isModelId, PICK_PROVIDERS, type PickProvider } from '../models';
import type { AgentInfo } from './sessions';
import type { Run } from './runs';
import { wouldCycle } from '../team';

// The shared roster: named agents that keep their identity across projects. Each assignment is one
// agent working in one building, with its own CLI session (provider + session id) and therefore its
// own project context. Stored in <store>/roster.json through the same locked store as runs.

export type Assignment = {
  id: string; buildingId: string; provider: Provider; origin: 'assigned' | 'adopted';
  /** set once the CLI session exists (immediately for adoption; after the summon run for assignment) */
  sessionId?: string;
  /** the summon run that is creating this assignment's session */
  runId?: string;
  /** sessions this assignment runs in on other CLIs (a routine falls back to them when its own CLI is out of tokens) */
  alt?: Partial<Record<Provider, string>>;
  createdAt: string; endedAt?: string;
};
export type RosterAgent = {
  id: string; name: string; provider: Provider; persona: string; look: Look;
  /** short tag shown above the agent in the Guild Hall line-up, e.g. "Frontend" */
  specialty?: string;
  /** this agent's default model per CLI (unset = Agent Hub's default, then the CLI's own); a per-run choice never changes it */
  models?: Partial<Record<PickProvider, string>>;
  /** what this agent does, shown on hover and in the Team view, e.g. "Job curator: chooses what Zayd applies to" */
  role?: string;
  /** the roster agent this one reports to (its lead); unset = reports to you */
  reportsTo?: string;
  createdAt: string; retiredAt?: string; assignments: Assignment[];
};
export type Roster = { version: 1; agents: RosterAgent[] };

export const PROVIDERS: Provider[] = ['claude', 'codex', 'gemini', 'antigravity'];
const SPEC = {
  name: 'roster',
  empty: (): Roster => ({ version: 1, agents: [] }),
  valid: (v: unknown): v is Roster => !!v && typeof v === 'object' && Array.isArray((v as Roster).agents),
};
export const readRoster = () => readJson(SPEC);
export const withRoster = <T,>(fn: (r: Roster) => T | Promise<T>) => withJson(SPEC, fn);

const active = (r: Roster) => r.agents.filter(a => !a.retiredAt);
const live = (a: RosterAgent) => a.assignments.filter(s => !s.endedAt);
/** Every session key an assignment owns: its own, plus its sessions on other CLIs. */
export const assignmentKeys = (s: Assignment) => [
  ...(s.sessionId ? [agentKey(s.provider, s.sessionId)] : []),
  ...Object.entries(s.alt || {}).filter(([, id]) => id).map(([p, id]) => agentKey(p as Provider, id!)),
];
export class RosterError extends Error { status = 400; constructor(msg: string, status = 400) { super(msg); this.status = status; } }

/* ---------- pure logic (tested directly) ---------- */

/** Bind assignments still waiting for a session to the session their summon run created. */
export function bindAssignments(roster: Roster, runs: Run[], agents: AgentInfo[]): boolean {
  let changed = false;
  const taken = new Set(roster.agents.flatMap(a => live(a).flatMap(assignmentKeys)));
  for (const ag of active(roster)) for (const s of live(ag)) {
    if (s.sessionId || !s.runId) continue;
    const run = runs.find(r => r.id === s.runId);
    if (!run) continue;
    let sid = run.newSessionId;
    // Codex doesn't report the new session id: take the oldest unclaimed Codex session that started
    // in that folder after the run did.
    if (!sid && s.provider === 'codex' && run.status !== 'running') {
      sid = agents.filter(x => x.kind === 'codex' && x.cwd === run.cwd && Date.parse(x.updatedAt) >= Date.parse(run.startedAt) && !taken.has(x.id))
        .sort((x, y) => Date.parse(x.updatedAt) - Date.parse(y.updatedAt))[0]?.sessionId;
    }
    if (sid && !taken.has(agentKey(s.provider, sid))) { s.sessionId = sid; taken.add(agentKey(s.provider, sid)); changed = true; }
  }
  return changed;
}

export type Decorated = AgentInfo & { rosterId?: string; assignmentId?: string; look?: Look };
/** Give assigned sessions their roster name and look; keep freelancers from borrowing a roster name. */
export function decorate(agents: AgentInfo[], roster: Roster): Decorated[] {
  const byKey = new Map<string, { a: RosterAgent; s: Assignment }>();
  for (const a of active(roster)) for (const s of live(a)) for (const k of assignmentKeys(s)) byKey.set(k, { a, s });
  const names = new Set(active(roster).map(a => a.name.toLowerCase()));
  return agents.map(x => {
    const m = byKey.get(x.id);
    if (m) {
      // an assigned session's first prompt is its persona prompt — show what it last said instead
      const title = x.title.startsWith(`You are ${m.a.name}`) ? (x.last || `${m.a.name}’s assignment`) : x.title;
      return { ...x, title, name: m.a.name, rosterId: m.a.id, assignmentId: m.s.id, look: m.a.look };
    }
    return names.has(x.name.toLowerCase()) ? { ...x, name: `${x.name} ${x.sessionId.slice(0, 3)}` } : x;
  });
}

/** The first prompt of an assignment: who the agent is, where it is, and what to do. */
export function personaPrompt(a: Pick<RosterAgent, 'name' | 'persona'>, buildingName: string, task?: string) {
  return [
    `You are ${a.name}, a named agent on my roster.${a.persona.trim() ? ` ${a.persona.trim()}` : ''}`,
    `You are now assigned to the "${buildingName}" project — the folder you are running in.`,
    task?.trim() || 'Introduce yourself in one sentence, say in one more what this project looks like to you, then wait for instructions.',
  ].join('\n\n');
}

/** The roster agent whose active assignment uses this session (provider + session id key), if any. */
export function ownerOf(roster: Roster, sessionKey: string): RosterAgent | undefined {
  return active(roster).find(a => live(a).some(s => assignmentKeys(s).includes(sessionKey)));
}

/* ---------- operations (each one locked read–modify–write) ---------- */
const now = () => new Date().toISOString();
/** Per-CLI default models from a form: '' clears one; anything else must be a safe model id. */
function modelDefaults(input: unknown, prev?: Partial<Record<PickProvider, string>>) {
  if (input === undefined) return prev;
  if (!input || typeof input !== 'object') throw new RosterError('models must be an object of CLI → model id.');
  const out: Partial<Record<PickProvider, string>> = { ...(prev || {}) };
  for (const p of PICK_PROVIDERS) {
    const v = (input as Record<string, unknown>)[p];
    if (v === undefined) continue;
    const t = String(v ?? '').trim();
    if (!t) delete out[p];
    else if (isModelId(t)) out[p] = t;
    else throw new RosterError(`“${t}” isn’t a valid model id.`);
  }
  return Object.keys(out).length ? out : undefined;
}
const clean = (s: unknown, max: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const provider = (p: unknown): Provider => (PROVIDERS.includes(p as Provider) ? p : 'claude') as Provider;
function find(r: Roster, id: string) { const a = active(r).find(x => x.id === id); if (!a) throw new RosterError('No such agent on the roster.', 404); return a; }
/** Set or clear who an agent reports to: an active agent, never itself or anyone below it. */
function setManager(r: Roster, a: RosterAgent, input: unknown) {
  const m = String(input ?? '').trim();
  if (!m) { delete a.reportsTo; return; }
  const boss = active(r).find(x => x.id === m);
  if (!boss) throw new RosterError('The lead must be an active agent on the roster.', 404);
  if (wouldCycle(r.agents, a.id, boss.id)) throw new RosterError(`${a.name} can’t report to ${boss.name}: that would make a loop.`, 409);
  a.reportsTo = boss.id;
}
function uniqueName(r: Roster, name: string, except?: string) {
  if (!name) throw new RosterError('Give the agent a name.');
  const dupe = active(r).find(a => a.id !== except && a.name.toLowerCase() === name.toLowerCase());
  if (dupe) throw new RosterError(`There is already a ${dupe.name} on the roster.`, 409);
}

type AgentInput = { name?: unknown; provider?: unknown; persona?: unknown; look?: unknown; specialty?: unknown; models?: unknown; role?: unknown; reportsTo?: unknown };
export const createAgent = (input: AgentInput) => withRoster(r => {
  const name = clean(input.name, 24); uniqueName(r, name);
  const look = Array.isArray(input.look) && input.look.length === 4 ? input.look as Look : LOOKS[r.agents.length % LOOKS.length];
  const a: RosterAgent = { id: randomUUID().slice(0, 8), name, provider: provider(input.provider), persona: clean(input.persona, 600), specialty: clean(input.specialty, 24), look, createdAt: now(), assignments: [] };
  const models = modelDefaults(input.models); if (models) a.models = models;
  const role = clean(input.role, 200); if (role) a.role = role;
  if (input.reportsTo !== undefined) setManager(r, a, input.reportsTo);
  r.agents.push(a);
  return a;
});

export const updateAgent = (id: string, input: AgentInput) => withRoster(r => {
  const a = find(r, id);
  if (input.name !== undefined) { const n = clean(input.name, 24); uniqueName(r, n, id); a.name = n; }
  if (input.provider !== undefined) a.provider = provider(input.provider);
  if (input.persona !== undefined) a.persona = clean(input.persona, 600);
  if (input.specialty !== undefined) a.specialty = clean(input.specialty, 24);
  if (input.models !== undefined) { const m = modelDefaults(input.models, a.models); if (m) a.models = m; else delete a.models; }
  if (Array.isArray(input.look) && input.look.length === 4) a.look = input.look as Look;
  if (input.role !== undefined) { const role = clean(input.role, 200); if (role) a.role = role; else delete a.role; }
  if (input.reportsTo !== undefined) setManager(r, a, input.reportsTo);
  return a;
});

/** Retire: the agent leaves the roster; its sessions keep running and show up as freelancers again. */
export const retireAgent = (id: string) => withRoster(r => {
  const a = find(r, id); a.retiredAt = now(); for (const s of live(a)) s.endedAt = a.retiredAt;
  // its reports move up to its own lead (or to you)
  for (const x of active(r)) if (x.reportsTo === a.id) { if (a.reportsTo) x.reportsTo = a.reportsTo; else delete x.reportsTo; }
  return a;
});

/** Reserve an assignment before its summon run starts (so two clicks can't double-assign). */
export const reserveAssignment = (agentId: string, buildingId: string, prov?: Provider) => withRoster(r => {
  const a = find(r, agentId);
  if (live(a).some(s => s.buildingId === buildingId)) throw new RosterError(`${a.name} already works there — message that assignment instead.`, 409);
  const s: Assignment = { id: randomUUID().slice(0, 8), buildingId, provider: prov ?? a.provider, origin: 'assigned', createdAt: now() };
  a.assignments.push(s);
  return { agent: { ...a }, assignment: { ...s } };
});
export const attachRun = (agentId: string, assignmentId: string, runId: string, sessionId?: string) => withRoster(r => {
  const s = find(r, agentId).assignments.find(x => x.id === assignmentId); if (s) { s.runId = runId; if (sessionId) s.sessionId = sessionId; }
});
/** Remember the session a CLI created for this assignment, so later runs on that CLI continue it. */
export const setAltSession = (agentId: string, assignmentId: string, prov: Provider, sessionId: string) => withRoster(r => {
  const s = find(r, agentId).assignments.find(x => x.id === assignmentId);
  if (!s) return;
  if (s.provider === prov) { if (!s.sessionId) s.sessionId = sessionId; return; }
  if (!s.alt?.[prov]) s.alt = { ...(s.alt || {}), [prov]: sessionId };
});
/** Switch an assignment's primary CLI, keeping prior sessions in `alt` so switching back resumes them. */
export const setAssignmentProvider = (agentId: string, assignmentId: string, next: unknown) => withRoster(r => {
  if (!PROVIDERS.includes(next as Provider)) throw new RosterError(`Unknown CLI “${String(next)}”.`);
  const prov = next as Provider;
  const s = find(r, agentId).assignments.find(x => x.id === assignmentId && !x.endedAt);
  if (!s) throw new RosterError('That assignment has already ended.', 404);
  if (s.provider === prov) return s;
  const alt: Partial<Record<Provider, string>> = { ...(s.alt || {}) };
  if (s.sessionId) alt[s.provider] = s.sessionId;
  const resumed = alt[prov];
  delete alt[prov];
  s.provider = prov;
  if (resumed) s.sessionId = resumed; else delete s.sessionId;
  delete s.runId;
  if (Object.keys(alt).length) s.alt = alt; else delete s.alt;
  return s;
});
export const dropAssignment = (agentId: string, assignmentId: string) => withRoster(r => {
  const a = find(r, agentId); a.assignments = a.assignments.filter(x => x.id !== assignmentId);
});
/** End an assignment: the session keeps its history and shows up as a freelancer again. */
export const endAssignment = (agentId: string, assignmentId: string) => withRoster(r => {
  const s = find(r, agentId).assignments.find(x => x.id === assignmentId && !x.endedAt);
  if (!s) throw new RosterError('That assignment has already ended.', 404);
  s.endedAt = now();
});

/** Adopt a discovered session: it becomes one of this agent's assignments, in the session's building. */
export const adoptSession = (agentId: string, session: AgentInfo) => withRoster(r => {
  const a = find(r, agentId);
  const owner = active(r).find(x => live(x).some(s => assignmentKeys(s).includes(session.id)));
  if (owner) throw new RosterError(`That session already belongs to ${owner.name}.`, 409);
  if (live(a).some(s => s.buildingId === session.buildingId)) throw new RosterError(`${a.name} already works in that project — one assignment per project.`, 409);
  const s: Assignment = { id: randomUUID().slice(0, 8), buildingId: session.buildingId, provider: session.kind, origin: 'adopted', sessionId: session.sessionId, createdAt: now() };
  a.assignments.push(s);
  return { agent: { ...a }, assignment: s };
});
