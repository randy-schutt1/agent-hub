import 'server-only';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { alive, readJson, storeDir, withJson } from './store';
import { isPickProvider, ranModelFrom, resolveModel, type ModelSource } from '../models';
import { hubDefault } from './modelpick';

// A "run" is one message or summon handed to a CLI agent (Claude Code, Codex, Gemini, Antigravity)
// in the background. Runs live in <store>/runs.json and each run's output in <store>/runs/<id>.out,
// where <store> is AGENT_HUB_HOME or ~/.agent-hub. Every change to runs.json is one serialized
// read–modify–write (lib/server/store.ts), so starts, completions and spawn errors can't overwrite each other.
export type Run = {
  id: string; kind: 'message' | 'summon'; agent: 'claude' | 'codex' | 'gemini' | 'antigravity'; buildingId: string; cwd: string;
  sessionId?: string; text: string; startedAt: string; pid?: number;
  status: 'running' | 'done' | 'failed'; result?: string; newSessionId?: string;
  /** the model Agent Hub asked the CLI for (unset = the CLI's own default); the session confirms what actually ran */
  model?: string;
  /** where `model` came from: this run's own choice, the agent's default, Agent Hub's default, or none (CLI default) */
  modelSource?: ModelSource;
  /** the model the CLI reported it actually used for this run (Claude modelUsage, Gemini stats.models) */
  ranModel?: string;
  /** Codex runs: set once the result came from the event-aware parser (records before 0.5.0 lack it) */
  checked?: boolean;
  /** message runs only: the exact agent (provider + session) the message was sent to */
  agentId?: string;
  /** summon runs that start a roster assignment */
  rosterAgentId?: string; assignmentId?: string;
  /** research runs may search and read the web and read files, and can change nothing (per-CLI flags in `command`) */
  tools?: 'research';
  /** a message to a team lead: when it ends with a dispatch JSON block, Agent Hub starts those tasks (team.ts) */
  expectsDispatch?: boolean;
  /** set once team.ts has looked at this run (its dispatch block, or a task it belonged to) */
  teamChecked?: boolean;
  /** a routine run (e.g. Nura's daily job search): its inputs, and what Agent Hub did with the answer */
  routine?: RoutineRunInfo;
};
export type RoutineRunInfo = {
  id: string; trigger: 'manual' | 'schedule' | 'fallback' | 'dispatch'; attempt: number; contextDir: string;
  window: { from: string; to: string; basis: 'first' | 'since-last-success' };
  /** set once Agent Hub has handled the finished run (saved leads, wrote the report) */
  processed?: 'claimed' | 'done'; outcome?: 'success' | 'held' | 'failed';
  reportFile?: string; counts?: Record<string, number>; note?: string; fallbackRunId?: string;
  /** one line for the team inbox and the Roster Book, e.g. "3 submitted, 1 needs you" */
  summary?: string;
  /** a note for this run only, from the lead who dispatched it */
  input?: string;
  /** set when a team lead's plan started this run: which plan, which task, and who sent it */
  dispatch?: { planId: string; task: number; by: string; byName: string };
  /** a staged kind's stage (e.g. the Scout's "excerpt" stage and the batch it works on) */
  stage?: { name: string; ref?: string };
};
export type NewRun = Omit<Run, 'id' | 'startedAt' | 'status' | 'pid'>;

const RESULT_MAX = 8000;   // characters of a reply kept on the run (enough for a full report)
const KEEP = 200;          // newest finished runs kept in runs.json (running runs are never trimmed)
const START_GRACE = 15e3;  // a run with no pid after this long never started

function paths() { const DIR = storeDir(); return { DIR, OUT: path.join(DIR, 'runs') }; }

const RUNS = {
  name: 'runs', empty: (): Run[] => [], valid: (v: unknown): v is Run[] => Array.isArray(v),
  beforeSave: (runs: Run[]) => { const cut = runs.length - KEEP; return runs.filter((r, i) => i >= cut || r.status === 'running'); },
};
const withRuns = <T,>(fn: (runs: Run[]) => T | Promise<T>) => withJson(RUNS, fn);
export const patchRun = (id: string, fn: (r: Run) => void) => withRuns(runs => { const r = runs.find(x => x.id === id); if (r) fn(r); });
/** Claim a finished routine run for processing exactly once (two pollers can't both handle it). */
export const claimRoutineRun = (id: string) => withRuns(runs => {
  const r = runs.find(x => x.id === id);
  if (!r?.routine || r.status === 'running' || r.routine.processed) return null;
  r.routine.processed = 'claimed';
  return { ...r, routine: { ...r.routine } };
});

