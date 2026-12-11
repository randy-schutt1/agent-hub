import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readJson, storeDir, withJson } from './store';
import { fullRunText, listRuns, patchRun, startRun } from './runs';
import { ownerOf, readRoster, type RosterAgent } from './roster';
import { buildingFolder } from './buildings';
import { modelFields } from './modelpick';
import { agentKey } from '../attribution';
import { lastJsonBlock } from '../leads';
import { localDate, showTime } from '../routine';
import { checkTasks, MAX_TASKS, parseDispatch, subtree, teamContract, type TaskIn, type TeamRoutine } from '../team';

// Team work: a lead (Rashid, then Fahd …) hands tasks to the agents below it. Two ways in:
//  - a planning routine (kind "orchestrator-plan") ends with a dispatch JSON block;
//  - a message to a lead (expectsDispatch) whose reply ends with one.
// Either way the model only proposes. checkTasks (lib/team.ts) decides what may run, and this file
// starts it: routines through runRoutine, messages as a message run to that agent's session.
// Files, under <store>/team/: plans.json (every plan and each task's state), inbox.jsonl (one line per
// finished task or routine run), digests/<date>.md (rebuilt from the inbox, no model involved).

export type TaskState = 'waiting' | 'started' | 'done' | 'failed' | 'dropped' | 'refused';
export type PlanTask = TaskIn & { i: number; agentId?: string; agentName?: string; routineId?: string; routineName?: string; state: TaskState; runId?: string; reason?: string; summary?: string; startedAt?: string; endedAt?: string };
export type Plan = { id: string; by: string; byName: string; sourceRunId: string; source: 'routine' | 'message'; createdAt: string; brief: string; tasks: PlanTask[] };
type Plans = { version: 1; plans: Plan[] };
export type InboxEntry = { at: string; agentId: string; agentName: string; routineId?: string; routineName?: string; planId?: string; task?: number; runId: string; status: 'done' | 'failed'; summary: string; reportFile?: string };

const TZ = 'America/New_York';
const teamDir = () => path.join(storeDir(), 'team');
const KEEP_PLANS = 60;
const PLANS = { name: 'team/plans', empty: (): Plans => ({ version: 1, plans: [] }), valid: (v: unknown): v is Plans => !!v && Array.isArray((v as Plans).plans),
  beforeSave: (p: Plans) => ({ ...p, plans: p.plans.slice(-KEEP_PLANS) }) };
export const readPlans = () => readJson(PLANS);
async function withPlans<T>(fn: (p: Plans) => T | Promise<T>) { await fsp.mkdir(teamDir(), { recursive: true }); return withJson(PLANS, fn); }

export async function teamRoutines(): Promise<TeamRoutine[]> {
  const { readRoutines } = await import('./routine-store');
  return (await readRoutines()).routines.map(r => ({ id: r.id, name: r.name, agentId: r.agentId, kind: r.kind, paused: r.paused }));
}

/* ---------- inbox + digest ---------- */

export async function readInbox(since?: string): Promise<InboxEntry[]> {
  const raw = await fsp.readFile(path.join(teamDir(), 'inbox.jsonl'), 'utf8').catch(() => '');
  const all = raw.split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as InboxEntry]; } catch { return []; } });
  return since ? all.filter(e => e.at > since) : all;
}

async function toInbox(e: InboxEntry) {
  await fsp.mkdir(teamDir(), { recursive: true });
  await fsp.appendFile(path.join(teamDir(), 'inbox.jsonl'), JSON.stringify(e) + '\n');
  await writeDigest(localDate(new Date(e.at), TZ)).catch(err => console.error('[agent-hub] digest', err));
}

/** A day's digest: that day's plans and every finished task and routine run, from the inbox (plain code, no model). */
export async function writeDigest(date: string) {
  const entries = (await readInbox()).filter(e => localDate(new Date(e.at), TZ) === date);
  const plans = (await readPlans()).plans.filter(p => localDate(new Date(p.createdAt), TZ) === date);
  const lines = [`# Team digest, ${date}`, ''];
  for (const p of plans) {
    lines.push(`## ${p.byName}’s plan (${showTime(p.createdAt, TZ)})`, p.brief ? `> ${p.brief}` : '',
      ...p.tasks.map(t => `- ${t.i}. ${t.agentName ?? t.agent}: ${t.routineName ?? (t.message ? 'message' : '?')} — **${t.state}**${t.reason ? ` (${t.reason})` : ''}${t.summary ? `: ${t.summary}` : ''}`), '');
  }
  lines.push('## Finished');
  lines.push(...(entries.length ? entries.map(e => `- ${showTime(e.at, TZ)} · **${e.agentName}**${e.routineName ? ` · ${e.routineName}` : ''} · ${e.status}: ${e.summary}`) : ['- Nothing yet.']));
  await fsp.mkdir(path.join(teamDir(), 'digests'), { recursive: true });
  const file = path.join(teamDir(), 'digests', `${date}.md`);
  await fsp.writeFile(file, lines.filter(x => x !== '').join('\n') + '\n');
  return file;
}

