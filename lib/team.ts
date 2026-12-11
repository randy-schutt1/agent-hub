// Pure team logic: who reports to whom, and checking a lead's dispatch (the JSON block a planning run
// or a lead's reply ends with) before Agent Hub starts anything. No I/O; tested in tests/team.test.ts.
// The model only plans. Code decides what is allowed to run.

export type TeamAgent = { id: string; name: string; role?: string; specialty?: string; reportsTo?: string; retiredAt?: string };
export type TeamRoutine = { id: string; name: string; agentId: string; kind: string; paused?: boolean };

export const MAX_TASKS = 8;
export const MAX_MESSAGE = 2000;

const activeOnly = <T extends TeamAgent>(agents: T[]) => agents.filter(a => !a.retiredAt);

/** Everyone below `rootId` (reports, their reports, …), not `rootId` itself. */
export function subtree<T extends TeamAgent>(agents: T[], rootId: string): T[] {
  const live = activeOnly(agents), out: T[] = [], seen = new Set([rootId]);
  for (let frontier = [rootId]; frontier.length;) {
    const next: string[] = [];
    for (const a of live) if (a.reportsTo && frontier.includes(a.reportsTo) && !seen.has(a.id)) { seen.add(a.id); out.push(a); next.push(a.id); }
    frontier = next;
  }
  return out;
}

/** Would making `managerId` the manager of `id` create a loop (or point at itself)? */
export function wouldCycle(agents: TeamAgent[], id: string, managerId: string): boolean {
  if (id === managerId) return true;
  const byId = new Map(agents.map(a => [a.id, a]));
  for (let cur: string | undefined = managerId, n = 0; cur && n < 100; cur = byId.get(cur)?.reportsTo, n++) if (cur === id) return true;
  return false;
}

/** The chain above an agent, nearest first. */
export function managers(agents: TeamAgent[], id: string): TeamAgent[] {
  const byId = new Map(agents.map(a => [a.id, a])), out: TeamAgent[] = [];
  for (let cur = byId.get(id)?.reportsTo, n = 0; cur && n < 100; cur = byId.get(cur)?.reportsTo, n++) { const m = byId.get(cur); if (!m || m.retiredAt) break; out.push(m); }
  return out;
}

export type TaskIn = { agent: string; routine?: string; message?: string; note?: string; after?: number };
export type Dispatch = { brief: string; tasks: TaskIn[] };

/** Read a dispatch object: { brief, tasks: [{ agent, routine | message, note?, after? }] }. */
export function parseDispatch(v: unknown): { dispatch: Dispatch; problems: string[] } | { error: string } {
  if (!v || typeof v !== 'object' || !Array.isArray((v as { tasks?: unknown }).tasks)) return { error: 'The JSON block has no "tasks" list.' };
  const o = v as { brief?: unknown; tasks: unknown[] };
  const problems: string[] = [], tasks: TaskIn[] = [];
  o.tasks.forEach((t, i) => {
    if (!t || typeof t !== 'object') { problems.push(`Task ${i} isn’t an object.`); tasks.push({ agent: '' }); return; }
    const x = t as Record<string, unknown>;
    const str = (k: string) => (typeof x[k] === 'string' && (x[k] as string).trim() ? (x[k] as string).trim() : undefined);
    const after = typeof x.after === 'number' && Number.isInteger(x.after) ? x.after : undefined;
    tasks.push({ agent: str('agent') ?? '', routine: str('routine'), message: str('message'), note: str('note'), after });
  });
  return { dispatch: { brief: typeof o.brief === 'string' ? o.brief.trim().slice(0, 4000) : '', tasks }, problems };
}

export type Checked =
  | { ok: true; i: number; task: TaskIn; agentId: string; agentName: string; routineId?: string; routineName?: string }
  | { ok: false; i: number; task: TaskIn; reason: string };