/** Read-only view of the store, for discovery; never blocks and never writes. */
export const readRunsSnapshot = () => readJson(RUNS);

/* ---------- output parsing ---------- */
function parseOutput(r: Run, raw: string, last = ''): Pick<Run, 'status' | 'result' | 'newSessionId' | 'ranModel'> {
  const out = parseOutputRaw(r, raw, last);
  if (out.status === 'failed' && r.model && /model/i.test(out.result || '') && !/^(Claude|Gemini|Codex|Antigravity) rejected model/.test(out.result || '')) {
    const cli = ({ claude: 'Claude', gemini: 'Gemini', codex: 'Codex', antigravity: 'Antigravity' } as const)[r.agent];
    out.result = `${cli} rejected model “${r.model}”: ${out.result} — pick another model for this run (nothing was switched automatically).`.slice(0, RESULT_MAX);
  }
  return out;
}
function parseOutputRaw(r: Run, raw: string, last = ''): Pick<Run, 'status' | 'result' | 'newSessionId' | 'ranModel'> {
  if (r.agent === 'codex') return parseCodexOutput(raw, last, r.newSessionId);
  if (r.agent === 'claude') {
    // Claude Code SessionEnd hooks may log lines after the JSON result line, so scan backwards for the JSON line
    const lines = raw.trim().split('\n').filter(Boolean);
    let j: { is_error?: boolean; result?: unknown; session_id?: string; modelUsage?: Record<string, { outputTokens?: number }> } | null = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].trim().startsWith('{')) continue;
      try { j = JSON.parse(lines[i]); break; } catch { /* keep scanning */ }
    }
    if (j) {
      // a failed run confirms nothing: Claude Code reports its helper model (Haiku) even when the requested one is refused
      return { status: j.is_error ? 'failed' : 'done', result: String(j.result ?? '').slice(0, RESULT_MAX), newSessionId: j.session_id, ranModel: j.is_error ? undefined : ranModelFrom(j.modelUsage, r.model) };
    }
    return { status: 'failed', result: raw.trim().slice(-800) || 'No output.' };
  }
  if (r.agent === 'gemini') {
    const start = raw.indexOf('{');
    try {
      const j = JSON.parse(raw.slice(start));
      if (j.error) return { status: 'failed', result: String(j.error.message || JSON.stringify(j.error)).slice(0, 2000), newSessionId: j.session_id ?? r.newSessionId };
      return { status: 'done', result: String(j.response ?? '').slice(0, RESULT_MAX), newSessionId: j.session_id ?? r.newSessionId, ranModel: ranModelFrom(j.stats?.models, r.model) };
    } catch {
      if (/IneligibleTierError/.test(raw)) return { status: 'failed', newSessionId: r.newSessionId, result: 'Gemini refused your Google sign-in for the CLI (Google moved free accounts to Antigravity). Add GEMINI_API_KEY to .env.local — see AGENTS.md.' };
      if (/not running in a trusted directory/.test(raw)) return { status: 'failed', newSessionId: r.newSessionId, result: 'Gemini doesn’t trust this folder yet. Open Gemini once in it and choose “Trust folder”, then try again.' };
      if (/API key not valid|API_KEY_INVALID/.test(raw)) return { status: 'failed', newSessionId: r.newSessionId, result: 'Gemini rejected the API key in .env.local (GEMINI_API_KEY).' };
      return { status: 'failed', result: raw.trim().slice(-800) || 'No output.', newSessionId: r.newSessionId };
    }
  }
  if (r.agent === 'antigravity') {
    const lines = raw.trim().split('\n').filter(Boolean);
    let j: Record<string, unknown> | null = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].trim().startsWith('{')) continue;
      try { j = JSON.parse(lines[i]); break; } catch { /* keep scanning */ }
    }
    if (!j) {
      const start = raw.indexOf('{');
      if (start >= 0) { try { j = JSON.parse(raw.slice(start)); } catch { /* ignore */ } }
    }
    if (j) {
      const cid = typeof j.conversation_id === 'string' && j.conversation_id ? j.conversation_id : r.newSessionId;
      const st = String(j.status || '');
      if (j.error || (st && st !== 'SUCCESS')) {
        return { status: 'failed', result: String(j.error || `Antigravity ended with status ${st}.`).slice(0, 2000), newSessionId: cid };
      }
      // locked to plan mode: a shell command or file edit it tried is refused, and it may then answer nothing
      const denied = Array.isArray(j.denied_actions) ? (j.denied_actions as { display_name?: string; action?: string }[]).map(d => d.display_name || d.action).filter(Boolean) : [];
      const answer = String(j.response ?? '').trim();
      const note = denied.length ? `Agent Hub runs Antigravity search-only, so it wasn’t allowed to use ${[...new Set(denied)].join(', ')}; nothing ran.` : '';
      return { status: 'done', result: (answer ? (note ? `${answer}\n\n(${note})` : answer) : note || 'Antigravity finished without an answer.').slice(0, RESULT_MAX), newSessionId: cid };
    }
    if (/authentication required|not authenticated|sign in/i.test(raw)) {
      return { status: 'failed', newSessionId: r.newSessionId, result: 'Antigravity CLI needs sign-in once. Run `agy` in a terminal to authenticate, then try again.' };
    }
    return { status: 'failed', result: raw.trim().slice(-800) || 'No output.', newSessionId: r.newSessionId };
  }
  const text = raw.trim();
  return { status: text ? 'done' : 'failed', result: text.slice(-RESULT_MAX) || 'No output.' };
}