/* ---------- dispatch ---------- */

/**
 * Check a lead's dispatch block and start what passes. Tasks with "after" wait for that task to
 * finish well. Returns the saved plan (refused tasks included, with the reason).
 */
export async function dispatch(senderId: string, json: unknown, source: { runId: string; kind: 'routine' | 'message'; maxTasks?: number }): Promise<Plan | { error: string }> {
  const parsed = parseDispatch(json);
  if ('error' in parsed) return parsed;
  const roster = await readRoster();
  const sender = roster.agents.find(a => a.id === senderId && !a.retiredAt);
  if (!sender) return { error: 'The lead who sent this plan is no longer on the roster.' };
  const checked = checkTasks(parsed.dispatch.tasks, { senderId, agents: roster.agents, routines: await teamRoutines(), maxTasks: source.maxTasks ?? MAX_TASKS });
  const plan: Plan = {
    id: randomUUID().slice(0, 8), by: sender.id, byName: sender.name, sourceRunId: source.runId, source: source.kind,
    createdAt: new Date().toISOString(), brief: parsed.dispatch.brief,
    tasks: checked.map(c => c.ok
      ? { ...c.task, i: c.i, agentId: c.agentId, agentName: c.agentName, routineId: c.routineId, routineName: c.routineName, state: 'waiting' as const }
      : { ...c.task, i: c.i, state: 'refused' as const, reason: c.reason }),
  };
  await withPlans(p => { p.plans.push(plan); });
  await advance(plan.id);
  (await import('./routines')).ensureWatcher();
  return (await readPlans()).plans.find(p => p.id === plan.id) ?? plan;
}

/** Start every waiting task whose wait is over; drop those whose task didn't finish well. */
async function advance(planId: string) {
  for (let n = 0; n < MAX_TASKS * 2 + 2; n++) {
    const plan = (await readPlans()).plans.find(p => p.id === planId);
    if (!plan) return;
    const doomed = plan.tasks.find(t => t.state === 'waiting' && t.after !== undefined && ['failed', 'dropped', 'refused'].includes(plan.tasks[t.after]?.state));
    if (doomed) { await setTask(planId, doomed.i, { state: 'dropped', reason: `Task ${doomed.after} didn’t finish well.`, endedAt: new Date().toISOString() }); continue; }
    const ready = plan.tasks.find(t => t.state === 'waiting' && (t.after === undefined || plan.tasks[t.after]?.state === 'done'));
    if (!ready) return;
    // mark it started before anything runs, so a second advance can't start it again
    const claimed = await withPlans(p => { const t = p.plans.find(x => x.id === planId)?.tasks[ready.i]; if (!t || t.state !== 'waiting') return false; t.state = 'started'; t.startedAt = new Date().toISOString(); return true; });
    if (!claimed) continue;
    try {
      const runId = ready.routineId ? await startRoutineTask(plan, ready) : await startMessageTask(plan, ready);
      await setTask(planId, ready.i, { runId });
    } catch (e) {
      await setTask(planId, ready.i, { state: 'failed', reason: (e as Error).message, endedAt: new Date().toISOString() });
    }
  }
}

const setTask = (planId: string, i: number, patch: Partial<PlanTask>) => withPlans(p => { const t = p.plans.find(x => x.id === planId)?.tasks[i]; if (t) Object.assign(t, patch); });

async function startRoutineTask(plan: Plan, t: PlanTask) {
  const { runRoutine } = await import('./routines');
  const run = await runRoutine(t.routineId!, { trigger: 'dispatch', input: t.note, dispatch: { planId: plan.id, task: t.i, by: plan.by, byName: plan.byName } });
  return run.id;
}

