import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

// Small JSON files in AGENT_HUB_HOME (default ~/.agent-hub): runs.json, roster.json.
// Every change is one serialized read–modify–write per file:
//  - an in-process queue kept on globalThis (Next bundles each route separately, so module-level
//    state is not shared between routes in the same server process), and
//  - a <name>.lock file (pid + time) for any second process; a lock from a dead pid or older than
//    15 s is broken.
// Writes are atomic (temp file + rename). An unreadable file is moved to <name>.json.corrupt-<ts>,
// never overwritten.

const LOCK_WAIT = 5e3, LOCK_STALE = 15e3;
export const storeDir = () => process.env.AGENT_HUB_HOME || path.join(os.homedir(), '.agent-hub');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export const alive = (pid?: number) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };

type Chains = { __agentHubChains?: Map<string, Promise<void>> };
async function inProcess<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const g = globalThis as Chains;
  const chains = (g.__agentHubChains ??= new Map());
  const prev = chains.get(key) ?? Promise.resolve();
  let release!: () => void;
  chains.set(key, prev.then(() => new Promise<void>(r => { release = r; })));
  await prev;
  try { return await fn(); } finally { release(); }
}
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
      if (Date.now() > deadline) throw new Error('Agent Hub’s store is busy. Try again in a moment.');
      await sleep(10 + Math.random() * 20);
    }
  }
  try { return await fn(); } finally { await fsp.rm(lock, { force: true }); }
}

type Spec<T> = { name: string; empty: () => T; valid: (v: unknown) => v is T; beforeSave?: (data: T) => T };

async function load<T>(file: string, spec: Spec<T>): Promise<T> {
  let raw: string;
  try { raw = await fsp.readFile(file, 'utf8'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return spec.empty(); throw e; }
  try { const v = JSON.parse(raw); if (spec.valid(v)) return v; } catch { /* fall through */ }
  const aside = `${file}.corrupt-${Date.now()}`;
  await fsp.rename(file, aside);
  console.error(`[agent-hub] ${path.basename(file)} was unreadable; moved it to ${aside}`);
  return spec.empty();
}

/** One serialized read–modify–write of <name>.json. Saves only when fn changed the data. */
export async function withJson<T, R>(spec: Spec<T>, fn: (data: T) => R | Promise<R>): Promise<R> {
  const dir = storeDir(), file = path.join(dir, spec.name + '.json');
  await fsp.mkdir(dir, { recursive: true });
  return inProcess(spec.name, () => fileLock(path.join(dir, spec.name + '.lock'), async () => {
    const data = await load(file, spec);
    const before = JSON.stringify(data);
    const out = await fn(data);
    if (JSON.stringify(data) !== before) {
      const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(spec.beforeSave ? spec.beforeSave(data) : data, null, 1));
      await fsp.rename(tmp, file);
    }
    return out;
  }));
}

/** Lock-free read for display/discovery; never writes. Atomic renames mean it sees a whole file. */
export async function readJson<T>(spec: Spec<T>): Promise<T> {
  try { const v = JSON.parse(await fsp.readFile(path.join(storeDir(), spec.name + '.json'), 'utf8')); return spec.valid(v) ? v : spec.empty(); }
  catch { return spec.empty(); }
}
