import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { readJson, storeDir, withJson } from './store';
import type { Run } from './runs';
import type { Provider } from '../attribution';
import type { Lead } from '../leads';
import { localDate, showTime } from '../routine';

// Routine config, ledger and report files, shared by the engine (routines.ts) and every routine kind
// (kinds/*.ts). Files, under <store>/routines/<id>/: brief.md, ledger.json, reports/<date>-<runId>.md,
// runs/<ctx>/ (that run's read-only inputs).

type Base = {
  id: string; name: string;
  agentId: string; assignmentId: string; buildingId: string;
  /** CLIs in fallback order; the first is the assignment's own */
  providers: Provider[];
  schedule?: { time: string; tz: string; enabled: boolean };
  /** paused: neither a schedule, a dispatch nor "Run now" starts it */
  paused?: boolean;
  lastSuccessAt?: string; createdAt: string;
};
/** Nura: search the web for new jobs and save them to JobPilot as Saved (create-only). */
export type LeadsRoutine = Base & {
  kind: 'jobpilot-leads';
  resumePath?: string;
  /** a benchmark's job description: from its JobPilot record, else a text file on this Mac, else the summary */
  benchmarks: { label: string; applicationId?: string; file?: string; summary: string }[];
  maxLeads: number; lookbackDays: number; overlapHours: number; payTarget: number; payTargetHourly?: number;
  source: string;
};
/** Basira: pick from JobPilot's Saved backlog what Zayd applies to next. */
export type CurateRoutine = Base & { kind: 'jobpilot-curate'; resumePath?: string; maxPicks: number; payTarget?: number; payTargetHourly?: number };
/** Kitab, the cover-letter writer: a letter for each shortlisted job, saved where JobPilot Autopilot picks it up. */
export type LetterRoutine = Base & { kind: 'cover-letters'; resumePath?: string; maxLetters: number };
/** Zayd: apply to the open shortlist through JobPilot Autopilot; submit when Autopilot says ready. */
export type ApplyRoutine = Base & { kind: 'jobpilot-apply'; maxApply: number; dailySubmitCap: number; submit: boolean };
/** Fahd: outreach drafts saved to JobPilot (never sent). */
export type OutreachRoutine = Base & { kind: 'outreach-drafts'; maxDrafts: number; lookbackDays: number };
/** Nasih: watch applications that went out for replies; draft follow-ups (never sent). */
export type FollowupRoutine = Base & { kind: 'application-followup'; firstFollowUpDays: number; maxDrafts: number; maxChecks: number; /** The address applications use; kept in the store, never in this public repo. */ mailbox?: string };
/** Rashid: read the team's state and dispatch today's work. */
export type PlanRoutine = Base & { kind: 'orchestrator-plan'; maxTasks: number };
/** Rahhal: the dawah curriculum's Scout — searches for Haitian sermons, Agent Hub opens and transcribes them, then he logs checked excerpts. */
export type ScoutRoutine = Base & {
  kind: 'dawah-scout';
  /** model for CLIs without a model picker (Antigravity), e.g. gemini-4-neon-medium */
  model?: string;
  /** "deep" (default) does a broad YouTube-first sweep; "periodic" skips already-tracked channels and tries new queries */
  searchMode?: 'deep' | 'periodic';
  maxCandidates: number; maxPerSpeaker: number; maxTranscribe: number; maxMinutes: number; maxExcerpts: number;
  /** where the records go (default: <building folder>/research/inbox) */
  outDir?: string;
  /** persistent channel registry (default: <building folder>/reference/channels.json) */
  channelsFile?: string;
};
/** Fahim and the other dawah research analysts: read the Scout's newest records (and their transcripts) and write checked Insights. */
export type ResearchRoutine = Base & {
  kind: 'dawah-research';
  role: 'ethnographer' | 'comparative-theologian' | 'lexicographer';
  /** model for CLIs without a model picker (Antigravity) */
  model?: string;
  /** the Scout routine whose records and transcripts this analyst reads */
  scoutRoutineId: string;
  maxNewExcerpts: number;
  /** where the Scout's records are and where the results go (default: <building folder>/research/inbox); the team glossary sits beside it */
  inboxDir?: string;
  /** the Lexicographer's seed list (default: <building folder>/reference/vokabile-seed.tsv) */
  seedFile?: string;
};
/** Naqib, the dawah Research Manager: "plan" hands out the next research round; "dossier" assembles a finished round for the Strategy team. */
export type ResearchLeadRoutine = Base & {
  kind: 'dawah-research-lead';
  mode: 'plan' | 'dossier';
  model?: string;
  /** the analyses a round needs before its dossier */
  roles: ('ethnographer' | 'comparative-theologian' | 'lexicographer')[];
  maxTasks: number;
  /** default: <building folder>/research/inbox and research/dossiers */
  inboxDir?: string; dossierDir?: string;
};
/** Murshid, the Dawah Strategist: turns the research dossiers into the series of lessons (strategy/series.json). */
export type StrategyRoutine = Base & {
  kind: 'dawah-strategy';
  /** model for CLIs without a model picker (Antigravity) */
  model?: string;
  /** the curriculum folder (default: the building's folder) */
  rootDir?: string;
};
/** Khatib, the Scriptwriter: drafts the next undrafted lesson of the current series as an English spoken-word script. */
export type ScriptRoutine = Base & {
  kind: 'dawah-script';
  /** model for CLIs without a model picker (Antigravity) */
  model?: string;
  /** target spoken minutes per lesson */
  minutes: number;
  /** the curriculum folder (default: the building's folder) */
  rootDir?: string;
};
/** Mudabbir, the dawah Strategy Manager: "plan" hands out the Strategy team's work; "review" judges each new draft (ready, revise, or the owner after maxRevisions). */
export type StrategyLeadRoutine = Base & {
  kind: 'dawah-strategy-lead';
  mode: 'plan' | 'review';
  model?: string;
  /** the Dawah Strategist's and the Scriptwriter's routines */
  strategyRoutineId: string; scriptRoutineId: string;
  maxTasks: number;
  /** redrafts a lesson gets before a draft that still isn't ready goes to the owner */
  maxRevisions: number;
  /** review: after a review, hand the Scriptwriter the next lesson that needs work */
  nextDraft?: boolean;
  /** the curriculum folder (default: the building's folder) */
  rootDir?: string;
};
/** Mutqin, the Quranic Validator: "english" validates a ready draft before the human scholar gate; "back-check" checks the Kreyòl transcreation against approved English and imam-approved quran_ht text. */
export type ValidateRoutine = Base & {
  kind: 'dawah-validate';
  mode: 'english' | 'back-check';
  model?: string;
  /** the Scriptwriter's routine (used to find each lesson's latest draft) */
  scriptRoutineId: string;
  /** the curriculum folder (default: the building's folder) */
  rootDir?: string;
};
/** Baligh, the Haitian Creole Linguist: transcreates scholar-approved English drafts into Kreyòl and approves glossary proposals. */
export type CreoleRoutine = Base & {
  kind: 'dawah-creole';
  model?: string;
  /** the Scriptwriter's routine (used to find each lesson's latest draft) */
  scriptRoutineId: string;
  /** back-check revisions allowed before pausing for the Validation Manager / owner */
  maxRevisions?: number;
  /** seed list (default: <curriculum>/reference/vokabile-seed.tsv) */
  seedFile?: string;
  /** the curriculum folder (default: the building's folder) */
  rootDir?: string;
};
/** Adib, the Peer Reviewer: final Kreyòl review after Mutqin's back-check; publishes approved lessons into lessons/. */
export type PeerReviewRoutine = Base & {
  kind: 'dawah-peer-review';
  model?: string;
  /** the Scriptwriter's routine (used to find each lesson's latest draft) */
  scriptRoutineId: string;
  /** Kreyòl revisions allowed before an unapproved lesson goes to the owner */
  maxRevisions?: number;
  /** the curriculum folder (default: the building's folder) */
  rootDir?: string;
};
/** Mushrif, the Validation Manager: oversees Mutqin, Baligh and Adib, enforces the human scholar gate, and dispatches ready validation work. */
export type ValidationLeadRoutine = Base & {
  kind: 'dawah-validation-lead';
  model?: string;
  scriptRoutineId: string;
  validateRoutineId: string;
  creoleRoutineId: string;
  backcheckRoutineId: string;
  peerRoutineId: string;
  maxTasks: number;
  maxCreoleRevisions?: number;
  rootDir?: string;
};
/** Qayyim, the Director: leads Naqib, Mudabbir and Mushrif; keeps the 13-agent curriculum aligned on the Meccan Master Plan. */
export type DirectorRoutine = Base & {
  kind: 'dawah-director';
  model?: string;
  strategyRoutineId: string;
  scriptRoutineId: string;
  researchPlanId: string;
  strategyPlanId: string;
  validationPlanId: string;
  maxTasks: number;
  maxCreoleRevisions?: number;
  rootDir?: string;
};
export type Routine = LeadsRoutine | CurateRoutine | LetterRoutine | ApplyRoutine | OutreachRoutine | FollowupRoutine | PlanRoutine | ScoutRoutine | ResearchRoutine | ResearchLeadRoutine | StrategyRoutine | ScriptRoutine | StrategyLeadRoutine | ValidateRoutine | CreoleRoutine | PeerReviewRoutine | ValidationLeadRoutine | DirectorRoutine;
export type RoutineKindName = Routine['kind'];
export const KINDS: RoutineKindName[] = ['jobpilot-leads', 'jobpilot-curate', 'cover-letters', 'jobpilot-apply', 'outreach-drafts', 'application-followup', 'orchestrator-plan', 'dawah-scout', 'dawah-research', 'dawah-research-lead', 'dawah-strategy', 'dawah-script', 'dawah-strategy-lead', 'dawah-validate', 'dawah-creole', 'dawah-peer-review', 'dawah-validation-lead', 'dawah-director'];