/** A message task goes to the agent's assignment in the lead's own building, else its first live one. */
async function startMessageTask(plan: Plan, t: PlanTask) {
  const roster = await readRoster();
  const a = roster.agents.find(x => x.id === t.agentId && !x.retiredAt);
  const lead = roster.agents.find(x => x.id === plan.by);
  if (!a) throw new Error('That agent is no longer on the roster.');
  const live = a.assignments.filter(s => !s.endedAt && s.sessionId);
  const leadBuildings = new Set((lead?.assignments ?? []).filter(s => !s.endedAt).map(s => s.buildingId));
  const asg = live.find(s => leadBuildings.has(s.buildingId)) ?? live[0];
  if (!asg) throw new Error(`${a.name} has no assignment with a session to message.`);
  const bd = buildingFolder(asg.buildingId);
  if (!bd?.folder) throw new Error(`${a.name}’s building has no folder on this Mac.`);
  const extras = await leadMessageExtras(a);
  const text = `Message from ${plan.byName} (your lead), via Agent Hub:\n\n${t.message}${extras.footer}`;
  const m = asg.provider === 'antigravity' ? {} : await modelFields(asg.provider, undefined, a.models);
  const run = await startRun({ kind: 'message', agent: asg.provider, buildingId: asg.buildingId, cwd: bd.folder, sessionId: asg.sessionId, agentId: agentKey(asg.provider, asg.sessionId!),
    text, rosterAgentId: a.id, assignmentId: asg.id, ...m, ...(extras.expectsDispatch ? { expectsDispatch: true } : {}) });
  if (run.status === 'failed') throw new Error(run.result || 'The message run didn’t start.');
  return run.id;
}

/* ---------- finishing ---------- */

/** Called by the routine engine once a routine run is fully handled (report written). */
export async function routineFinished(runId: string) {
  const r = (await listRuns()).find(x => x.id === runId);
  if (!r?.routine) return;
  const { readRoutines } = await import('./routine-store');
  const rt = (await readRoutines()).routines.find(x => x.id === r.routine!.id);
  const agentName = (await readRoster()).agents.find(a => a.id === rt?.agentId)?.name ?? 'Agent';
  const ok = r.routine.outcome === 'success' || r.routine.outcome === 'held';
  const d = r.routine.dispatch;
  // the task's state first, so the digest the inbox line rebuilds shows it finished
  if (d) await setTask(d.planId, d.task, { state: ok ? 'done' : 'failed', runId, summary: r.routine.summary, endedAt: new Date().toISOString(), ...(ok ? {} : { reason: r.routine.note?.slice(0, 300) }) });
  await toInbox({ at: new Date().toISOString(), agentId: rt?.agentId ?? '', agentName, routineId: rt?.id, routineName: rt?.name, planId: d?.planId, task: d?.task, runId,
    status: ok ? 'done' : 'failed', summary: r.routine.summary ?? (ok ? 'Finished.' : r.routine.note ?? 'Failed.'), reportFile: r.routine.reportFile });
  if (d) await advance(d.planId);
}

/**
 * Called by the watcher: finish message tasks whose run ended, and start what a lead's reply to a
 * message handed out. Each lead reply is looked at once (teamChecked).
 */
export async function tickTeam() {
  const runs = await listRuns();
  // 1) message tasks that ended
  for (const p of (await readPlans()).plans) for (const t of p.tasks) {
    if (t.state !== 'started' || t.routineId || !t.runId) continue;
    const r = runs.find(x => x.id === t.runId);
    if (!r || r.status === 'running') continue;
    const ok = r.status === 'done';
    const summary = (r.result || '').replace(/```json[\s\S]*?```/g, '').replace(/\s+/g, ' ').trim().slice(0, 200) || (ok ? 'Replied.' : 'Failed.');
    await setTask(p.id, t.i, { state: ok ? 'done' : 'failed', summary, endedAt: new Date().toISOString(), ...(ok ? {} : { reason: r.result?.slice(0, 300) }) });
    await toInbox({ at: new Date().toISOString(), agentId: t.agentId ?? '', agentName: t.agentName ?? t.agent, planId: p.id, task: t.i, runId: r.id, status: ok ? 'done' : 'failed', summary });
    await advance(p.id);
  }
  // 2) a lead's reply that hands out work
  for (const r of runs) {
    if (!r.expectsDispatch || r.teamChecked || r.status === 'running') continue;
    await patchRun(r.id, x => { x.teamChecked = true; });
    if (r.status !== 'done') continue;
    const roster = await readRoster();
    const lead = (r.rosterAgentId ? roster.agents.find(a => a.id === r.rosterAgentId) : undefined) ?? (r.agentId ? ownerOf(roster, r.agentId) : undefined);
    if (!lead) continue;
    const block = lastJsonBlock(await fullRunText(r));
    if ('error' in block || !Array.isArray((block.json as { tasks?: unknown }).tasks)) continue;
    await dispatch(lead.id, block.json, { runId: r.id, kind: 'message' });
  }
}

