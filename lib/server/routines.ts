import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { claimRoutineRun, fullRunText, listRuns, patchRun, startRun, type Run, type RoutineRunInfo } from './runs';
import { readRoster, setAltSession } from './roster';
import { buildingFolder } from './buildings';
import { modelFields } from './modelpick';
import { agentKey, type Provider } from '../attribution';
import { normalizeRoutineProviders } from '../balance';
import { isModelId } from '../models';
import { isNetworkError, isQuotaError, localDate, nextRunAt, searchWindow, showTime } from '../routine';
import { header, readRoutines, routineDir, RoutineError, tzOf, withLedger, withRoutines, writeReport, type LedgerRun, type Routine } from './routine-store';
import { kindOf } from './kinds';
import type { ContextFile, FinishOk, Stage } from './kinds/types';

export * from './routine-store';

// A routine is a roster assignment's repeatable job, run by hand ("Run now"), on a schedule
// (scripts/routine-tick.sh, started daily by launchd) or by a team lead's dispatch (team.ts). Its
// `kind` (kinds/*.ts) says what inputs the run gets, what the prompt asks for, and what Agent Hub
// (not the agent) does with the answer. This file is what every kind shares: starting the run, the
// CLI fallback, the failure path, the report, ledger runs, and lastSuccessAt (moved only on success).

export type RunOptions = {
  provider?: Provider; model?: string; trigger?: 'manual' | 'schedule' | 'fallback' | 'dispatch'; attempt?: number; fallbackFrom?: string;
  /** a note for this run only, from the lead who dispatched it */
  input?: string;
  /** set when a team lead's plan started this run */
  dispatch?: RoutineRunInfo['dispatch'];
  /** a staged kind's later stage (the kind starts it) */
  stage?: Stage;
  /** continue this CLI conversation (a later stage continues its job's own) */
  sessionId?: string;
};

export async function runRoutine(id: string, o: RunOptions = {}): Promise<Run> {
  const rt = (await readRoutines()).routines.find(x => x.id === id);
  if (!rt) throw new RoutineError('No such routine.', 404);
  if (rt.paused) throw new RoutineError(`${rt.name} is paused. Turn it back on in the Roster Book first.`, 409);
  const kind = kindOf(rt);
  const runs = await listRuns();
  const busy = runs.find(r => r.routine?.id === id && r.id !== o.fallbackFrom && (r.status === 'running' || r.routine.processed === 'claimed'));
  if (busy) throw new RoutineError(`${rt.name} is already running (run ${busy.id}).`, 409);
  const roster = await readRoster();
  const agent = roster.agents.find(a => a.id === rt.agentId && !a.retiredAt);
  const asg = agent?.assignments.find(s => s.id === rt.assignmentId && !s.endedAt);
  if (!agent || !asg) throw new RoutineError('The routine’s roster assignment has ended or its agent retired.', 409);
  const prov = o.provider ?? rt.providers[0];
  // Antigravity runs research in plan mode (web search only, no files): only kinds whose prompt carries every input
  if (prov === 'antigravity' && !kind.inline) throw new RoutineError('Antigravity can’t run this read-only from the command line (its plan mode refuses to read files, its default mode runs shell commands). Pick Codex, Claude or Gemini.');
  if (!rt.providers.includes(prov)) throw new RoutineError(`${prov} isn’t one of this routine’s CLIs (${rt.providers.join(', ')}).`);
  const bd = buildingFolder(rt.buildingId);
  if (!bd?.folder) throw new RoutineError('The routine’s building has no folder on this Mac.');
  const sessionId = o.sessionId ?? (kind.freshSession ? undefined : prov === asg.provider ? asg.sessionId : asg.alt?.[prov]);
  const now = new Date(), tz = tzOf(rt), today = localDate(now, tz);
  const win = kind.window?.(rt) ?? { lookbackDays: 7, overlapHours: 0 };
  const window = searchWindow(rt.lastSuccessAt, now, { tz, ...win });
  const ctxId = `${today}-${randomUUID().slice(0, 6)}`;
  const contextDir = path.join(routineDir(id), 'runs', ctxId);
  await fsp.mkdir(contextDir, { recursive: true });
  const files: ContextFile[] = [];
  const write = async (name: string, data: string, about: string) => { await fsp.writeFile(path.join(contextDir, name), data); files.push({ name, about }); };
  const prep = await kind.prepare(rt, contextDir, write, files, o.stage);
  const brief = await fsp.readFile(path.join(routineDir(id), 'brief.md'), 'utf8').catch(() => '');
  if (!brief.trim()) throw new RoutineError(`The standing brief is missing (${path.join(routineDir(id), 'brief.md')}).`);
  const trigger = o.trigger ?? 'manual';
  let text = kind.prompt(rt, { agentName: agent.name, brief, runLabel: `${rt.name}, ${ctxId}`, trigger, window, tz, today, contextDir, files, extra: prep ? prep.extra : undefined, stage: o.stage });
  if (o.input?.trim()) text += `\n\n## Note for this run from ${o.dispatch?.byName ?? 'your lead'}\nFollow it within your standing brief's limits:\n${o.input.trim()}`;
  // Antigravity: the run's choice, else the routine's own model, else the agent's Antigravity default, else AGENT_HUB_AGY_MODEL
  const agyChoice = o.model || ('model' in rt ? rt.model : undefined);
  const m = prov === 'antigravity'
    ? await modelFields('antigravity', agyChoice, agent.models)
    : await modelFields(prov, o.model, agent.models);
  const run = await startRun({
    kind: sessionId ? 'message' : 'summon', agent: prov, buildingId: rt.buildingId, cwd: bd.folder, text, tools: 'research',
    ...(sessionId ? { sessionId, agentId: agentKey(prov, sessionId) } : {}),
    rosterAgentId: agent.id, assignmentId: asg.id,
    routine: { id, trigger, attempt: o.attempt ?? 1, contextDir, window, ...(o.input?.trim() ? { input: o.input.trim() } : {}), ...(o.dispatch ? { dispatch: o.dispatch } : {}), ...(o.stage ? { stage: o.stage } : {}) },
    ...m,
  });
  ensureWatcher();
  return run;
}

