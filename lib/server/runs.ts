import 'server-only';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { alive, readJson, storeDir, withJson } from './store';

// A "run" is one message or summon handed to a CLI agent (Claude Code, Codex, Gemini, Antigravity)
// in the background. Runs live in <store>/runs.json and each run's output in <store>/runs/<id>.out,
// where <store> is AGENT_HUB_HOME or ~/.agent-hub. Every change to runs.json is one serialized
// read–modify–write (lib/server/store.ts), so starts, completions and spawn errors can't overwrite each other.
export type Run = {
  id: string; kind: 'message' | 'summon'; agent: 'claude' | 'codex' | 'gemini' | 'antigravity'; buildingId: string; cwd: string;
  sessionId?: string; text: string; startedAt: string; pid?: number;
  status: 'running' | 'done' | 'failed'; result?: string; newSessionId?: string;
  /** message runs only: the exact agent (provider + session) the message was sent to */
  agentId?: string;
  /** summon runs that start a roster assignment */
  rosterAgentId?: string; assignmentId?: string;
};
export type NewRun = Omit<Run, 'id' | 'startedAt' | 'status' | 'pid'>;

const KEEP = 200;          // newest finished runs kept in runs.json (running runs are never trimmed)
const START_GRACE = 15e3;  // a run with no pid after this long never started

function paths() { const DIR = storeDir(); return { DIR, OUT: path.join(DIR, 'runs') }; }

const RUNS = {
  name: 'runs', empty: (): Run[] => [], valid: (v: unknown): v is Run[] => Array.isArray(v),
  beforeSave: (runs: Run[]) => { const cut = runs.length - KEEP; return runs.filter((r, i) => i >= cut || r.status === 'running'); },
};
const withRuns = <T,>(fn: (runs: Run[]) => T | Promise<T>) => withJson(RUNS, fn);
const patchRun = (id: string, fn: (r: Run) => void) => withRuns(runs => { const r = runs.find(x => x.id === id); if (r) fn(r); });

/** Read-only view of the store, for discovery; never blocks and never writes. */
export const readRunsSnapshot = () => readJson(RUNS);

/* ---------- output parsing ---------- */
function parseOutput(r: Run, raw: string): Pick<Run, 'status' | 'result' | 'newSessionId'> {
  if (r.agent === 'claude') {
    try {
      const j = JSON.parse(raw.trim().split('\n').filter(Boolean).pop() || '{}');
      return { status: j.is_error ? 'failed' : 'done', result: String(j.result ?? '').slice(0, 2000), newSessionId: j.session_id };
    } catch { return { status: 'failed', result: raw.slice(-800) || 'No output.' }; }
  }
  if (r.agent === 'gemini') {
    const start = raw.indexOf('{');
    try {
      const j = JSON.parse(raw.slice(start));
      if (j.error) return { status: 'failed', result: String(j.error.message || JSON.stringify(j.error)).slice(0, 2000), newSessionId: j.session_id ?? r.newSessionId };
      return { status: 'done', result: String(j.response ?? '').slice(0, 2000), newSessionId: j.session_id ?? r.newSessionId };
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
      return { status: 'done', result: String(j.response ?? '').slice(0, 2000), newSessionId: cid };
    }
    if (/authentication required|not authenticated|sign in/i.test(raw)) {
      return { status: 'failed', newSessionId: r.newSessionId, result: 'Antigravity CLI needs sign-in once. Run `agy` in a terminal to authenticate, then try again.' };
    }
    return { status: 'failed', result: raw.trim().slice(-800) || 'No output.', newSessionId: r.newSessionId };
  }
  const text = raw.trim();
  return { status: text ? 'done' : 'failed', result: text.slice(-2000) || 'No output.' };
}

/* ---------- reconcile + start ---------- */
export async function listRuns(): Promise<Run[]> {
  const { OUT } = paths();
  return withRuns(async runs => {
    for (const r of runs) {
      if (r.status !== 'running') continue;
      if (!r.pid) { // still starting, or it never did
        if (Date.now() - Date.parse(r.startedAt) > START_GRACE) { r.status = 'failed'; r.result = r.result || 'The agent never started.'; }
        continue;
      }
      if (alive(r.pid)) continue;
      const raw = (r.agent === 'codex' && await codexLast(r.id)) || await fsp.readFile(path.join(OUT, r.id + '.out'), 'utf8').catch(() => '');
      Object.assign(r, parseOutput(r, raw));
    }
    return runs.map(r => ({ ...r }));
  });
}

const bin = (name: string, env: string) => process.env[env] || name;

async function command(run: Run): Promise<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv }> {
  const { OUT } = paths();
  if (run.agent === 'claude') {
    const mode = process.env.AGENT_HUB_PERMISSION_MODE; // optional; unset = the CLI's own default
    return { cmd: bin('claude', 'AGENT_HUB_CLAUDE_BIN'), env: process.env,
      args: ['-p', run.text, '--output-format', 'json', ...(run.sessionId ? ['--resume', run.sessionId] : []), ...(mode ? ['--permission-mode', mode] : [])] };
  }
  if (run.agent === 'gemini') {
    // a new Gemini session gets an id we choose, so it can be found and resumed later
    const gmode = process.env.AGENT_HUB_GEMINI_APPROVAL_MODE; // optional; unset = Gemini's own default
    return { cmd: bin('gemini', 'AGENT_HUB_GEMINI_BIN'), env: await geminiEnv(),
      args: ['-p', run.text, '-o', 'json', ...(run.sessionId ? ['--resume', run.sessionId] : ['--session-id', (run.newSessionId = randomUUID())]), ...(gmode ? ['--approval-mode', gmode] : [])] };
  }
  if (run.agent === 'antigravity') {
    const amode = process.env.AGENT_HUB_AGY_MODE, amodel = process.env.AGENT_HUB_AGY_MODEL; // optional
    return { cmd: agyBin(), env: process.env,
      args: ['-p', run.text, '--output-format', 'json', ...(run.sessionId ? ['--conversation', run.sessionId] : []), ...(amode ? ['--mode', amode] : []), ...(amodel ? ['--model', amodel] : [])] };
  }
  const last = path.join(OUT, run.id + '.last');
  return { cmd: bin('codex', 'AGENT_HUB_CODEX_BIN'), env: process.env,
    args: run.sessionId ? ['exec', 'resume', '--skip-git-repo-check', '-o', last, run.sessionId, run.text] : ['exec', '--skip-git-repo-check', '-o', last, run.text] };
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

/** For Codex runs the final message is written to a side file; prefer it when present. */
export async function codexLast(id: string) { return fsp.readFile(path.join(paths().OUT, id + '.last'), 'utf8').catch(() => ''); }