/** Anything still in flight that the watcher must keep checking. */
export async function teamBusy() {
  const [plans, runs] = await Promise.all([readPlans(), listRuns()]);
  return plans.plans.some(p => p.tasks.some(t => t.state === 'waiting' || t.state === 'started')) || runs.some(r => r.expectsDispatch && !r.teamChecked);
}

/** A message to someone who leads anyone gets the team contract appended, and its reply may hand out work. */
export async function leadMessageExtras(lead: RosterAgent | undefined): Promise<{ footer: string; expectsDispatch: boolean }> {
  if (!lead) return { footer: '', expectsDispatch: false };
  const roster = await readRoster();
  if (!subtree(roster.agents, lead.id).length) return { footer: '', expectsDispatch: false };
  return { footer: '\n\n' + teamContract(lead, roster.agents, await teamRoutines()), expectsDispatch: true };
}

/** What the game and the Team view show: who leads whom, today's numbers, plans, inbox and Zayd's list. */
export async function teamOverview() {
  const today = localDate(new Date(), TZ);
  const isToday = (at?: string) => !!at && localDate(new Date(at), TZ) === today;
  const { readRoutines } = await import('./routine-store');
  const { readShortlist } = await import('./shortlist');
  const { readApplied } = await import('./applied');
  const [roster, plans, inbox, runs, { routines }, shortlist, applied] = await Promise.all([readRoster(), readPlans(), readInbox(), listRuns(), readRoutines(), readShortlist(), readApplied()]);
  const replies = applied.items.filter(i => i.followUp.needsYou);
  const live = roster.agents.filter(a => !a.retiredAt);
  const name = (id?: string) => live.find(a => a.id === id)?.name ?? null;
  const done = runs.filter(r => r.routine?.processed === 'done' && isToday(r.startedAt));
  const sum = (kind: string, key: string) => done.filter(r => routines.find(x => x.id === r.routine!.id)?.kind === kind).reduce((n, r) => n + (r.routine!.counts?.[key] ?? 0), 0);
  const lastSummary = (agentId: string) => {
    const mine = new Set(routines.filter(x => x.agentId === agentId).map(x => x.id));
    const r = [...runs].reverse().find(x => x.routine && mine.has(x.routine.id));
    return r ? (r.status === 'running' ? `${routines.find(x => x.id === r.routine!.id)?.name ?? 'Routine'} · running` : `${routines.find(x => x.id === r.routine!.id)?.name ?? 'Routine'} · ${r.routine!.summary ?? r.routine!.outcome ?? r.status}`) : null;
  };
  const todays = plans.plans.filter(p => isToday(p.createdAt));
  const summaries = await (await import('./routines')).routineSummaries();
  return {
    today,
    members: live.filter(a => a.reportsTo || live.some(x => x.reportsTo === a.id)).map(a => ({
      id: a.id, name: a.name, role: a.role ?? a.specialty ?? '', reportsTo: name(a.reportsTo), reportsToId: a.reportsTo ?? null,
      reports: live.filter(x => x.reportsTo === a.id).map(x => x.name), last: lastSummary(a.id), look: a.look,
      sessionAgentId: (() => { const s = a.assignments.find(x => !x.endedAt && x.sessionId); return s ? agentKey(s.provider, s.sessionId!) : null; })(),
      routines: summaries.filter(r => r.agentId === a.id),
    })),
    tiles: { found: sum('jobpilot-leads', 'added'), applied: sum('jobpilot-apply', 'submitted'), needsYou: shortlist.items.filter(i => i.state === 'needs-you').length + replies.length, drafts: sum('outreach-drafts', 'drafts') + sum('application-followup', 'drafts') },
    replies: replies.map(i => ({ applicationId: i.applicationId, company: i.company, title: i.title, signal: i.followUp.signal ?? 'other', evidence: i.followUp.evidence ?? '', action: i.followUp.needsYou! })),
    plan: todays[todays.length - 1] ?? null,
    inbox: inbox.filter(e => isToday(e.at)),
    shortlist: shortlist.items.filter(i => isToday(i.updatedAt) || i.state === 'open' || i.state === 'ready' || i.state === 'needs-you'),
    caps: routines.filter(x => x.kind === 'jobpilot-apply').map(x => ({ id: x.id, agentId: x.agentId, cap: (x as { dailySubmitCap: number }).dailySubmitCap, submit: (x as { submit: boolean }).submit,
      submittedToday: shortlist.items.filter(i => i.state === 'submitted' && isToday(i.updatedAt)).length })),
  };
}
