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
  id: string; kind: 'message' | 'summon'; agent: 'claude' | 'codex'; buildingId: string; cwd: string;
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
  } else {
    const last = path.join(OUT, run.id + '.last');
    cmd = 'codex';
    args = run.sessionId ? ['exec', 'resume', '--skip-git-repo-check', '-o', last, run.sessionId, run.text] : ['exec', '--skip-git-repo-check', '-o', last, run.text];
  }
  const child = spawn(cmd, args, { cwd: run.cwd, detached: true, stdio: ['ignore', fd, fd], env: process.env });
  fs.closeSync(fd);
  run.pid = child.pid;
  child.on('error', async e => { const runs = await load(); const r = runs.find(x => x.id === run.id); if (r) { r.status = 'failed'; r.result = String(e.message); await save(runs); } });
  child.unref();
  const runs = await load(); runs.push(run); await save(runs);
  return run;
}

/** For Codex runs the final message is written to a side file; prefer it when present. */
export async function codexLast(id: string) { return fsp.readFile(path.join(OUT, id + '.last'), 'utf8').catch(() => ''); }