/* ---------- finishing a run ---------- */

/** Handle one finished routine run: the kind uses the answer, then the report, ledger and team inbox. */
async function processRun(r: Run): Promise<void> {
  const rt = (await readRoutines()).routines.find(x => x.id === r.routine!.id);
  if (!rt) { await patchRun(r.id, x => { x.routine!.processed = 'done'; x.routine!.note = 'Routine no longer exists.'; }); return; }
  const tz = tzOf(rt);
  const agentName = (await readRoster()).agents.find(a => a.id === rt.agentId)?.name ?? 'Agent';
  const ledgerRun = (outcome: LedgerRun['outcome'], counts: LedgerRun['counts'], note?: string, reportFile?: string): LedgerRun => ({
    runId: r.id, provider: r.agent, model: r.model, ranModel: r.ranModel, trigger: r.routine!.trigger, startedAt: r.startedAt, finishedAt: new Date().toISOString(),
    window: { from: r.routine!.window.from, to: r.routine!.window.to }, outcome, note, counts, reportFile,
  });

  // a fallback CLI's new session becomes part of the assignment, so the next run on that CLI continues it
  // (not for kinds that start every job in a new conversation)
  let fresh = false;
  try { fresh = !!kindOf(rt).freshSession; } catch { /* unknown kind: handled below */ }
  if (!fresh && r.kind === 'summon' && r.newSessionId && r.rosterAgentId && r.assignmentId) await setAltSession(r.rosterAgentId, r.assignmentId, r.agent, r.newSessionId).catch(() => {});

  const fail = async (note: string, markRunFailed: boolean) => {
    const counts = {};
    const file = await writeReport(rt, r, `${header(rt, r, tz)}\n\n**Run failed: nothing was saved, and the last successful run date was not moved.**\n\n${note}\n`);
    await withLedger(rt.id, l => { l.runs.push(ledgerRun('failed', counts, note, file)); });
    let fallbackRunId: string | undefined;
    // out of tokens on a scheduled or dispatched run: the same job on the next CLI in line
    if (r.routine!.trigger !== 'manual' && isQuotaError(note)) {
      const next = rt.providers[rt.providers.indexOf(r.agent) + 1];
      if (next) fallbackRunId = await runRoutine(rt.id, { provider: next, trigger: 'fallback', attempt: r.routine!.attempt + 1, fallbackFrom: r.id, input: r.routine!.input, dispatch: r.routine!.dispatch }).then(x => x.id).catch(() => undefined);
    }
    await patchRun(r.id, x => {
      if (markRunFailed) { x.status = 'failed'; x.result = note; }
      Object.assign(x.routine!, { processed: 'done', outcome: 'failed', reportFile: file, counts, note, summary: `Failed: ${note.slice(0, 160)}`, fallbackRunId });
    });
    // no network on a scheduled or dispatched run (a Mac just woken): the same CLI once more, a few minutes later
    let retryAt: string | undefined;
    if (!fallbackRunId && r.routine!.trigger !== 'manual' && isNetworkError(note) && r.routine!.attempt < 3) {
      const wait = Number(process.env.AGENT_HUB_NETWORK_RETRY_MS ?? 180e3);
      retryAt = new Date(Date.now() + wait).toISOString();
      await patchRun(r.id, x => { x.routine!.note = `${note} — retrying at ${retryAt}`; });
      setTimeout(() => {
        runRoutine(rt.id, { provider: r.agent, trigger: r.routine!.trigger === 'fallback' ? 'fallback' : r.routine!.trigger, attempt: r.routine!.attempt + 1, fallbackFrom: r.id, input: r.routine!.input, dispatch: r.routine!.dispatch })
          .then(x => patchRun(r.id, y => { y.routine!.fallbackRunId = x.id; }))
          .catch(() => teamHook(r.id));
      }, wait).unref?.();
    }
    // a run that handed over to a fallback or a retry isn't the task's end yet: that run reports instead
    if (!fallbackRunId && !retryAt) await teamHook(r.id);
  };

  if (r.status === 'failed') return fail(r.result || 'The CLI reported a failure with no message.', false);
  const text = await fullRunText(r);
  const res = await kindOf(rt).finish(rt, r, text, { agentName, tz, today: localDate(new Date(), tz) });
  if ('fail' in res) return fail(res.fail, true);
  const ok: FinishOk = res;
  const file = await writeReport(rt, r, `${header(rt, r, tz)}\n${ok.body}\n`);
  await withLedger(rt.id, l => { l.runs.push(ledgerRun(ok.outcome, ok.counts, ok.note, file)); });
  if (ok.outcome === 'success' && !ok.pending) await withRoutines(x => { const t = x.routines.find(y => y.id === rt.id); if (t) t.lastSuccessAt = r.routine!.window.to; });
  await patchRun(r.id, x => Object.assign(x.routine!, { processed: 'done', outcome: ok.outcome, reportFile: file, counts: ok.counts, note: ok.note, summary: ok.summary }));
  // a staged job's later run reports to the team; this one only handed over
  if (ok.pending) { ensureWatcher(); return; }
  await teamHook(r.id);
}

