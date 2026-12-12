import 'server-only';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { allBuildings } from '../towns';
import { buildingFor } from './sessions';
import { ORG_AGENT_TYPES, ORG_SKILLS, personForAgentType, personForSkill, statusOf, type OrgWork } from '../org';

// Org activity from Claude Code's own logs (read-only):
//  - each subagent dispatch is `<root>/<project>/<session>/subagents/agent-<id>.meta.json`
//    (agentType, description, model, finished) beside its transcript `agent-<id>.jsonl`;
//  - a lead or skill person is at work when the session's main log `<root>/<project>/<session>.jsonl`
//    invoked their skill (`"skill":"director"`, or the typed `/director` command).

const WINDOW_H = Number(process.env.AGENT_HUB_WINDOW_HOURS || 72);
/** a dispatch with no `finished` whose transcript moved within this long is still working */
export const ACTIVE_MS = 15 * 60e3;

type Session = { title?: string; name?: string };
type Opts = { root?: string; now?: number; windowH?: number; sessions?: Map<string, Session> };

async function readEnd(file: string, fromEnd: boolean, bytes: number): Promise<string> {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const len = Math.min(size, bytes), pos = fromEnd ? size - len : 0;
    const buf = Buffer.alloc(len); await fh.read(buf, 0, len, pos);
    return buf.toString('utf8');
  } finally { await fh.close(); }
}
const jsonLines = (s: string) => s.split('\n').flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
const textOf = (c: unknown): string => typeof c === 'string' ? c
  : Array.isArray(c) ? c.filter((x: { type?: string }) => x?.type === 'text').map((x: { text?: string }) => x.text || '').join(' ') : '';

/** The building a brief is about: its first absolute project path, else the sending session's folder. */
function projectOf(task: string, cwd: string): string {
  const p = /(\/Users\/[^\s"'`,;)]+)/.exec(task)?.[1]?.replace(/[.:]+$/, '');
  const bid = buildingFor(p || cwd);
  const bd = allBuildings().find(b => b.id === bid);
  if (bd && !bid.endsWith(':lost-found')) return bd.name;
  // a worktree named after its project, e.g. .../masjid-calendar-prayer-times → Masjid Calendar
  const base = path.basename(p || cwd);
  const wt = allBuildings().find(b => b.folders.some(f => { const fb = path.basename(f); return fb.length > 3 && !f.endsWith('-') && base.startsWith(fb + '-'); }));
  return wt?.name || base || 'Lost & Found';
}

/** done dispatches never change again: keep what was read, keyed by file + mtime */
const g = globalThis as unknown as { __orgDone?: Map<string, OrgWork> };
const DONE = (g.__orgDone ??= new Map());

const SKILL_RE = /"skill"\s*:\s*"([\w:-]+)"|<command-name>\/?([\w:-]+)<\/command-name>/g;
function skillsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(SKILL_RE)) { const s = (m[1] || m[2]).replace(/^.*:/, ''); if (ORG_SKILLS.has(s)) out.add(s); }
  return [...out];
}

export async function listOrgWork(opts: Opts = {}): Promise<OrgWork[]> {
  const root = opts.root ?? path.join(os.homedir(), '.claude/projects');
  const now = opts.now ?? Date.now(), since = now - (opts.windowH ?? WINDOW_H) * 3600e3;
  const out: OrgWork[] = [];
  let dirs: string[] = [];
  try { dirs = await fs.readdir(root); } catch { return out; }
  for (const d of dirs) {
    const pdir = path.join(root, d);
    let names: string[] = [];
    try { names = await fs.readdir(pdir); } catch { continue; }
    for (const n of names) {
      if (n.endsWith('.jsonl')) continue;
      const sub = path.join(pdir, n, 'subagents');
      const st = await fs.stat(sub).catch(() => null);
      if (!st || st.mtimeMs < since) continue; // a new dispatch adds a file, which moves the folder's mtime
      const sessionLog = path.join(pdir, n + '.jsonl');
      const skills = await sessionSkills(sessionLog);
      const sentBy = skills.includes('sahil') || skills.includes('build') ? 'Sahil' : skills.includes('director') ? "Ra'id" : opts.sessions?.get(n)?.name || 'You';
      let files: string[] = [];
      try { files = (await fs.readdir(sub)).filter(f => f.endsWith('.meta.json')); } catch { continue; }
      for (const f of files) {
        try { const w = await readDispatch(path.join(sub, f), n, sentBy, since, now); if (w) out.push(w); } catch { /* half-written file: next poll */ }
      }
    }
    // leads and skill people: sessions in the window whose main log invoked their skill
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue;
      const file = path.join(pdir, n);
      const st = await fs.stat(file).catch(() => null);
      if (!st || st.mtimeMs < since) continue;
      const sid = n.slice(0, -6);
      const skills = await sessionSkills(file);
      if (!skills.length) continue;
      const head = jsonLines(await readEnd(file, false, 64 * 1024));
      const cwd = head.find(e => typeof e.cwd === 'string')?.cwd || '';
      const startedAt = head.find(e => typeof e.timestamp === 'string')?.timestamp || new Date(st.birthtimeMs || st.mtimeMs).toISOString();
      const working = now - st.mtimeMs < ACTIVE_MS;
      for (const s of new Set(skills.map(k => personForSkill(k)?.key).filter(Boolean) as string[])) {
        out.push({ id: `skill:${sid}:${s}`, person: s, sessionId: sid, agentId: 'cc:' + sid, buildingId: buildingFor(cwd), project: projectOf('', cwd),
          task: `Main session · /${skills.find(k => personForSkill(k)?.key === s)}`, model: null, startedAt, updatedAt: new Date(st.mtimeMs).toISOString(), state: working ? 'working' : 'done', result: null, sentBy: 'You' });
      }
    }
  }
  return out;
}

