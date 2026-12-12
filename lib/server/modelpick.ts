import 'server-only';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isModelId, resolveModel, type ModelOption, type ModelsReport, type PickProvider, type ProviderModels } from '../models';

const run = promisify(execFile);
const HOME = os.homedir();
const CACHE_MS = 10 * 60e3;

/** Agent Hub's own default per CLI, from .env.local. Never written anywhere. */
export function hubDefault(p: PickProvider): string | undefined {
  const v = process.env[{ claude: 'AGENT_HUB_CLAUDE_MODEL', codex: 'AGENT_HUB_CODEX_MODEL', gemini: 'AGENT_HUB_GEMINI_MODEL', antigravity: 'AGENT_HUB_AGY_MODEL' }[p]]?.trim();
  return v || undefined;
}

/* ---------- Codex: the account's own catalog ---------- */
type CodexModel = { slug?: string; display_name?: string; visibility?: string; description?: string };
/** The models Codex lists for selection (`visibility: "list"`), in Codex's order. */
export function parseCodexCatalog(json: string): ModelOption[] {
  const d = JSON.parse(json);
  const ms: CodexModel[] = Array.isArray(d) ? d : Array.isArray(d?.models) ? d.models : [];
  return ms.filter(m => m.slug && m.visibility === 'list').map(m => ({ id: m.slug!, label: m.display_name || m.slug, note: m.description?.slice(0, 80) }));
}
async function codexModels(): Promise<ProviderModels> {
  const bin = process.env.AGENT_HUB_CODEX_BIN || 'codex';
  try {
    // `codex debug models` prints the catalog Codex fetched for the signed-in account
    const { stdout } = await run(bin, ['debug', 'models'], { timeout: 20e3, maxBuffer: 8 * 1024 * 1024 });
    const models = parseCodexCatalog(stdout);
    if (!models.length) throw new Error('Codex listed no selectable models.');
    return { verified: true, source: 'your Codex account’s model list (codex debug models)', models, hubDefault: hubDefault('codex') ?? null };
  } catch (e) {
    return { verified: false, source: 'Codex didn’t list its models — type a model id', models: [], hubDefault: hubDefault('codex') ?? null, error: (e as Error).message.slice(0, 200) };
  }
}

/* ---------- Claude / Gemini: models that actually ran on this Mac ---------- */
type Seen = Map<string, number>; // model → last time it ran (ms)
const note = (at: number) => `ran here ${new Date(at).toISOString().slice(0, 10)}`;
const seenToOptions = (seen: Seen): ModelOption[] => [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id, at]) => ({ id, note: note(at) }));
async function tailLines(file: string, bytes: number): Promise<string[]> {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat(); const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len); await fh.read(buf, 0, len, size - len);
    return buf.toString('utf8').split('\n');
  } finally { await fh.close(); }
}
function remember(seen: Seen, model: unknown, at: number) {
  if (typeof model !== 'string' || !isModelId(model) || model.startsWith('<')) return;
  if ((seen.get(model) ?? 0) < at) seen.set(model, at);
}
async function claudeSeen(since: number): Promise<Seen> {
  const seen: Seen = new Map(), root = path.join(HOME, '.claude/projects');
  for (const d of await fs.readdir(root).catch(() => [] as string[])) {
    for (const f of (await fs.readdir(path.join(root, d)).catch(() => [] as string[])).filter(x => x.endsWith('.jsonl'))) {
      const file = path.join(root, d, f), st = await fs.stat(file).catch(() => null);
      if (!st || st.mtimeMs < since) continue;
      for (const line of await tailLines(file, 128 * 1024).catch(() => [])) {
        if (!line.includes('"model"') || line.includes('"isApiErrorMessage":true')) continue;
        try { const e = JSON.parse(line); if (e.type === 'assistant') remember(seen, e.message?.model, Date.parse(e.timestamp) || st.mtimeMs); } catch { /* partial line */ }
      }
    }
  }
  return seen;
}
async function geminiSeen(since: number): Promise<Seen> {
  const seen: Seen = new Map(), root = path.join(HOME, '.gemini/tmp');
  for (const p of await fs.readdir(root).catch(() => [] as string[])) {
    for (const f of (await fs.readdir(path.join(root, p, 'chats')).catch(() => [] as string[])).filter(x => x.endsWith('.jsonl'))) {
      const file = path.join(root, p, 'chats', f), st = await fs.stat(file).catch(() => null);
      if (!st || st.mtimeMs < since) continue;
      for (const line of await tailLines(file, 256 * 1024).catch(() => [])) {
        if (!line.includes('"model"')) continue;
        try { const e = JSON.parse(line); if (e.type === 'gemini') remember(seen, e.model, Date.parse(e.timestamp) || st.mtimeMs); } catch { /* partial line */ }
      }
    }
  }
  return seen;
}