type Routines = { version: 1; routines: Routine[] };
const SPEC = { name: 'routines', empty: (): Routines => ({ version: 1, routines: [] }), valid: (v: unknown): v is Routines => !!v && Array.isArray((v as Routines).routines) };
export const readRoutines = () => readJson(SPEC);
export const withRoutines = <T,>(fn: (r: Routines) => T | Promise<T>) => withJson(SPEC, fn);

export type Counts = Record<string, number>;
export type LedgerRun = {
  runId: string; provider: Provider; model?: string; ranModel?: string; trigger: string; startedAt: string; finishedAt: string;
  window: { from: string; to: string }; outcome: 'success' | 'held' | 'failed'; note?: string;
  counts: Counts; reportFile?: string;
};
export type LedgerLead = {
  key: string; employer: string; title: string; url: string; reqId?: string | null; postedDate: string; firstSeen: string; runId: string;
  outcome: 'added' | 'skipped' | 'held'; reason?: string; recordId?: string; retry?: boolean; lead?: Lead;
};
/** Any other kind's per-item history (a pick, an application, a draft): `key` is what "never twice" checks. */
export type LedgerItem = { kind: RoutineKindName; key: string; runId: string; at: string; outcome: string; note?: string; data?: Record<string, unknown> };
export type Ledger = { version: 1; runs: LedgerRun[]; leads: LedgerLead[]; items?: LedgerItem[] };

