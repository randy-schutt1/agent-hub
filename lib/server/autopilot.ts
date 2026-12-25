import 'server-only';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { storeDir } from './store';
import { jobpilotDir } from './jobpilot';

// JobPilot's own Autopilot, driven over its local-only route (POST /api/agent/autopilot, JobPilot
// binds 127.0.0.1:3004). Agent Hub never fills or submits a form itself: "apply" makes Autopilot open
// each job in its Chrome profile, fill it and stop; "submit" makes Autopilot press Submit, which it
// does only on a filled tab and marks Applied only when the site confirms.

export type ApplyReport = { applicationId: string; title: string; company: string; url: string; status: 'ready' | 'needs-you' | 'failed'; filled: number; filledByAi: number; needsYou: string[]; unanswered: string[]; error?: string };
export type SubmitResult = { applicationId: string; outcome: 'submitted' | 'rejected' | 'captcha' | 'no-tab' | 'no-button' | 'unconfirmed'; detail: string };

export const jobpilotLocal = () => process.env.AGENT_HUB_JOBPILOT_LOCAL || 'http://127.0.0.1:3004';

async function up(): Promise<boolean> {
  try { await fetch(jobpilotLocal(), { signal: AbortSignal.timeout(4000), redirect: 'manual' }); return true; } catch { return false; }
}

/** JobPilot must be running for Autopilot: start it with its own start.sh when it isn't, and wait up to 3 minutes. */
export async function ensureJobPilot(): Promise<void> {
  if (await up()) return;
  const script = path.join(jobpilotDir(), 'start.sh');
  if (!fs.existsSync(script)) throw new Error(`JobPilot isn’t running and ${script} doesn’t exist.`);
  await fsp.mkdir(path.join(storeDir(), 'team'), { recursive: true });
  const log = fs.openSync(path.join(storeDir(), 'team', 'jobpilot.log'), 'a');
  const child = spawn(script, [], { cwd: jobpilotDir(), detached: true, stdio: ['ignore', log, log] });
  child.unref(); fs.closeSync(log);
  for (const end = Date.now() + 180e3; Date.now() < end;) {
    await new Promise(r => setTimeout(r, 3000));
    if (await up()) return;
  }
  throw new Error(`JobPilot didn’t come up at ${jobpilotLocal()} within 3 minutes (log: ${path.join(storeDir(), 'team', 'jobpilot.log')}).`);
}

/**
 * POST JSON and wait up to `ms` for the whole answer. Node's built-in fetch gives up after 5 minutes
 * without response headers ("fetch failed"), and Autopilot only answers once every form is filled, which
 * takes longer for a full run. node:http has no such limit; only this deadline applies.
 */
function postJson(url: string, body: unknown, ms: number): Promise<{ ok: boolean; status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const payload = JSON.stringify(body);
    const req = http.request({ hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agent-hub': '1', 'content-length': Buffer.byteLength(payload) } }, res => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { clearTimeout(timer); const status = res.statusCode || 0; resolve({ ok: status >= 200 && status < 300, status, text: Buffer.concat(chunks).toString('utf8') }); });
      res.on('error', e => { clearTimeout(timer); reject(e); });
    });
    const timer = setTimeout(() => req.destroy(new Error(`no answer within ${Math.round(ms / 60e3)} minutes`)), ms);
    req.on('error', e => { clearTimeout(timer); reject(e); });
    req.end(payload);
  });
}

async function call<T>(op: 'apply' | 'submit' | 'status' | 'confirm' | 'outcome', ids?: string[], extra: Record<string, unknown> = {}): Promise<T> {
  const r = await postJson(`${jobpilotLocal()}/api/agent/autopilot`, { op, ...(ids ? { ids } : {}), ...extra }, 45 * 60e3); // filling forms takes minutes per job
  const text = r.text;
  let j: { ok?: boolean; data?: T; error?: string } = {};
  try { j = JSON.parse(text); } catch { /* not JSON */ }
  if (!r.ok || j.ok === false) throw new Error(`JobPilot Autopilot ${op} failed (${r.status}): ${j.error || text.slice(0, 300)}`);
  return (j.data ?? j) as T;
}

export const autopilotApply = (ids: string[]) => call<{ reports: ApplyReport[]; warnings: string[] }>('apply', ids);
export const autopilotSubmit = (ids: string[]) => call<{ results: SubmitResult[] }>('submit', ids);

export type ConfirmResult = { applicationId: string; outcome: 'submitted' | 'open' | 'no-tab' | string; detail: string };
/** Jobs Randy finished by hand in a filled tab: JobPilot moves the confirmed ones to Applied. */
export const autopilotConfirm = (ids: string[]) => call<{ results: ConfirmResult[] }>('confirm', ids);

export type Outcome = { id: string; status: string; evidence: string };
/** What employers' emails said: JobPilot moves sent, still-open jobs forward and keeps the evidence on the timeline. */
export async function recordOutcomes(outcomes: Outcome[]) {
  await ensureJobPilot();
  return call<{ results: { id: string; from: string; to: string; changed: boolean }[] }>('outcome', undefined, { outcomes });
}

/**
 * Gmail search in JobPilot's Apply browser (read-only; that browser must be signed in to Gmail).
 * Null when Gmail isn't signed in there or JobPilot can't be reached.
 */
export async function gmailSearch(q: string): Promise<string[] | null> {
  try {
    const r = await fetch(`${jobpilotLocal()}/api/autopilot/inbox?q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(60e3) });
    const j = await r.json() as { signedIn?: boolean; rows?: string[] };
    return r.ok && j.signedIn ? (j.rows ?? []) : null;
  } catch { return null; }
}