/**
 * Codex runs with --json: stdout is one event per line (thread.started, turn.completed, turn.failed,
 * error, item.completed …) and stderr carries log lines such as "ERROR: {…}". Both go to the .out file.
 * A run is done only when Codex finished a turn with an answer; an error event, a failed turn, or
 * no final answer at all is a failure — non-empty output on its own proves nothing.
 */
export function parseCodexOutput(raw: string, last = '', prevSessionId?: string): Pick<Run, 'status' | 'result' | 'newSessionId'> {
  let sessionId = prevSessionId, answer = '', failure = '', completed = false;
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (t.startsWith('{')) {
      let e: { type?: string; thread_id?: string; message?: string; error?: { message?: string }; item?: { type?: string; text?: string } };
      try { e = JSON.parse(t); } catch { continue; }
      if (e.type === 'thread.started' && e.thread_id) sessionId = e.thread_id;
      else if (e.type === 'turn.started') { completed = false; failure = ''; }
      else if (e.type === 'turn.completed') { completed = true; failure = ''; }
      else if (e.type === 'turn.failed') { completed = false; failure = e.error?.message || failure || 'The turn failed.'; }
      else if (e.type === 'error' && e.message) failure = e.message;
      else if (e.type === 'item.completed' && e.item?.type === 'agent_message' && e.item.text) answer = e.item.text;
    } else {
      const m = /^ERROR:\s*(.+)$/.exec(t); // stderr log line (also what Codex prints without --json)
      if (m && !/^rmcp::|transport/i.test(m[1])) failure = m[1];
    }
  }
  const final = (last.trim() || answer.trim());
  if (completed && final && !failure) return { status: 'done', result: final.slice(0, RESULT_MAX), newSessionId: sessionId };
  if (final && !failure && !raw.includes('"type":"turn.')) return { status: 'done', result: final.slice(0, RESULT_MAX), newSessionId: sessionId }; // no event stream (older output)
  return { status: 'failed', result: codexError(failure) || 'Codex finished without a final answer.', newSessionId: sessionId };
}

/** Turn Codex's raw error (often a JSON API error inside a string) into one readable line. */
function codexError(msg: string): string {
  if (!msg) return '';
  let text = msg, code = '';
  try {
    const j = JSON.parse(msg);
    text = j?.error?.message || j?.message || msg; code = j?.error?.code || '';
  } catch { /* plain text */ }
  void code; // a model rejection gets one hint, added by parseOutput with the model's name
  return text.slice(0, RESULT_MAX);
}

/* ---------- reconcile + start ---------- */
export async function listRuns(): Promise<Run[]> {
  const { OUT } = paths();
  return withRuns(async runs => {
    for (const r of runs) {
      // before 0.5.0 any Codex output counted as Done: check those records once with the current parser
      if (r.agent === 'codex' && r.status === 'done' && !r.checked) {
        const raw = await fsp.readFile(path.join(OUT, r.id + '.out'), 'utf8').catch(() => null);
        if (raw !== null) Object.assign(r, parseOutput(r, raw, await codexLast(r.id)));
        r.checked = true;
        continue;
      }
      if (r.status !== 'running') continue;
      if (!r.pid) { // still starting, or it never did
        if (Date.now() - Date.parse(r.startedAt) > START_GRACE) { r.status = 'failed'; r.result = r.result || 'The agent never started.'; }
        continue;
      }
      if (alive(r.pid)) continue;
      const raw = await fsp.readFile(path.join(OUT, r.id + '.out'), 'utf8').catch(() => '');
      Object.assign(r, parseOutput(r, raw, r.agent === 'codex' ? await codexLast(r.id) : ''));
      if (r.agent === 'codex') r.checked = true;
    }
    return runs.map(r => ({ ...r }));
  });
}