export const routineDir = (id: string) => path.join(storeDir(), 'routines', id);
const ledgerSpec = (id: string) => ({ name: `routines/${id}/ledger`, empty: (): Ledger => ({ version: 1, runs: [], leads: [] }), valid: (v: unknown): v is Ledger => !!v && Array.isArray((v as Ledger).runs) });
export const readLedger = (id: string) => readJson(ledgerSpec(id));
export async function withLedger<T>(id: string, fn: (l: Ledger) => T | Promise<T>) { await fsp.mkdir(routineDir(id), { recursive: true }); return withJson(ledgerSpec(id), fn); }

export class RoutineError extends Error { status = 400; constructor(m: string, s = 400) { super(m); this.status = s; } }

/** Create or update a routine (setup script / API). Keeps lastSuccessAt; never duplicates an id. */
export const upsertRoutine = (input: (Omit<LeadsRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<CurateRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<LetterRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<ApplyRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<OutreachRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<FollowupRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<PlanRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<ScoutRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<ResearchRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<ResearchLeadRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<StrategyRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<ScriptRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<StrategyLeadRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<ValidateRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<CreoleRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<PeerReviewRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<ValidationLeadRoutine, 'createdAt' | 'lastSuccessAt'> | Omit<DirectorRoutine, 'createdAt' | 'lastSuccessAt'>) & { brief?: string }) => withRoutines(async r => {
  const { brief, ...rest } = input;
  delete (rest as Partial<Routine>).lastSuccessAt; // only a successful run moves it
  const i = r.routines.findIndex(x => x.id === rest.id);
  const next = (i >= 0 ? { ...r.routines[i], ...rest } : { ...rest, createdAt: new Date().toISOString() }) as Routine;
  if (i >= 0) r.routines[i] = next; else r.routines.push(next);
  await fsp.mkdir(routineDir(next.id), { recursive: true });
  if (brief !== undefined) await fsp.writeFile(path.join(routineDir(next.id), 'brief.md'), brief);
  return next;
});

/** Pause or resume a routine. */
export const setPaused = (id: string, paused: boolean) => withRoutines(r => {
  const t = r.routines.find(x => x.id === id);
  if (!t) throw new RoutineError('No such routine.', 404);
  if (paused) t.paused = true; else delete t.paused;
  return t;
});

export const tzOf = (rt: Pick<Base, 'schedule'>) => rt.schedule?.tz || 'America/New_York';

export async function writeReport(rt: Routine, r: Run, body: string) {
  const dir = path.join(routineDir(rt.id), 'reports');
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${localDate(new Date(r.startedAt), tzOf(rt))}-${r.id}.md`);
  await fsp.writeFile(file, body);
  return file;
}

export function header(rt: Routine, r: Run, tz: string) {
  const w = r.routine!.window;
  return [
    `# ${rt.name}: run ${r.id}`,
    `- Started: ${showTime(r.startedAt, tz)} (${r.routine!.trigger}${r.routine!.attempt > 1 ? `, attempt ${r.routine!.attempt}` : ''})`,
    `- CLI: ${r.agent} · model requested: ${r.model || 'CLI default'}${r.ranModel ? ` · ran: ${r.ranModel}` : ''}`,
    rt.kind === 'jobpilot-leads' ? `- Search window: ${showTime(w.from, tz)} → ${showTime(w.to, tz)} (${w.basis === 'first' ? `first run, ${rt.lookbackDays} days` : `since last success, ${rt.overlapHours} h overlap`})` : '',
  ].filter(Boolean).join('\n');
}