/**
 * Which tasks may run. A task is refused when: it names nobody in the sender's team (reports and theirs,
 * never the sender itself), it has neither or both of routine/message, the routine isn't that agent's
 * or is paused, the message is too long, the same routine is asked for twice, it waits on a task that
 * isn't earlier in the list or was itself refused, or it is past the task limit.
 */
export function checkTasks(tasks: TaskIn[], ctx: { senderId: string; agents: TeamAgent[]; routines: TeamRoutine[]; maxTasks?: number }): Checked[] {
  const team = subtree(ctx.agents, ctx.senderId);
  const max = Math.min(ctx.maxTasks ?? MAX_TASKS, MAX_TASKS);
  const out: Checked[] = [], usedRoutines = new Set<string>();
  const match = (s: string) => team.find(a => a.id === s || a.name.toLowerCase() === s.toLowerCase());
  tasks.forEach((task, i) => {
    const no = (reason: string) => out.push({ ok: false, i, task, reason });
    if (i >= max) return no(`Over the limit of ${max} tasks per plan.`);
    const a = match(task.agent);
    if (!a) return no(`“${task.agent || '(nobody)'}” isn’t on your team.`);
    if (!!task.routine === !!task.message) return no('A task needs exactly one of "routine" or "message".');
    if (task.after !== undefined) {
      if (task.after < 0 || task.after >= i) return no(`"after": ${task.after} must point at an earlier task.`);
      const dep = out[task.after];
      if (!dep?.ok) return no(`It waits on task ${task.after}, which was refused.`);
    }
    if (task.message) {
      if (task.message.length > MAX_MESSAGE) return no(`The message is over ${MAX_MESSAGE} characters.`);
      return out.push({ ok: true, i, task, agentId: a.id, agentName: a.name });
    }
    const rt = ctx.routines.find(r => r.agentId === a.id && (r.id === task.routine || r.name.toLowerCase() === task.routine!.toLowerCase()));
    if (!rt) return no(`${a.name} has no routine “${task.routine}”.`);
    if (rt.paused) return no(`${a.name}’s “${rt.name}” is paused.`);
    if (usedRoutines.has(rt.id)) return no(`“${rt.name}” is already in this plan.`);
    usedRoutines.add(rt.id);
    out.push({ ok: true, i, task, agentId: a.id, agentName: a.name, routineId: rt.id, routineName: rt.name });
  });
  return out;
}

/** What a lead is told about its team and how to hand out work (planning runs and messages to a lead). */
export function teamContract(sender: TeamAgent, agents: TeamAgent[], routines: TeamRoutine[], maxTasks = MAX_TASKS) {
  const team = subtree(agents, sender.id);
  const byId = new Map(agents.map(a => [a.id, a]));
  const rows = team.map(a => {
    const rs = routines.filter(r => r.agentId === a.id);
    return `- ${a.name} (reports to ${byId.get(a.reportsTo!)?.name ?? '?'}): ${a.role || a.specialty || 'no role set'}. Routines: ${rs.length ? rs.map(r => `"${r.id}" (${r.name}${r.paused ? ', paused' : ''})`).join(', ') : 'none'}.`;
  });
  return `## Your team
${rows.join('\n') || '- (nobody reports to you yet)'}

## Handing out work
To have Agent Hub start work, end your answer with one fenced \`\`\`json block:
\`\`\`
{"brief":"one or two sentences: what today is for","tasks":[{"agent":"Name","routine":"routine-id","note":"optional note for that run"},{"agent":"Name","message":"what to do","after":0}]}
\`\`\`
- Each task is either a "routine" (one of the ids above) or a "message" to that agent (up to ${MAX_MESSAGE} characters), never both.
- "after": N holds a task until task N (0-based, earlier in the list) finishes well; if task N fails, the waiting task is dropped.
- At most ${Math.min(maxTasks, MAX_TASKS)} tasks. Only people on your team. A paused routine can't be started.
- Agent Hub checks every task and starts only what passes; refused tasks are listed back to you. No JSON block (or "tasks": []) means nothing is started.`;
}