const bin = (name: string, env: string) => process.env[env] || name;

async function command(run: Run): Promise<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv }> {
  const { OUT } = paths();
  const research = run.tools === 'research', ctx = run.routine?.contextDir;
  if (run.agent === 'claude') {
    const mode = process.env.AGENT_HUB_PERMISSION_MODE; // optional; unset = the CLI's own default
    // research: web + reading only; tools that change things are refused outright (headless runs can't ask)
    const tools = research ? ['--allowedTools', 'WebSearch,WebFetch,Read,Glob,Grep', '--disallowedTools', 'Bash,Edit,Write,NotebookEdit', ...(ctx ? ['--add-dir', ctx] : [])] : [];
    return { cmd: bin('claude', 'AGENT_HUB_CLAUDE_BIN'), env: process.env,
      args: ['-p', run.text, '--output-format', 'json', ...(run.sessionId ? ['--resume', run.sessionId] : []), ...(run.model ? ['--model', run.model] : []), ...(mode && !research ? ['--permission-mode', mode] : []), ...tools] };
  }
  if (run.agent === 'gemini') {
    // a new Gemini session gets an id we choose, so it can be found and resumed later
    const gmode = process.env.AGENT_HUB_GEMINI_APPROVAL_MODE; // optional; unset = Gemini's own default
    return { cmd: bin('gemini', 'AGENT_HUB_GEMINI_BIN'), env: await geminiEnv(),
      args: ['-p', run.text, '-o', 'json', ...(run.sessionId ? ['--resume', run.sessionId] : ['--session-id', (run.newSessionId = randomUUID())]), ...(run.model ? ['-m', run.model] : []),
        ...(research ? ['--approval-mode', 'default', '--allowed-tools', 'google_web_search,web_fetch,read_file,read_many_files,glob,search_file_content', ...(ctx ? ['--include-directories', ctx] : [])] : gmode ? ['--approval-mode', gmode] : [])] };
  }
  if (run.agent === 'antigravity') {
    // Every Antigravity run Agent Hub starts (routines, messages, summons, assignments) is locked to plan mode
    // in the sandbox: web search only, no shell, no file edits (checked live 2026-12-11). Its default mode runs
    // shell commands without asking, and a headless run has no one to ask. Plan mode can't read files either,
    // so a routine's prompt carries all its inputs, and a message can't ask it to read the project.
    const amodel = run.model || process.env.AGENT_HUB_AGY_MODEL;
    if (amodel) run.model = amodel;
    return { cmd: agyBin(), env: process.env,
      args: ['-p', run.text, '--output-format', 'json', ...(run.sessionId ? ['--conversation', run.sessionId] : []), '--mode', 'plan', '--sandbox', ...(amodel ? ['--model', amodel] : [])] };
  }
  // Codex: Agent Hub's own model and sandbox (.env.local) go on the command line, so ~/.codex/config.toml is never edited.
  const last = path.join(OUT, run.id + '.last');
  // research: live web search (search + open page) and a read-only sandbox, whatever .env.local says
  const cmodel = run.model, csandbox = research ? 'read-only' : codexSandbox();
  const opts = ['--json', '--skip-git-repo-check', '-o', last, ...(cmodel ? ['-m', cmodel] : []), ...(csandbox ? ['-c', `sandbox_mode="${csandbox}"`] : []),
    // research also turns off connector tools that send, delete or reach outside (e.g. Gmail send, forward, delete)
    ...(research ? ['-c', 'apps._default.destructive_enabled=false', '-c', 'apps._default.open_world_enabled=false'] : [])];
  return { cmd: bin('codex', 'AGENT_HUB_CODEX_BIN'), env: process.env,
    args: [...(research ? ['--search'] : []), ...(run.sessionId ? ['exec', 'resume', ...opts, run.sessionId, run.text] : ['exec', ...opts, run.text])] };
}

const SANDBOXES = ['read-only', 'workspace-write', 'danger-full-access'];
function codexSandbox() {
  const v = process.env.AGENT_HUB_CODEX_SANDBOX?.trim();
  if (v && !SANDBOXES.includes(v)) throw new Error(`AGENT_HUB_CODEX_SANDBOX must be one of ${SANDBOXES.join(', ')}.`);
  return v || '';
}

function spawnError(run: Run, e: NodeJS.ErrnoException) {
  return (run.agent === 'antigravity' && e.code === 'ENOENT')
    ? 'Antigravity CLI (agy) is not installed. Install it with: curl -fsSL https://antigravity.google/cli/install.sh | bash'
    : String(e.message);
}

