import 'server-only';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { allBuildings, LOST_AND_FOUND } from '../towns';
import { readRunsSnapshot } from './runs';

const execFileAsync = promisify(execFile);

export type AgentState = 'working' | 'waiting' | 'idle' | 'error';
export type AgentInfo = {
  id: string; sessionId: string; kind: 'claude' | 'codex' | 'gemini' | 'antigravity'; name: string; role: string;
  cwd: string; buildingId: string; state: AgentState; title: string; last: string; ask?: string;
  lastTool?: string; updatedAt: string; ageSec: number;
  /** false when the session can't be resumed from here (Antigravity desktop-app conversations) */
  canMessage?: boolean;
  /** the model the session itself recorded for its latest turn that finished without an error */
  model?: string;
  /** the full last reply; only returned by listAgents({ full: true }) */
  lastFull?: string;
};
const FULL_MAX = 20_000;

const HOME = os.homedir();
const WINDOW_H = Number(process.env.AGENT_HUB_WINDOW_HOURS || 72);
const NAMES = ['Ada', 'Amira', 'Bilal', 'Cleo', 'Dex', 'Elif', 'Fen', 'Hana', 'Idris', 'Iris', 'Jude', 'Kai', 'Layla', 'Musa', 'Nadia', 'Omar', 'Pia', 'Quinn', 'Rumi', 'Sami', 'Tariq', 'Uma', 'Vera', 'Walt', 'Yara', 'Zaid', 'Aziz', 'Bea', 'Cyrus', 'Dina', 'Ezra', 'Farah', 'Gus', 'Huda', 'Ilyas', 'Jana', 'Kemal', 'Lina', 'Malik', 'Noor', 'Otto', 'Rania', 'Selim', 'Tala', 'Yusuf', 'Zara', 'Basil', 'Mina'];

function hash(s: string) { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; }
const nameFor = (id: string) => NAMES[hash(id) % NAMES.length];
const clip = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/* ---------- folder → building ---------- */
const RULES = allBuildings().flatMap(bd => bd.folders.map(f => ({ id: bd.id, prefix: path.join(HOME, f), loose: f.endsWith('-'), base: path.basename(f) })))
  .sort((a, b) => b.prefix.length - a.prefix.length);
export function buildingFor(cwd: string): string {
  for (const r of RULES) {
    if (r.loose ? cwd.startsWith(r.prefix) : (cwd === r.prefix || cwd.startsWith(r.prefix + '/'))) return r.id;
  }
  // worktrees kept outside the project (e.g. ~/.codex/worktrees/<id>/<repo>) match by folder name
  const parts = cwd.split('/');
  for (const r of RULES) if (!r.loose && r.base.length > 3 && parts.includes(r.base)) return r.id;
  return LOST_AND_FOUND;
}

/* ---------- file helpers: read only the ends of big logs ---------- */
async function readSlice(file: string, fromEnd: boolean, bytes: number) {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const len = Math.min(size, bytes), pos = fromEnd ? size - len : 0;
    const buf = Buffer.alloc(len); await fh.read(buf, 0, len, pos);
    const lines = buf.toString('utf8').split('\n');
    if (fromEnd && pos > 0) lines.shift(); else if (!fromEnd && len < size) lines.pop();
    return lines.filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
  } finally { await fh.close(); }
}
type Entry = Record<string, unknown> & { type?: string; isMeta?: boolean; message?: { role?: string; content?: unknown; stop_reason?: string }; cwd?: string; isApiErrorMessage?: boolean; summary?: string };
const textOf = (content: unknown): string => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((c: { type?: string }) => c?.type === 'text').map((c: { text?: string }) => c.text || '').join(' ') : '';
const toolOf = (content: unknown): string | undefined => Array.isArray(content) ? (content.filter((c: { type?: string }) => c?.type === 'tool_use').map((c: { name?: string }) => c.name).pop()) : undefined;

