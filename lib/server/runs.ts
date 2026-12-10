import 'server-only';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// A "run" is one message or summon handed to a CLI agent (Claude Code, Codex, Gemini, Antigravity)
// in the background. Runs live in <store>/runs.json and each run's output in <store>/runs/<id>.out,
// where <store> is AGENT_HUB_HOME or ~/.agent-hub. Every change to runs.json is one serialized
// read–modify–write (withRuns), so starts, completions and spawn errors can't overwrite each other.
export type Run = {
  id: string; kind: 'message' | 'summon'; agent: 'claude' | 'codex' | 'gemini' | 'antigravity'; buildingId: string; cwd: string;
  sessionId?: string; text: string; startedAt: string; pid?: number;
  status: 'running' | 'done' | 'failed'; result?: string; newSessionId?: string;
  /** message runs only: the exact agent (provider + session) the message was sent to */
  agentId?: string;
};
export type NewRun = Omit<Run, 'id' | 'startedAt' | 'status' | 'pid'>;

const KEEP = 200;          // newest finished runs kept in runs.json (running runs are never trimmed)
const START_GRACE = 15e3;  // a run with no pid after this long never started
const LOCK_WAIT = 5e3, LOCK_STALE = 15e3;

function paths() {
  const DIR = process.env.AGENT_HUB_HOME || path.join(os.homedir(), '.agent-hub');
  return { DIR, OUT: path.join(DIR, 'runs'), DB: path.join(DIR, 'runs.json'), LOCK: path.join(DIR, 'runs.lock') };
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const alive = (pid?: number) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };

/* ---------- storage ---------- */
async function load(db: string): Promise<Run[]> {
  let raw: string;
  try { raw = await fsp.readFile(db, 'utf8'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  try { const v = JSON.parse(raw); if (Array.isArray(v)) return v; } catch { /* fall through */ }
  // unreadable: set it aside (never overwrite history silently) and start a fresh list
  const aside = `${db}.corrupt-${Date.now()}`;
  await fsp.rename(db, aside);
  console.error(`[agent-hub] runs.json was unreadable; moved it to ${aside}`);
  return [];
}
async function save(db: string, runs: Run[]) {
  const cut = runs.length - KEEP;
  const kept = runs.filter((r, i) => i >= cut || r.status === 'running');
  const tmp = `${db}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(kept, null, 1));
  await fsp.rename(tmp, db); // atomic: readers see the old or the new file, never half of one
}

// In-process queue. Kept on globalThis because Next bundles each route separately, so a module-level
// variable would not be shared between /api/agents, /api/message and /api/summon in one server.
type Chain = { __agentHubRunsChain?: Promise<void> };
async function inProcess<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as Chain;
  const prev = g.__agentHubRunsChain ?? Promise.resolve();
  let release!: () => void;
  g.__agentHubRunsChain = prev.then(() => new Promise<void>(r => { release = r; }));
  await prev;
  try { return await fn(); } finally { release(); }
}
// Cross-process lock file, for a second server or a script touching the same store.
async function lockStale(lock: string) {
  try { const { pid, at } = JSON.parse(await fsp.readFile(lock, 'utf8')); return !alive(pid) || Date.now() - at > LOCK_STALE; }
  catch { const st = await fsp.stat(lock).catch(() => null); return !st || Date.now() - st.mtimeMs > LOCK_STALE; }
}
async function fileLock<T>(lock: string, fn: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + LOCK_WAIT;
  for (;;) {
    try {
      const h = await fsp.open(lock, 'wx');
      await h.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() })); await h.close();
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      if (await lockStale(lock)) { await fsp.rm(lock, { force: true }); continue; }
      if (Date.now() > deadline) throw new Error('The run store is busy. Try again in a moment.');
      await sleep(10 + Math.random() * 20);
    }
  }
  try { return await fn(); } finally { await fsp.rm(lock, { force: true }); }
}
/** One serialized read–modify–write of runs.json. Saves only when fn changed something. */
async function withRuns<T>(fn: (runs: Run[]) => T | Promise<T>): Promise<T> {
  const { DIR, DB, LOCK } = paths();
  await fsp.mkdir(DIR, { recursive: true });
  return inProcess(() => fileLock(LOCK, async () => {
    const runs = await load(DB);
    const before = JSON.stringify(runs);
    const out = await fn(runs);
    if (JSON.stringify(runs) !== before) await save(DB, runs);
    return out;
  }));
}
const patchRun = (id: string, fn: (r: Run) => void) => withRuns(runs => { const r = runs.find(x => x.id === id); if (r) fn(r); });

/** Read-only view of the store, for discovery; never blocks and never writes. */
export async function readRunsSnapshot(): Promise<Run[]> {
  try { const v = JSON.parse(await fsp.readFile(paths().DB, 'utf8')); return Array.isArray(v) ? v : []; } catch { return []; }
}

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