export async function startRun(input: NewRun): Promise<Run> {
  const { OUT } = paths();
  await fsp.mkdir(OUT, { recursive: true });
  if (!fs.existsSync(input.cwd)) throw new Error(`Folder not found: ${input.cwd}`);
  const run: Run = { ...input, id: randomUUID().slice(0, 8), startedAt: new Date().toISOString(), status: 'running' };
  // callers resolve run → agent → Hub; anything that didn't still gets the Hub default (or the CLI's own)
  if (isPickProvider(run.agent) && !run.modelSource) { const m = resolveModel(run.model, null, hubDefault(run.agent)); run.model = m.model; run.modelSource = m.source; }
  const { cmd, args, env } = await command(run);
  // 1) the record exists before anything can happen to the process
  await withRuns(runs => { runs.push(run); });
  // 2) launch
  const fd = fs.openSync(path.join(OUT, run.id + '.out'), 'w');
  let child;
  try { child = spawn(cmd, args, { cwd: run.cwd, detached: true, stdio: ['ignore', fd, fd], env }); }
  catch (e) {
    fs.closeSync(fd);
    await patchRun(run.id, r => { r.status = 'failed'; r.result = spawnError(run, e as NodeJS.ErrnoException); });
    return { ...run, status: 'failed', result: spawnError(run, e as NodeJS.ErrnoException) };
  }
  fs.closeSync(fd);
  // 3) failures (e.g. missing binary) arrive asynchronously; they patch this run by id
  child.on('error', e => { patchRun(run.id, r => { r.status = 'failed'; r.result = spawnError(run, e as NodeJS.ErrnoException); }).catch(err => console.error('[agent-hub] could not record spawn error', err)); });
  child.unref();
  // 4) record the pid only — never overwrite a status the error handler already set
  const pid = child.pid;
  if (pid) await patchRun(run.id, r => { r.pid = pid; });
  return { ...run, pid };
}

/**
 * Gemini CLI picks its sign-in from ~/.gemini/settings.json before it looks at the environment, and
 * Google sign-in for individuals is refused by the CLI now. When GEMINI_API_KEY is set (.env.local),
 * runs started here get a system-settings file that selects API-key auth — for these runs only;
 * the user's own Gemini settings are never edited.
 */
async function geminiEnv(): Promise<NodeJS.ProcessEnv> {
  if (!process.env.GEMINI_API_KEY) return process.env;
  const { DIR } = paths();
  const file = path.join(DIR, 'gemini-system-settings.json');
  await fsp.mkdir(DIR, { recursive: true });
  await fsp.writeFile(file, JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }));
  return { ...process.env, GEMINI_CLI_SYSTEM_SETTINGS_PATH: file };
}

function agyBin(): string {
  if (process.env.AGENT_HUB_AGY_BIN) return process.env.AGENT_HUB_AGY_BIN;
  const local = path.join(os.homedir(), '.local/bin/agy');
  return fs.existsSync(local) ? local : 'agy';
}

/** A finished run's whole answer (run.result is cut at RESULT_MAX), for callers that parse it. */
export async function fullRunText(r: Run): Promise<string> {
  const raw = await fsp.readFile(path.join(paths().OUT, r.id + '.out'), 'utf8').catch(() => '');
  if (r.agent === 'codex') {
    const last = await codexLast(r.id);
    if (last.trim()) return last;
    let answer = '';
    for (const line of raw.split('\n')) { try { const e = JSON.parse(line); if (e.type === 'item.completed' && e.item?.type === 'agent_message' && e.item.text) answer = e.item.text; } catch { /* log line */ } }
    return answer;
  }
  try {
    if (r.agent === 'claude') return String(JSON.parse(raw.trim().split('\n').filter(Boolean).pop() || '{}').result ?? '');
    if (r.agent === 'gemini') return String(JSON.parse(raw.slice(raw.indexOf('{'))).response ?? '');
    if (r.agent === 'antigravity') {
      const lines = raw.trim().split('\n').filter(l => l.trim().startsWith('{'));
      for (let i = lines.length - 1; i >= 0; i--) { try { const j = JSON.parse(lines[i]); if (j.response !== undefined) return String(j.response); } catch { /* keep scanning */ } }
      return String(JSON.parse(raw.slice(raw.indexOf('{'))).response ?? '');
    }
  } catch { /* fall back to the stored result */ }
  return r.result || '';
}

/** For Codex runs the final message is written to a side file; prefer it when present. */
export async function codexLast(id: string) { return fsp.readFile(path.join(paths().OUT, id + '.last'), 'utf8').catch(() => ''); }