/** skills a session ran. A log only grows, so after the first read only the new bytes are scanned. */
const SKILL_CACHE = ((globalThis as unknown as { __orgSkills?: Map<string, { size: number; skills: string[] }> }).__orgSkills ??= new Map());
async function sessionSkills(file: string): Promise<string[]> {
  const st = await fs.stat(file).catch(() => null);
  if (!st) return [];
  const c = SKILL_CACHE.get(file);
  if (c && c.size === st.size) return c.skills;
  const grew = !!c && c.size < st.size;
  // first read of a big log: its first 64 KB (a typed /director) and last 2 MB; then only what's new
  const from = grew ? Math.max(0, c!.size - 4096) : st.size > 2_200_000 ? st.size - 2_097_152 : 0;
  const fh = await fs.open(file, 'r');
  let text = '';
  try {
    const buf = Buffer.alloc(st.size - from); await fh.read(buf, 0, buf.length, from); text = buf.toString('utf8');
    if (!grew && from) { const h = Buffer.alloc(65536); await fh.read(h, 0, h.length, 0); text = h.toString('utf8') + '\n' + text; }
  } finally { await fh.close(); }
  const skills = [...new Set([...(grew ? c!.skills : []), ...skillsIn(text)])];
  SKILL_CACHE.set(file, { size: st.size, skills });
  return skills;
}

async function readDispatch(metaFile: string, sessionId: string, sentBy: string, since: number, now: number): Promise<OrgWork | null> {
  const meta = JSON.parse(await fs.readFile(metaFile, 'utf8')) as { agentType?: string; description?: string; model?: string; finished?: boolean };
  if (!meta.agentType || !ORG_AGENT_TYPES.has(meta.agentType)) return null;
  const transcript = metaFile.replace(/\.meta\.json$/, '.jsonl');
  const st = await fs.stat(transcript).catch(() => null);
  if (!st || st.mtimeMs < since) return null;
  const key = `${transcript}:${st.mtimeMs}`;
  if (meta.finished && DONE.has(key)) return DONE.get(key)!;
  const head = jsonLines(await readEnd(transcript, false, 64 * 1024));
  const first = head.find(e => e.type === 'user') || head[0] || {};
  const brief = textOf(first.message?.content);
  const cwd = typeof first.cwd === 'string' ? first.cwd : '';
  const state: OrgWork['state'] = meta.finished ? 'done' : now - st.mtimeMs < ACTIVE_MS ? 'working' : 'stopped';
  let result: string | null = null;
  if (state === 'done') {
    const tail = jsonLines(await readEnd(transcript, true, 48 * 1024)).reverse();
    const last = tail.find(e => e.type === 'assistant' && textOf(e.message?.content).trim());
    result = last ? statusOf(textOf(last.message.content)) : null;
  }
  const id = path.basename(metaFile, '.meta.json');
  const w: OrgWork = {
    id: `${sessionId}:${id}`, person: personForAgentType(meta.agentType)!.key, sessionId, agentId: 'cc:' + sessionId,
    buildingId: buildingFor(cwd), project: projectOf(brief, cwd), task: meta.description || brief.slice(0, 80) || meta.agentType,
    model: meta.model || null, startedAt: first.timestamp || new Date(st.birthtimeMs || st.mtimeMs).toISOString(),
    updatedAt: new Date(st.mtimeMs).toISOString(), state, result, sentBy,
  };
  if (state === 'done') DONE.set(key, w);
  return w;
}

/** Cached for a few seconds: the game and the org chart both poll it. */
let cache: { at: number; work: OrgWork[] } | null = null;
export async function orgWork(sessions?: Map<string, Session>): Promise<OrgWork[]> {
  if (cache && Date.now() - cache.at < 3000) return cache.work;
  const work = await listOrgWork({ sessions });
  cache = { at: Date.now(), work };
  return work;
}
