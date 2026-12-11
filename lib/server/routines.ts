import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { readJson, storeDir, withJson } from './store';
import { claimRoutineRun, fullRunText, listRuns, patchRun, startRun, type Run } from './runs';
import { readRoster, setAltSession } from './roster';
import { buildingFolder } from './buildings';
import { modelFields } from './modelpick';
import { createLead, jobDescription, readBack, recordUrl, snapshot } from './jobpilot';
import { agentKey, type Provider } from '../attribution';
import { classify, lastJsonBlock, leadNotes, normEmployer, parseLeads, remoteType, type Lead, type Outcome } from '../leads';
import { isQuotaError, localDate, nextRunAt, routinePrompt, searchWindow, showTime } from '../routine';

// A routine is a roster assignment's repeatable job, run by hand ("Run now") or on a schedule
// (scripts/routine-tick.sh, started daily by launchd). Today there is one kind, `jobpilot-leads`
// (Nura): each run gets the standing brief (brief.md, loaded fresh), a read-only snapshot of
// JobPilot and the run ledger, searches the web, and answers with a report plus a JSON lead list.
// Agent Hub then (not the agent) saves new leads to JobPilot create-only, reads them back, writes
// the report file and the ledger. A failed run never moves lastSuccessAt.
//
// Files, under <store>/routines/<id>/: brief.md, ledger.json, reports/<date>-<runId>.md,
// runs/<runId>/ (that run's read-only inputs).

export type Routine = {
  id: string; name: string; kind: 'jobpilot-leads';
  agentId: string; assignmentId: string; buildingId: string;
  /** CLIs in fallback order; the first is the assignment's own */
  providers: Provider[];
  schedule?: { time: string; tz: string; enabled: boolean };
  resumePath?: string;
  benchmarks: { label: string; applicationId?: string; summary: string }[];
  maxLeads: number; lookbackDays: number; overlapHours: number; payTarget: number; payTargetHourly?: number;
  source: string;
  lastSuccessAt?: string; createdAt: string;
};
type Routines = { version: 1; routines: Routine[] };
const SPEC = { name: 'routines', empty: (): Routines => ({ version: 1, routines: [] }), valid: (v: unknown): v is Routines => !!v && Array.isArray((v as Routines).routines) };
export const readRoutines = () => readJson(SPEC);
export const withRoutines = <T,>(fn: (r: Routines) => T | Promise<T>) => withJson(SPEC, fn);

export type LedgerRun = {
  runId: string; provider: Provider; model?: string; ranModel?: string; trigger: string; startedAt: string; finishedAt: string;
  window: { from: string; to: string }; outcome: 'success' | 'held' | 'failed'; note?: string;
  counts: { added: number; skipped: number; held: number }; reportFile?: string;
};
export type LedgerLead = {
  key: string; employer: string; title: string; url: string; reqId?: string | null; postedDate: string; firstSeen: string; runId: string;
  outcome: 'added' | 'skipped' | 'held'; reason?: string; recordId?: string; retry?: boolean; lead?: Lead;
};
type Ledger = { version: 1; runs: LedgerRun[]; leads: LedgerLead[] };

export const routineDir = (id: string) => path.join(storeDir(), 'routines', id);
const ledgerSpec = (id: string) => ({ name: `routines/${id}/ledger`, empty: (): Ledger => ({ version: 1, runs: [], leads: [] }), valid: (v: unknown): v is Ledger => !!v && Array.isArray((v as Ledger).runs) });
export const readLedger = (id: string) => readJson(ledgerSpec(id));
async function withLedger<T>(id: string, fn: (l: Ledger) => T | Promise<T>) { await fsp.mkdir(routineDir(id), { recursive: true }); return withJson(ledgerSpec(id), fn); }

export class RoutineError extends Error { status = 400; constructor(m: string, s = 400) { super(m); this.status = s; } }
const sh = promisify(execFile);
const leadKey = (l: Pick<Lead, 'employer' | 'title' | 'url' | 'reqId'>) => `${normEmployer(l.employer)}|${(l.reqId || '').toLowerCase()}|${l.url.toLowerCase()}`;