/* ---------- Claude Code ---------- */
async function claudeAgents(since: number): Promise<AgentInfo[]> {
  const root = path.join(HOME, '.claude/projects');
  const out: AgentInfo[] = [];
  let dirs: string[] = [];
  try { dirs = await fs.readdir(root); } catch { return out; }
  for (const d of dirs) {
    let files: string[] = [];
    try { files = (await fs.readdir(path.join(root, d))).filter(f => f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const file = path.join(root, d, f);
      const st = await fs.stat(file).catch(() => null);
      if (!st || st.mtimeMs < since) continue;
      try { const a = await parseClaude(file, st.mtimeMs); if (a) out.push(a); } catch { /* unreadable log: skip */ }
    }
  }
  return out;
}
async function parseClaude(file: string, mtime: number): Promise<AgentInfo | null> {
  const tail = await readSlice(file, true, 256 * 1024) as Entry[];
  const msgs = tail.filter(e => (e.type === 'user' || e.type === 'assistant') && e.message);
  if (!msgs.length) return null;
  const sessionId = path.basename(file, '.jsonl');
  const cwd = [...tail].reverse().find(e => typeof e.cwd === 'string')?.cwd as string || '';
  const last = msgs[msgs.length - 1];
  const lastAsst = [...msgs].reverse().find(e => e.type === 'assistant' && textOf(e.message!.content).trim());
  const lastText = lastAsst ? textOf(lastAsst.message!.content) : '';
  const model = ([...msgs].reverse().find(e => e.type === 'assistant' && !e.isApiErrorMessage && (e.message as { model?: string })?.model && (e.message as { model?: string }).model !== '<synthetic>')?.message as { model?: string } | undefined)?.model;
  const lastTool = [...msgs].reverse().map(e => e.type === 'assistant' ? toolOf(e.message!.content) : undefined).find(Boolean);
  const ageSec = (Date.now() - mtime) / 1000;
  let state: AgentState = 'idle', ask: string | undefined;
  if (last.type === 'assistant') {
    const pendingTool = last.message!.stop_reason === 'tool_use' || !!toolOf(last.message!.content);
    if (last.isApiErrorMessage || /^API Error/i.test(lastText)) { state = 'error'; ask = clip(lastText, 200); }
    else if (pendingTool) { if (ageSec < 60) state = 'working'; else if (ageSec < 6 * 3600) { state = 'waiting'; ask = `I'm waiting for you to approve “${lastTool}” in Claude Code.`; } }
    else if (ageSec < 12 * 3600 && lastText.trim().endsWith('?')) { state = 'waiting'; ask = clip(lastText.slice(-400), 220); }
  } else if (ageSec < 300) state = 'working';
  // title: a summary line if present, else the first real prompt
  let title = (tail.find(e => e.type === 'summary')?.summary as string) || '';
  if (!title) {
    const head = await readSlice(file, false, 64 * 1024) as Entry[];
    // prompts often arrive wrapped with <system-reminder>/<command-…> blocks: drop those, keep the words
    const clean = (t: string) => t.replace(/<([a-zA-Z][\w-]*)[^>]*>[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/^Caveat:.*$/m, '').trim();
    for (const e of head) { if (e.type !== 'user' || e.isMeta) continue; const t = clean(textOf(e.message?.content)); if (t) { title = t; break; } }
  }
  return {
    id: 'cc:' + sessionId, sessionId, kind: 'claude', name: nameFor(sessionId), role: 'Claude Code', cwd,
    buildingId: buildingFor(cwd), state, ask, title: clip(title || 'Claude Code session', 90),
    last: clip(lastText, 260), lastFull: lastText.slice(0, FULL_MAX), lastTool, model, updatedAt: new Date(mtime).toISOString(), ageSec: Math.round(ageSec),
  };
}

/* ---------- Codex ---------- */
async function codexAgents(since: number): Promise<AgentInfo[]> {
  const root = path.join(HOME, '.codex/sessions');
  const out: AgentInfo[] = [];
  const days = Math.ceil(WINDOW_H / 24) + 1;
  for (let i = 0; i <= days; i++) {
    const d = new Date(Date.now() - i * 864e5);
    const dir = path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
    let files: string[] = [];
    try { files = (await fs.readdir(dir)).filter(f => f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const file = path.join(dir, f);
      const st = await fs.stat(file).catch(() => null);
      if (!st || st.mtimeMs < since) continue;
      try { const a = await parseCodex(file, st.mtimeMs); if (a) out.push(a); } catch { /* skip */ }
    }
  }
  return out;
}
type CEntry = { type?: string; payload?: Record<string, unknown> };
async function parseCodex(file: string, mtime: number): Promise<AgentInfo | null> {
  const head = await readSlice(file, false, 64 * 1024) as CEntry[];
  const meta = head.find(e => e.type === 'session_meta')?.payload;
  if (!meta) return null;
  const sessionId = String(meta.id || meta.session_id || path.basename(file, '.jsonl'));
  const cwd = String(meta.cwd || '');
  const firstUser = head.find(e => e.type === 'event_msg' && e.payload?.type === 'user_message')?.payload?.message as string | undefined;
  const tail = await readSlice(file, true, 128 * 1024) as CEntry[];
  const events = tail.filter(e => e.type === 'event_msg').map(e => e.payload || {});
  const lastStart = events.map(p => p.type).lastIndexOf('task_started');
  const lastDone = events.map(p => p.type).lastIndexOf('task_complete');
  const lastMsg = (events.filter(p => p.type === 'task_complete').pop()?.last_agent_message as string) || (events.filter(p => p.type === 'agent_message').pop()?.message as string) || '';
  const { model, failure } = await codexTurnsOf(file, mtime, [...head, ...tail]);
  const ageSec = (Date.now() - mtime) / 1000;
  let state: AgentState = 'idle', ask: string | undefined;
  if (lastStart > lastDone && ageSec < 300) state = 'working';
  else if (lastDone > lastStart && failure) { state = 'error'; ask = clip(`My last turn failed: ${failure}`, 400); }
  else if (ageSec < 12 * 3600 && lastMsg.trim().endsWith('?')) { state = 'waiting'; ask = clip(lastMsg.slice(-400), 220); }
  return {
    id: 'cx:' + sessionId, sessionId, kind: 'codex', name: nameFor(sessionId), role: 'Codex', cwd,
    buildingId: buildingFor(cwd), state, ask, title: clip(firstUser || 'Codex session', 90), last: clip(lastMsg, 260),
    lastFull: lastMsg.slice(0, FULL_MAX), model,
    updatedAt: new Date(mtime).toISOString(), ageSec: Math.round(ageSec),
  };
}


/**
 * Which model really ran: each turn's turn_context names the model it asked for, and its task_complete
 * says whether it failed. Only a turn that finished without an error confirms its model.
 */
export function codexTurns(entries: CEntry[]): { model?: string; failure?: string; unmatched?: boolean } {
  const asked = new Map<string, string>();
  let model: string | undefined, failure: string | undefined, unmatched = false;
  for (const e of entries) {
    const p = e.payload || {};
    if (e.type === 'turn_context' && typeof p.model === 'string') asked.set(String(p.turn_id), p.model);
    if (e.type === 'event_msg' && p.type === 'task_complete') {
      const err = p.error as { message?: string } | undefined;
      if (err) failure = readableError(err.message || 'unknown error');
      else { failure = undefined; const m = asked.get(String(p.turn_id)); unmatched = !m; model = m ?? model; }
    }
  }
  return { model, failure, unmatched };
}

// A long turn pushes its turn_context out of the tail we read. Then read the whole log for just those
// lines — once per change of the file (this module's copy of the cache is enough).
const turnsCache = new Map<string, { mtime: number; turns: ReturnType<typeof codexTurns> }>();
async function codexTurnsOf(file: string, mtime: number, seen: CEntry[]) {
  const quick = codexTurns(seen);
  if (!quick.unmatched) return quick;
  const hit = turnsCache.get(file);
  if (hit && hit.mtime === mtime) return hit.turns;
  const lines = (await fs.readFile(file, 'utf8').catch(() => '')).split('\n').filter(l => l.includes('"turn_context"') || l.includes('"task_complete"'));
  const turns = codexTurns(lines.flatMap(l => { try { return [JSON.parse(l) as CEntry]; } catch { return []; } }));
  turnsCache.set(file, { mtime, turns });
  return turns;
}
function readableError(msg: string) {
  try { const j = JSON.parse(msg); return String(j?.error?.message || j?.message || msg); } catch { return msg; }
}

/* ---------- Gemini CLI ---------- */
// Chats live in ~/.gemini/tmp/<project>/chats/session-*.jsonl; <project>/.project_root holds the folder.
type GEntry = { type?: string; sessionId?: string; content?: unknown; model?: string; $set?: { summary?: string } };
async function geminiAgents(since: number): Promise<AgentInfo[]> {
  const root = path.join(HOME, '.gemini/tmp');
  const out: AgentInfo[] = [];
  let projects: string[] = [];
  try { projects = await fs.readdir(root); } catch { return out; }
  for (const p of projects) {
    const cwd = (await fs.readFile(path.join(root, p, '.project_root'), 'utf8').catch(() => '')).trim();
    let files: string[] = [];
    try { files = (await fs.readdir(path.join(root, p, 'chats'))).filter(f => f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const file = path.join(root, p, 'chats', f);
      const st = await fs.stat(file).catch(() => null);
      if (!st || st.mtimeMs < since || !cwd) continue;
      try { const a = await parseGemini(file, st.mtimeMs, cwd); if (a) out.push(a); } catch { /* skip */ }
    }
  }
  return out;
}
async function parseGemini(file: string, mtime: number, cwd: string): Promise<AgentInfo | null> {
  const head = await readSlice(file, false, 64 * 1024) as GEntry[];
  const sessionId = head.find(e => e.sessionId)?.sessionId;
  if (!sessionId) return null;
  const tail = await readSlice(file, true, 256 * 1024) as GEntry[];
  const turns = [...head, ...tail].filter(e => e.type === 'user' || e.type === 'gemini' || e.type === 'error');
  if (!turns.length) return null;
  const last = turns[turns.length - 1];
  const lastGem = [...turns].reverse().find(e => e.type === 'gemini' && typeof e.content === 'string' && e.content.trim());
  const lastText = (lastGem?.content as string) || '';
  const firstUser = turns.find(e => e.type === 'user');
  const summary = [...tail].reverse().find(e => e.$set?.summary)?.$set?.summary;
  const ageSec = (Date.now() - mtime) / 1000;
  let state: AgentState = 'idle', ask: string | undefined;
  if (last.type === 'error') { state = 'error'; ask = clip(String(last.content || 'Gemini hit an error.'), 200); }
  else if (last.type === 'user' && ageSec < 300) state = 'working';
  else if (last.type === 'gemini' && ageSec < 60) state = 'working';
  else if (ageSec < 12 * 3600 && lastText.trim().endsWith('?')) { state = 'waiting'; ask = clip(lastText.slice(-400), 220); }
  return {
    id: 'gm:' + sessionId, sessionId, kind: 'gemini', name: nameFor(sessionId), role: 'Gemini', cwd,
    buildingId: buildingFor(cwd), state, ask, title: clip(summary || textOf(firstUser?.content) || 'Gemini session', 90),
    last: clip(lastText, 260), lastFull: lastText.slice(0, FULL_MAX), updatedAt: new Date(mtime).toISOString(), ageSec: Math.round(ageSec),
    // the model Gemini recorded on its latest reply (confirms what actually ran)
    model: [...turns].reverse().find(e => e.type === 'gemini' && typeof e.model === 'string')?.model,
  };
}

/* ---------- Antigravity ---------- */
// Summaries live in ~/.gemini/antigravity/conversation_summaries.db (SQLite, read-only);
// turn logs live in ~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl.
type AgRow = {
  conversation_id: string; title: string; preview: string; last_modified_time: string;
  workspace_uris: string; status: string; not_fully_idle: number;
};
type AgEntry = { type?: string; status?: string; content?: string; tool_calls?: Array<{ name?: string }> };

function cwdFromUris(raw: string): string {
  if (!raw) return '';
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return '';
    for (const u of arr) {
      if (typeof u === 'string' && u.startsWith('file://')) {
        try { return fileURLToPath(u); } catch { /* skip malformed URI */ }
      }
    }
  } catch { /* ignore */ }
  return '';
}

function cleanUserPrompt(content?: string): string {
  if (!content) return '';
  const m = content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  const raw = m ? m[1] : content.replace(/<([a-zA-Z][\w-]*)[^>]*>[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ');
  return raw.trim();
}

type AgSource = { id: string; transcript: string; mtime: number; cwd: string; title: string; status: string; notIdle: boolean; canMessage: boolean };
async function antigravityAgent(src: AgSource): Promise<AgentInfo | null> {
  const tail = await readSlice(src.transcript, true, 256 * 1024).catch(() => []) as AgEntry[];
  const lastAsst = [...tail].reverse().find(e => e.type === 'PLANNER_RESPONSE' && typeof e.content === 'string' && e.content.trim());
  const lastText = lastAsst?.content || '';
  const lastTool = [...tail].reverse().find(e => e.type === 'PLANNER_RESPONSE' && Array.isArray(e.tool_calls) && e.tool_calls.length)?.tool_calls?.at(-1)?.name;
  const lastEntry = tail[tail.length - 1];
  let title = src.title;
  if (!title) {
    const head = await readSlice(src.transcript, false, 64 * 1024).catch(() => []) as AgEntry[];
    title = cleanUserPrompt(head.find(e => e.type === 'USER_INPUT')?.content);
  }
  if (!title && !lastText && !tail.length) return null;
  const ageSec = (Date.now() - src.mtime) / 1000;
  const statusUpper = src.status.toUpperCase();
  let state: AgentState = 'idle', ask: string | undefined;
  if ((statusUpper.includes('RUNNING') || src.notIdle) && ageSec < 600) state = 'working';
  else if (statusUpper.includes('ERROR') || lastEntry?.type === 'ERROR' || lastEntry?.status === 'ERROR') {
    state = 'error'; ask = clip(lastText || 'Antigravity hit an error.', 200);
  } else if (statusUpper.includes('WAITING') || lastEntry?.status === 'WAITING') {
    state = 'waiting'; ask = clip(lastText.slice(-400) || 'Antigravity is waiting for your input.', 220);
  } else if (lastEntry?.type === 'USER_INPUT' && ageSec < 300) state = 'working';
  else if (ageSec < 12 * 3600 && lastText.trim().endsWith('?')) { state = 'waiting'; ask = clip(lastText.slice(-400), 220); }
  return {
    id: 'ag:' + src.id, sessionId: src.id, kind: 'antigravity', name: nameFor(src.id), role: 'Antigravity', cwd: src.cwd,
    buildingId: buildingFor(src.cwd), state, ask, title: clip(title || 'Antigravity session', 90),
    last: clip(lastText, 260), lastFull: lastText.slice(0, FULL_MAX), lastTool, updatedAt: new Date(src.mtime).toISOString(), ageSec: Math.round(ageSec), canMessage: src.canMessage,
  };
}

/** Conversations from the Antigravity desktop app. Shown, but replied to in the app (the CLI keeps a separate store). */
async function antigravityAppAgents(since: number): Promise<AgentInfo[]> {
  const root = path.join(HOME, '.gemini/antigravity');
  const db = path.join(root, 'conversation_summaries.db');
  const sql = "SELECT conversation_id, title, preview, last_modified_time, workspace_uris, status, not_fully_idle FROM conversation_summaries WHERE parent_conversation_id = '' AND killed = 0 ORDER BY last_modified_time DESC LIMIT 100;";
  let rows: AgRow[] = [];
  try {
    // immutable read-only URI: a plain -readonly open fails (SQLITE_CANTOPEN) when the app isn't holding the
    // WAL files open, because a read-only reader can't create them. Immutable never writes or locks.
    const uri = `file:${encodeURI(db)}?mode=ro&immutable=1`;
    const { stdout } = await execFileAsync('sqlite3', ['-json', uri, sql], { maxBuffer: 4 * 1024 * 1024 });
    rows = stdout.trim() ? JSON.parse(stdout) : [];
  } catch { return []; }
  const out: AgentInfo[] = [];
  for (const row of rows) {
    const mtime = Date.parse(String(row.last_modified_time || '').replace(' ', 'T'));
    if (!Number.isFinite(mtime) || mtime < since) continue;
    const a = await antigravityAgent({
      id: row.conversation_id, transcript: path.join(root, 'brain', row.conversation_id, '.system_generated/logs/transcript.jsonl'),
      mtime, cwd: cwdFromUris(row.workspace_uris), title: (row.title || row.preview || '').trim(),
      status: String(row.status || ''), notIdle: row.not_fully_idle === 1, canMessage: false,
    });
    if (a) out.push(a);
  }
  return out;
}

/**
 * Conversations from the Antigravity CLI (`agy`), including ones Agent Hub summoned. They live in
 * ~/.gemini/antigravity-cli/brain/<id>/…/transcript.jsonl. The folder comes from Agent Hub's own run
 * records first, then agy's cache/last_conversations.json (folder → latest conversation).
 */
async function antigravityCliAgents(since: number): Promise<AgentInfo[]> {
  const root = path.join(HOME, '.gemini/antigravity-cli');
  let ids: string[] = [];
  try { ids = await fs.readdir(path.join(root, 'brain')); } catch { return []; }
  const cwdById = new Map<string, string>();
  try {
    const last = JSON.parse(await fs.readFile(path.join(root, 'cache/last_conversations.json'), 'utf8')) as Record<string, string>;
    for (const [dir, id] of Object.entries(last)) if (typeof id === 'string') cwdById.set(id, dir);
  } catch { /* no cache yet */ }
  for (const r of await readRunsSnapshot()) {
    if (r.agent !== 'antigravity') continue;
    for (const id of [r.newSessionId, r.sessionId]) if (id) cwdById.set(id, r.cwd);
  }
  const out: AgentInfo[] = [];
  for (const id of ids) {
    const transcript = path.join(root, 'brain', id, '.system_generated/logs/transcript.jsonl');
    const st = await fs.stat(transcript).catch(() => null);
    if (!st || st.mtimeMs < since) continue;
    const a = await antigravityAgent({ id, transcript, mtime: st.mtimeMs, cwd: cwdById.get(id) || '', title: '', status: '', notIdle: false, canMessage: true });
    if (a) out.push(a);
  }
  return out;
}

async function antigravityAgents(since: number): Promise<AgentInfo[]> {
  const [cli, app] = await Promise.all([antigravityCliAgents(since), antigravityAppAgents(since)]);
  const seen = new Set(cli.map(a => a.id)); // a conversation in both stores: the CLI copy can be messaged
  return [...cli, ...app.filter(a => !seen.has(a.id))];
}

export async function listAgents(opts: { full?: boolean } = {}): Promise<AgentInfo[]> {
  const since = Date.now() - WINDOW_H * 3600e3;
  const [cc, cx, gm, agy] = await Promise.all([claudeAgents(since), codexAgents(since), geminiAgents(since), antigravityAgents(since)]);
  const all = [...cc, ...cx, ...gm, ...agy].sort((x, y) => x.ageSec - y.ageSec);
  // stable, unique first names: on a clash, walk forward through the name list
  const taken = new Set<string>();
  for (const ag of [...all].sort((x, y) => x.id.localeCompare(y.id))) {
    let i = hash(ag.sessionId) % NAMES.length, n = 0;
    while (taken.has(NAMES[i]) && n++ < NAMES.length) i = (i + 1) % NAMES.length;
    ag.name = taken.has(NAMES[i]) ? `${NAMES[i]} ${ag.sessionId.slice(0, 3)}` : NAMES[i];
    taken.add(ag.name);
  }
  if (!opts.full) for (const ag of all) delete ag.lastFull; // polled every few seconds: keep it small
  return all;
}
