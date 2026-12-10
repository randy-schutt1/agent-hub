import 'server-only';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// A "run" is one message or summon handed to the Claude Code / Codex CLI in the background.
// Runs live in ~/.agent-hub/runs.json (rewritten after every change) and each run's output in
// ~/.agent-hub/runs/<id>.out, so nothing is lost if the dev server restarts mid-run.
export type Run = {
  id: string; kind: 'message' | 'summon'; agent: 'claude' | 'codex' | 'gemini' | 'antigravity'; buildingId: string; cwd: string;
  sessionId?: string; text: string; startedAt: string; pid?: number;
  status: 'running' | 'done' | 'failed'; result?: string; newSessionId?: string;
};

const DIR = path.join(os.homedir(), '.agent-hub');
const OUT = path.join(DIR, 'runs');
const DB = path.join(DIR, 'runs.json');

async function load(): Promise<Run[]> { try { return JSON.parse(await fsp.readFile(DB, 'utf8')); } catch { return []; } }
async function save(runs: Run[]) {
  await fsp.mkdir(DIR, { recursive: true });
  const tmp = DB + '.tmp'; await fsp.writeFile(tmp, JSON.stringify(runs.slice(-200), null, 1)); await fsp.rename(tmp, DB);
}
const alive = (pid?: number) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };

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

export async function listRuns(): Promise<Run[]> {
  const runs = await load();
  let changed = false;
  for (const r of runs) {
    if (r.status !== 'running' || alive(r.pid)) continue;
    const raw = (r.agent === 'codex' && await codexLast(r.id)) || await fsp.readFile(path.join(OUT, r.id + '.out'), 'utf8').catch(() => '');
    Object.assign(r, parseOutput(r, raw)); changed = true;
  }
  if (changed) await save(runs);
  return runs;
}

export async function startRun(input: Omit<Run, 'id' | 'startedAt' | 'status' | 'pid'>): Promise<Run> {
  await fsp.mkdir(OUT, { recursive: true });
  if (!fs.existsSync(input.cwd)) throw new Error(`Folder not found: ${input.cwd}`);
  const run: Run = { ...input, id: randomUUID().slice(0, 8), startedAt: new Date().toISOString(), status: 'running' };
  const outFile = path.join(OUT, run.id + '.out');
  const fd = fs.openSync(outFile, 'w');
  const mode = process.env.AGENT_HUB_PERMISSION_MODE; // optional; unset = the CLI's own default
  let cmd: string, args: string[];
  if (run.agent === 'claude') {
    cmd = 'claude';
    args = ['-p', run.text, '--output-format', 'json', ...(run.sessionId ? ['--resume', run.sessionId] : []), ...(mode ? ['--permission-mode', mode] : [])];
  } else if (run.agent === 'gemini') {
    // a new Gemini session gets an id we choose, so it can be found and resumed later
    const gmode = process.env.AGENT_HUB_GEMINI_APPROVAL_MODE; // optional; unset = Gemini's own default
    cmd = 'gemini';
    args = ['-p', run.text, '-o', 'json', ...(run.sessionId ? ['--resume', run.sessionId] : ['--session-id', (run.newSessionId = randomUUID())]), ...(gmode ? ['--approval-mode', gmode] : [])];
  } else if (run.agent === 'antigravity') {
    const amode = process.env.AGENT_HUB_AGY_MODE; // optional; unset = agy's own default
    const amodel = process.env.AGENT_HUB_AGY_MODEL; // optional; unset = agy's own default
    cmd = agyBin();
    args = [
      '-p', run.text, '--output-format', 'json',
      ...(run.sessionId ? ['--conversation', run.sessionId] : []),
      ...(amode ? ['--mode', amode] : []),
      ...(amodel ? ['--model', amodel] : []),
    ];
  } else {
    const last = path.join(OUT, run.id + '.last');
    cmd = 'codex';
    args = run.sessionId ? ['exec', 'resume', '--skip-git-repo-check', '-o', last, run.sessionId, run.text] : ['exec', '--skip-git-repo-check', '-o', last, run.text];
  }
  const child = spawn(cmd, args, { cwd: run.cwd, detached: true, stdio: ['ignore', fd, fd], env: run.agent === 'gemini' ? await geminiEnv() : process.env });
  fs.closeSync(fd);
  run.pid = child.pid;
  child.on('error', async (e: NodeJS.ErrnoException) => {
    const runs = await load(); const r = runs.find(x => x.id === run.id);
    if (r) {
      r.status = 'failed';
      r.result = (run.agent === 'antigravity' && e.code === 'ENOENT')
        ? 'Antigravity CLI (agy) is not installed. Install it with: curl -fsSL https://antigravity.google/cli/install.sh | bash'
        : String(e.message);
      await save(runs);
    }
  });
  child.unref();
  const runs = await load(); runs.push(run); await save(runs);
  return run;
}

/**
 * Gemini CLI picks its sign-in from ~/.gemini/settings.json before it looks at the environment, and
 * Google sign-in for individuals is refused by the CLI now. When GEMINI_API_KEY is set (.env.local),
 * runs started here get a system-settings file that selects API-key auth — for these runs only;
 * the user's own Gemini settings are never edited.
 */
async function geminiEnv(): Promise<NodeJS.ProcessEnv> {
  if (!process.env.GEMINI_API_KEY) return process.env;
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
export async function codexLast(id: string) { return fsp.readFile(path.join(OUT, id + '.last'), 'utf8').catch(() => ''); }