/** Tell the team layer a routine run is finished (inbox, the next task in a plan, a plan's own dispatch). */
async function teamHook(runId: string) {
  try { await (await import('./team')).routineFinished(runId); }
  catch (e) { console.error('[agent-hub] team hook failed', e); }
}

async function processSafely(r: Run) {
  try { await processRun(r); }
  catch (e) {
    console.error('[agent-hub] routine processing failed', e);
    await patchRun(r.id, x => Object.assign(x.routine!, { processed: 'done', outcome: 'failed', note: `Agent Hub couldn’t process the answer: ${(e as Error).message}`, summary: 'Failed: Agent Hub couldn’t process the answer' }));
    await teamHook(r.id);
  }
}

/** Process every finished, unprocessed routine run. Safe to call often and from several places. */
export async function finishRoutineRuns(): Promise<number> {
  const runs = await listRuns();
  const { routines } = await readRoutines();
  let n = 0;
  for (const r of runs) {
    if (!r.routine || r.status === 'running' || r.routine.processed) continue;
    const claimed = await claimRoutineRun(r.id);
    if (!claimed) continue;
    const rt = routines.find(x => x.id === r.routine!.id);
    let slow = false;
    try { slow = !!(rt && kindOf(rt).slow); } catch { /* unknown kind: processRun reports it */ }
    // a slow kind (driving a browser) finishes in the background; the claim keeps anyone else off it
    if (slow) void processSafely(claimed); else await processSafely(claimed);
    n++;
  }
  return n;
}