/** Create or update a routine (setup script / API). Keeps lastSuccessAt; never duplicates an id. */
export const upsertRoutine = (input: Omit<Routine, 'createdAt' | 'lastSuccessAt'> & { brief?: string }) => withRoutines(async r => {
  const { brief, ...rest } = input;
  delete (rest as Partial<Routine>).lastSuccessAt; // only a successful run moves it
  const i = r.routines.findIndex(x => x.id === rest.id);
  const next: Routine = i >= 0 ? { ...r.routines[i], ...rest } : { ...rest, createdAt: new Date().toISOString() };
  if (i >= 0) r.routines[i] = next; else r.routines.push(next);
  await fsp.mkdir(routineDir(next.id), { recursive: true });
  if (brief !== undefined) await fsp.writeFile(path.join(routineDir(next.id), 'brief.md'), brief);
  return next;
});

/* ---------- starting a run ---------- */

async function prepareContext(rt: Routine, dir: string) {
  await fsp.mkdir(dir, { recursive: true });
  const files: { name: string; about: string }[] = [];
  const write = async (name: string, data: string, about: string) => { await fsp.writeFile(path.join(dir, name), data); files.push({ name, about }); };
  try {
    const snap = await snapshot();
    const rows = snap.records.map(e => [e.company, e.title, e.status, e.url || '', e.dateFound || '', e.source || '', (e.notes || '').match(/req(?:uisition)?\s*(?:id|#)\s*[:#]?\s*\S+/i)?.[0] || ''].join('\t'));
    await write('jobpilot-records.tsv', ['employer\ttitle\tstatus\turl\tdate_found\tsource\treq_id', ...rows].join('\n'),
      `every job JobPilot tracks (${snap.records.length} records, any status; Applied and later mean Randy applied). Snapshot ${new Date().toISOString()}.`);
  } catch (e) {
    await write('jobpilot-records.tsv', '', `EMPTY: JobPilot could not be read (${(e as Error).message}). Hold every lead for review.`);
  }
  const ledger = await readLedger(rt.id);
  await write('ledger.json', JSON.stringify({ lastSuccessAt: rt.lastSuccessAt ?? null, runs: ledger.runs.slice(-30), leads: ledger.leads.map(x => ({ ...x, lead: undefined })) }, null, 1),
    'your prior runs and every lead you reported before (outcome, JobPilot record id). Use it for duplicates and the last successful search date.');
  const reports = path.join(routineDir(rt.id), 'reports');
  files.push({ name: reports, about: 'folder of your earlier reports (markdown), newest last by name' });
  if (rt.resumePath) {
    const txt = await sh('pdftotext', ['-layout', rt.resumePath, '-'], { maxBuffer: 4e6 }).then(r => r.stdout).catch(() => '');
    if (txt.trim()) await write('resume.txt', txt, `Randy's approved résumé (text of ${path.basename(rt.resumePath)})`);
    else files.push({ name: 'resume.txt', about: `MISSING: could not read ${rt.resumePath}; use the verified experience in the brief and flag gaps` });
  }
  for (const b of rt.benchmarks) {
    const jd = b.applicationId ? await jobDescription(b.applicationId).catch(() => null) : null;
    const name = `benchmark-${b.label.split(/\s/)[0].toLowerCase().replace(/[^a-z]/g, '')}.txt`;
    if (jd?.text.trim()) await write(name, `${b.label}\n\n${jd.text}`, `full job description: ${b.label}`);
    else await write(name, `${b.label}\n\n(Original job description unavailable; benchmark summary:)\n${b.summary}`, `benchmark summary only (original unavailable): ${b.label}`);
  }
  return files;
}

export async function runRoutine(id: string, o: { provider?: Provider; model?: string; trigger?: 'manual' | 'schedule' | 'fallback'; attempt?: number; fallbackFrom?: string } = {}): Promise<Run> {
  const rt = (await readRoutines()).routines.find(x => x.id === id);
  if (!rt) throw new RoutineError('No such routine.', 404);
  const runs = await listRuns();
  const busy = runs.find(r => r.routine?.id === id && r.id !== o.fallbackFrom && (r.status === 'running' || r.routine.processed === 'claimed'));
  if (busy) throw new RoutineError(`${rt.name} is already running (run ${busy.id}).`, 409);
  const roster = await readRoster();
  const agent = roster.agents.find(a => a.id === rt.agentId && !a.retiredAt);
  const asg = agent?.assignments.find(s => s.id === rt.assignmentId && !s.endedAt);
  if (!agent || !asg) throw new RoutineError('The routine’s roster assignment has ended or its agent retired.', 409);
  const prov = o.provider ?? rt.providers[0];
  if (prov === 'antigravity') throw new RoutineError('Antigravity can’t run this read-only from the command line (its plan mode refuses to read files, its default mode runs shell commands). Pick Codex, Claude or Gemini.');
  if (!rt.providers.includes(prov)) throw new RoutineError(`${prov} isn’t one of this routine’s CLIs (${rt.providers.join(', ')}).`);
  const bd = buildingFolder(rt.buildingId);
  if (!bd?.folder) throw new RoutineError('The routine’s building has no folder on this Mac.');
  const sessionId = prov === asg.provider ? asg.sessionId : asg.alt?.[prov];
  const now = new Date(), tz = rt.schedule?.tz || 'America/New_York', today = localDate(now, tz);
  const window = searchWindow(rt.lastSuccessAt, now, { tz, lookbackDays: rt.lookbackDays, overlapHours: rt.overlapHours });
  const ctxId = `${today}-${randomUUID().slice(0, 6)}`;
  const contextDir = path.join(routineDir(id), 'runs', ctxId);
  const files = await prepareContext(rt, contextDir);
  const brief = await fsp.readFile(path.join(routineDir(id), 'brief.md'), 'utf8').catch(() => '');
  if (!brief.trim()) throw new RoutineError(`The standing brief is missing (${path.join(routineDir(id), 'brief.md')}).`);
  const trigger = o.trigger ?? 'manual';
  const text = routinePrompt({ agentName: agent.name, brief, runLabel: `${rt.name}, ${ctxId}`, trigger, window, tz, today, contextDir, files, maxLeads: rt.maxLeads, payTarget: rt.payTarget, payTargetHourly: rt.payTargetHourly });
  const m = await modelFields(prov, o.model, agent.models);
  const run = await startRun({
    kind: sessionId ? 'message' : 'summon', agent: prov, buildingId: rt.buildingId, cwd: bd.folder, text, tools: 'research',
    ...(sessionId ? { sessionId, agentId: agentKey(prov, sessionId) } : {}),
    rosterAgentId: agent.id, assignmentId: asg.id,
    routine: { id, trigger, attempt: o.attempt ?? 1, contextDir, window },
    ...m,
  });
  ensureWatcher();
  return run;
}

/* ---------- finishing a run ---------- */

async function writeReport(rt: Routine, r: Run, body: string) {
  const dir = path.join(routineDir(rt.id), 'reports');
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${localDate(new Date(r.startedAt), rt.schedule?.tz || 'America/New_York')}-${r.id}.md`);
  await fsp.writeFile(file, body);
  return file;
}

function header(rt: Routine, r: Run, tz: string) {
  const w = r.routine!.window;
  return [
    `# ${rt.name}: run ${r.id}`,
    `- Started: ${showTime(r.startedAt, tz)} (${r.routine!.trigger}${r.routine!.attempt > 1 ? `, attempt ${r.routine!.attempt}` : ''})`,
    `- CLI: ${r.agent} · model requested: ${r.model || 'CLI default'}${r.ranModel ? ` · ran: ${r.ranModel}` : ''}`,
    `- Search window: ${showTime(w.from, tz)} → ${showTime(w.to, tz)} (${w.basis === 'first' ? `first run, ${rt.lookbackDays} days` : `since last success, ${rt.overlapHours} h overlap`})`,
  ].join('\n');
}

const line = (o: Outcome, recordId?: string) => {
  const l = o.lead;
  const rec = recordId ? ` · JobPilot [${recordId.slice(0, 8)}](${recordUrl(recordId)})` : (o.kind === 'skip' && o.recordId ? ` · existing record [${o.recordId.slice(0, 8)}](${recordUrl(o.recordId)})` : '');
  const why = o.kind === 'add' ? '' : ` — ${o.reason}`;
  const flags = o.flags.length ? `\n  - ${o.flags.join('\n  - ')}` : '';
  return `- #${l.rank} **${l.title}**, ${l.employer} (${l.location || 'location n/a'}; base ${l.basePay || 'Undisclosed'}; posted ${l.postedDate || 'Undisclosed'}) [posting](${l.url})${rec}${why}${flags}`;
};

/** Handle one finished routine run: save leads (create-only), read them back, write report + ledger. */
async function processRun(r: Run): Promise<void> {
  const rt = (await readRoutines()).routines.find(x => x.id === r.routine!.id);
  if (!rt) { await patchRun(r.id, x => { x.routine!.processed = 'done'; x.routine!.note = 'Routine no longer exists.'; }); return; }
  const tz = rt.schedule?.tz || 'America/New_York';
  const finishedAt = new Date().toISOString();
  const agentName = (await readRoster()).agents.find(a => a.id === rt.agentId)?.name ?? 'Agent';
  const ledgerRun = (outcome: LedgerRun['outcome'], counts: LedgerRun['counts'], note?: string, reportFile?: string): LedgerRun => ({
    runId: r.id, provider: r.agent, model: r.model, ranModel: r.ranModel, trigger: r.routine!.trigger, startedAt: r.startedAt, finishedAt,
    window: { from: r.routine!.window.from, to: r.routine!.window.to }, outcome, note, counts, reportFile,
  });

  // a fallback CLI's new session becomes part of the assignment, so the next run on that CLI continues it
  if (r.kind === 'summon' && r.newSessionId && r.rosterAgentId && r.assignmentId) await setAltSession(r.rosterAgentId, r.assignmentId, r.agent, r.newSessionId).catch(() => {});

  const fail = async (note: string, markRunFailed: boolean) => {
    const counts = { added: 0, skipped: 0, held: 0 };
    const file = await writeReport(rt, r, `${header(rt, r, tz)}\n\n**Run failed: nothing was saved, and the last successful search date was not moved.**\n\n${note}\n`);
    await withLedger(rt.id, l => { l.runs.push(ledgerRun('failed', counts, note, file)); });
    let fallbackRunId: string | undefined;
    // out of tokens on a scheduled run: the same search on the next CLI in line
    if (r.routine!.trigger !== 'manual' && isQuotaError(note)) {
      const next = rt.providers[rt.providers.indexOf(r.agent) + 1];
      if (next) fallbackRunId = await runRoutine(rt.id, { provider: next, trigger: 'fallback', attempt: r.routine!.attempt + 1, fallbackFrom: r.id }).then(x => x.id).catch(() => undefined);
    }
    await patchRun(r.id, x => {
      if (markRunFailed) { x.status = 'failed'; x.result = note; }
      Object.assign(x.routine!, { processed: 'done', outcome: 'failed', reportFile: file, counts, note, fallbackRunId });
    });
  };

  if (r.status === 'failed') return fail(r.result || 'The CLI reported a failure with no message.', false);
  const text = await fullRunText(r);
  const parsed = lastJsonBlock(text);
  if ('error' in parsed) return fail(`${rt.name} finished without a usable lead list: ${parsed.error}`, true);
  const { leads, problems } = parseLeads(parsed.json);
  if (problems.length && !leads.length) return fail(`${rt.name}’s lead list couldn’t be read: ${problems.join(' ')}`, true);

  // leads held last time because JobPilot couldn't be reached or a save failed get another try
  const ledger = await readLedger(rt.id);
  const retry = ledger.leads.filter(x => x.outcome === 'held' && x.retry && x.lead).map(x => ({ ...x.lead!, rank: 90 + x.lead!.rank }));
  const all = [...leads, ...retry.filter(x => !leads.some(l => leadKey(l) === leadKey(x)))];
  const today = localDate(new Date(), tz);

  let outcomes: Outcome[]; let unreachable = '';
  let companies: { id: string; name: string }[] = [];
  try {
    const snap = await snapshot(); companies = snap.companies;
    outcomes = classify(all, snap.records, { windowStart: r.routine!.window.from, max: rt.maxLeads, payTarget: rt.payTarget, payTargetHourly: rt.payTargetHourly });
  } catch (e) {
    unreachable = (e as Error).message;
    outcomes = all.map(l => ({ kind: 'hold' as const, lead: l, reason: `JobPilot couldn’t be checked for duplicates (${unreachable}); held for review.`, flags: [] }));
  }

  // create-only writes, best rank first; a failed save is held (and retried next run), never guessed
  const saved = new Map<Outcome, string>();
  for (const o of outcomes) {
    if (o.kind !== 'add') continue;
    const l = o.lead;
    try {
      const company = companies.find(c => normEmployer(c.name) === normEmployer(l.employer));
      const row = await createLead({
        company: l.employer, job_title: l.title, job_url: l.url, location: l.location || null, remote_type: remoteType(l.workArrangement || l.location),
        salary_range: l.basePay && !/undisclosed/i.test(l.basePay) ? `${l.basePay} (base)` : 'Undisclosed', date_found: l.dateFound && /^\d{4}-\d{2}-\d{2}$/.test(l.dateFound) ? l.dateFound : today,
        source: rt.source, notes: leadNotes(l, o.flags, { agent: rt.source, runId: r.id, dateFound: l.dateFound || today }),
      }, company?.id);
      saved.set(o, row.id);
    } catch (e) {
      Object.assign(o, { kind: 'hold', reason: `Save to JobPilot failed: ${(e as Error).message}` });
    }
  }
  const back = await readBack([...saved.values()]).catch(() => []);
  const confirmed = new Set(back.filter(b => b.status === 'Saved').map(b => b.id));

  const added = outcomes.filter(o => o.kind === 'add'), skipped = outcomes.filter(o => o.kind === 'skip'), held = outcomes.filter(o => o.kind === 'hold');
  const nSkipped = skipped.length + ((parsed.json as { skipped?: unknown[] }).skipped?.length || 0);
  const nHeld = held.length + ((parsed.json as { held?: unknown[] }).held?.length || 0);
  const counts = { added: added.length, skipped: nSkipped, held: nHeld };
  const outcome: LedgerRun['outcome'] = unreachable ? 'held' : 'success';
  const notConfirmed = [...saved.values()].filter(id => !confirmed.has(id));

  const body = [
    header(rt, r, tz),
    `- Saved to JobPilot by Agent Hub: **${counts.added} added**, ${counts.skipped} skipped, ${counts.held} held (create-only, status “Saved”, source “${rt.source}”; read back: ${confirmed.size}/${saved.size} confirmed)`,
    unreachable ? `- **JobPilot couldn’t be reached, so every lead is held and nothing was saved.** The last successful search date was not moved.` : '',
    notConfirmed.length ? `- **Not confirmed on read-back:** ${notConfirmed.join(', ')}` : '',
    problems.length ? `- Lead-list problems: ${problems.join(' ')}` : '',
    '', `## Added to JobPilot`, added.length ? added.map(o => line(o, saved.get(o))).join('\n') : '- None.',
    '', `## Skipped by Agent Hub`, skipped.length ? skipped.map(o => line(o)).join('\n') : '- None.',
    '', `## Held for review`, held.length ? held.map(o => line(o)).join('\n') : '- None.',
    '', `## ${agentName}’s report`, '', parsed.report || '(no report text)',
  ].filter(x => x !== '').join('\n');
  const file = await writeReport(rt, r, body + '\n');

  await withLedger(rt.id, l => {
    l.runs.push(ledgerRun(outcome, counts, unreachable || undefined, file));
    for (const o of outcomes) {
      const k = leadKey(o.lead);
      l.leads = l.leads.filter(x => !(x.key === k && x.outcome === 'held')); // a retried hold is replaced by its new outcome
      const retryable = o.kind === 'hold' && /JobPilot|Save to JobPilot/.test(o.reason);
      l.leads.push({ key: k, employer: o.lead.employer, title: o.lead.title, url: o.lead.url, reqId: o.lead.reqId, postedDate: o.lead.postedDate, firstSeen: today, runId: r.id,
        outcome: o.kind === 'add' ? 'added' : o.kind === 'skip' ? 'skipped' : 'held', reason: o.kind === 'add' ? undefined : o.reason,
        recordId: saved.get(o) ?? (o.kind === 'skip' ? o.recordId : undefined), ...(retryable ? { retry: true, lead: o.lead } : {}) });
    }
  });
  // only a run whose search finished and whose leads were checked against JobPilot moves the date
  if (outcome === 'success') await withRoutines(x => { const t = x.routines.find(y => y.id === rt.id); if (t) t.lastSuccessAt = r.routine!.window.to; });
  await patchRun(r.id, x => Object.assign(x.routine!, { processed: 'done', outcome, reportFile: file, counts, note: unreachable || undefined }));
}

/** Process every finished, unprocessed routine run. Safe to call often and from several places. */
export async function finishRoutineRuns(): Promise<number> {
  const runs = await listRuns();
  let n = 0;
  for (const r of runs) {
    if (!r.routine || r.status === 'running' || r.routine.processed) continue;
    const claimed = await claimRoutineRun(r.id);
    if (!claimed) continue;
    try { await processRun(claimed); n++; }
    catch (e) {
      console.error('[agent-hub] routine processing failed', e);
      await patchRun(r.id, x => Object.assign(x.routine!, { processed: 'done', outcome: 'failed', note: `Agent Hub couldn’t process the answer: ${(e as Error).message}` }));
    }
  }
  return n;
}

/** While routine runs are in flight, check every 20 s; the server handles a run even if nobody has the page open. */
export function ensureWatcher() {
  const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval> };
  if (g.__agentHubRoutineWatch) return;
  g.__agentHubRoutineWatch = setInterval(async () => {
    try {
      await finishRoutineRuns();
      const left = (await listRuns()).some(r => r.routine && (r.status === 'running' || r.routine.processed !== 'done'));
      if (!left && g.__agentHubRoutineWatch) { clearInterval(g.__agentHubRoutineWatch); g.__agentHubRoutineWatch = undefined; }
    } catch (e) { console.error('[agent-hub] routine watcher', e); }
  }, 20e3);
}

/** What the Roster Book shows for an assignment's routine. */
export async function routineSummaries() {
  const [{ routines }, runs] = await Promise.all([readRoutines(), listRuns()]);
  if (runs.some(r => r.routine && r.routine.processed !== 'done')) ensureWatcher();
  return routines.map(rt => {
    const tz = rt.schedule?.tz || 'America/New_York';
    const mine = runs.filter(r => r.routine?.id === rt.id);
    const last = mine[mine.length - 1];
    const lastReport = [...mine].reverse().find(r => r.routine?.reportFile);
    return {
      id: rt.id, name: rt.name, assignmentId: rt.assignmentId, providers: rt.providers,
      schedule: rt.schedule?.enabled ? `Daily ${rt.schedule.time} ${tz === 'America/New_York' ? 'ET' : tz}` : 'Not scheduled',
      nextRun: rt.schedule?.enabled ? showTime(nextRunAt(rt.schedule.time, tz, new Date()), tz) : null,
      lastSuccess: rt.lastSuccessAt ? showTime(rt.lastSuccessAt, tz) : null,
      last: last ? { id: last.id, status: last.status, provider: last.agent, outcome: last.routine?.outcome ?? null, counts: last.routine?.counts ?? null, note: last.routine?.note ?? null, startedAt: last.startedAt } : null,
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