/* ---------- Antigravity: models from `agy models` ---------- */
export function parseAgyModels(text: string): ModelOption[] {
  const out: ModelOption[] = [];
  const seen = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || !line.includes('\t')) continue;
    const [idRaw, ...rest] = line.split('\t');
    const id = idRaw.trim();
    const label = rest.join(' ').trim();
    if (!isModelId(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, ...(label && label !== id ? { label } : {}) });
  }
  return out;
}
function agyBin(): string {
  if (process.env.AGENT_HUB_AGY_BIN) return process.env.AGENT_HUB_AGY_BIN;
  const local = path.join(HOME, '.local/bin/agy');
  return existsSync(local) ? local : 'agy';
}
async function agyModels(): Promise<ProviderModels> {
  try {
    const { stdout } = await run(agyBin(), ['models'], { timeout: 15e3, maxBuffer: 2 * 1024 * 1024 });
    const models = parseAgyModels(stdout);
    if (!models.length) throw new Error('Antigravity listed no models.');
    return { verified: false, source: 'models offered by Antigravity (agy models); or type an id.', models, hubDefault: hubDefault('antigravity') ?? null };
  } catch (e) {
    return { verified: false, source: 'Antigravity didn’t list its models — type a model id.', models: [], hubDefault: hubDefault('antigravity') ?? null, error: (e as Error).message.slice(0, 200) };
  }
}

let cache: { at: number; report: ModelsReport } | null = null;
/** What each picker offers. Cached for 10 minutes; `fresh` forces a re-check. */
export async function listModels(fresh = false): Promise<ModelsReport> {
  if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.report;
  const since = Date.now() - 60 * 864e5; // models seen in the last 60 days
  const [codex, cl, gm, antigravity] = await Promise.all([codexModels(), claudeSeen(since), geminiSeen(since), agyModels()]);
  const report: ModelsReport = {
    codex,
    claude: { verified: false, source: 'Claude Code can’t list the models your account allows. These ran on this Mac; or type an id (e.g. an alias like “opus”).', models: seenToOptions(cl), hubDefault: hubDefault('claude') ?? null },
    gemini: { verified: false, source: 'Gemini CLI can’t list your models. These ran on this Mac; or type an id.', models: seenToOptions(gm), hubDefault: hubDefault('gemini') ?? null },
    antigravity,
  };
  cache = { at: Date.now(), report };
  return report;
}

export class ModelError extends Error { status = 400; }
/**
 * Resolve the model for one run (run → agent default → Hub default → CLI default) and check it.
 * A per-run or agent choice must be a safe id; for Codex, when the account's list is known, it must be on it.
 */
export async function pickModel(p: PickProvider, perRun: unknown, agentDefault?: string | null) {
  if (perRun !== undefined && perRun !== null && perRun !== '' && !isModelId(perRun)) throw new ModelError('That model id has characters a CLI model name can’t have.');
  const r = resolveModel(perRun as string | undefined, agentDefault, hubDefault(p));
  if (p === 'codex' && r.model && (r.source === 'run' || r.source === 'agent')) {
    const cat = await listModels();
    if (cat.codex.verified && !cat.codex.models.some(m => m.id === r.model)) {
      throw new ModelError(`“${r.model}” isn’t on your Codex account’s model list. Choose one from the list.`);
    }
  }
  return r;
}

/** Model fields for a new run of any CLI. */
export async function modelFields(provider: string, perRun: unknown, agentDefaults?: Partial<Record<PickProvider, string>>) {
  if (provider !== 'claude' && provider !== 'codex' && provider !== 'gemini' && provider !== 'antigravity') return {};
  const r = await pickModel(provider, perRun, agentDefaults?.[provider]);
  return { model: r.model, modelSource: r.source };
}