/** One watcher step: finish routine runs, team tasks and Scout jobs; stop the watcher when nothing is left. */
async function watchTick() {
  const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval> };
  try {
    await finishRoutineRuns();
    const team = await import('./team');
    await team.tickTeam();
    const scout = await import('./scout');
    await scout.tickScout();
    const left = (await listRuns()).some(r => r.routine && (r.status === 'running' || r.routine.processed !== 'done')) || await team.teamBusy() || await scout.scoutBusy();
    if (!left && g.__agentHubRoutineWatch) { clearInterval(g.__agentHubRoutineWatch); g.__agentHubRoutineWatch = undefined; }
  } catch (e) { console.error('[agent-hub] routine watcher', e); }
}

/**
 * While routine runs, team tasks or Scout jobs are in flight, check every 20 s; the server handles them even if
 * nobody has the page open. The interval calls the latest watchTick: `next dev` reloads this module, but an
 * interval started before a reload would otherwise keep running the old code (seen 2026-12-11: a job's
 * transcriptions waited because the old watcher didn't know about them).
 */
export function ensureWatcher() {
  const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval>; __agentHubWatchTick?: () => Promise<void> };
  g.__agentHubWatchTick = watchTick;
  if (g.__agentHubRoutineWatch) return;
  g.__agentHubRoutineWatch = setInterval(() => { void g.__agentHubWatchTick?.(); }, 20e3);
}

/** Update a routine's CLI priority/fallback list and/or Antigravity model override without touching its ledger or lastSuccessAt. */
export const updateRoutineConfig = (id: string, input: { providers?: unknown; model?: unknown }) => withRoutines(r => {
  const t = r.routines.find(x => x.id === id);
  if (!t) throw new RoutineError('No such routine.', 404);
  if (input.providers !== undefined) {
    const inline = !!kindOf(t).inline;
    const norm = normalizeRoutineProviders(input.providers, inline);
    if (!norm.ok) throw new RoutineError(norm.error, 400);
    t.providers = norm.providers;
  }
  if (input.model !== undefined) {
    const raw = input.model === null ? '' : String(input.model).trim();
    if (!raw) delete (t as { model?: string }).model;
    else if (isModelId(raw)) (t as { model?: string }).model = raw;
    else throw new RoutineError(`“${raw}” isn’t a valid model id.`, 400);
  }
  return t;
});

/** What the Roster Book shows for an assignment's routine. */
export async function routineSummaries() {
  const [{ routines }, runs] = await Promise.all([readRoutines(), listRuns()]);
  if (runs.some(r => r.routine && r.routine.processed !== 'done') || await (await import('./scout')).scoutBusy()) ensureWatcher();
  return routines.map((rt: Routine) => {
    const tz = tzOf(rt);
    const mine = runs.filter(r => r.routine?.id === rt.id);
    const last = mine[mine.length - 1];
    const lastReport = [...mine].reverse().find(r => r.routine?.reportFile);
    let inline = false;
    try { inline = !!kindOf(rt).inline; } catch { /* unknown kind */ }
    return {
      id: rt.id, name: rt.name, kind: rt.kind, agentId: rt.agentId, assignmentId: rt.assignmentId, providers: rt.providers, paused: !!rt.paused,
      inline, model: ('model' in rt && rt.model) ? rt.model : null,
      schedule: rt.schedule?.enabled ? `Daily ${rt.schedule.time} ${tz === 'America/New_York' ? 'ET' : tz}` : 'Not scheduled',
      nextRun: rt.schedule?.enabled && !rt.paused ? showTime(nextRunAt(rt.schedule.time, tz, new Date()), tz) : null,
      lastSuccess: rt.lastSuccessAt ? showTime(rt.lastSuccessAt, tz) : null,
      last: last ? { id: last.id, status: last.status, provider: last.agent, outcome: last.routine?.outcome ?? null, counts: last.routine?.counts ?? null, summary: last.routine?.summary ?? null, note: last.routine?.note ?? null, startedAt: last.startedAt } : null,
      reportRunId: lastReport?.id ?? null,
    };
  });
}

/** The report of one run (markdown), for the Roster Book's "Report" button. */
export async function reportFor(runId: string): Promise<string | null> {
  const r = (await listRuns()).find(x => x.id === runId);
  if (!r?.routine?.reportFile) return null;
  return fsp.readFile(r.routine.reportFile, 'utf8').catch(() => null);
}
