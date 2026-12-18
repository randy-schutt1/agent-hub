import 'server-only';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { alive, readJson, storeDir, withJson } from './store';
import { listRuns, patchRun, type RoutineRunInfo } from './runs';
import type { Provider } from '../attribution';
import { capPerSpeaker, channelKey, parseJson3, pickCaptions, sourceKey, type Candidate, type ChannelObservation, type ChannelRecord, type Segment, type TranscriptKind } from '../scout';

// The Scout's media work, between its two model runs (kinds/dawah-scout.ts). After the search run,
// Agent Hub opens every link itself with yt-dlp (title, channel, date, length and captions come from
// the page, never from the model), and queues Kreyòl recordings without real captions for our Kreyòl
// speech model, one at a time, in the background. When nothing is left to fetch or transcribe, the
// excerpt run starts on the same conversation. State lives in <store>/scout/batches.json and each
// recording's files in <store>/scout/media/<key>/, written as they finish, so a restart loses nothing.

const exec = promisify(execFile);

export type Item = {
  key: string; url: string; candidate: Candidate; dir: string;
  title: string; channel: string | null; channelId?: string | null; channelUrl?: string | null; published: string | null; durationMin: number | null; platform: string; lang: string | null;
  transcript: TranscriptKind;
  /** ready: has words (or never will); queued/transcribing: waiting on the Kreyòl model; failed/skipped: no words, with a note */
  state: 'ready' | 'queued' | 'transcribing' | 'failed' | 'skipped';
  note?: string; pid?: number; startedAt?: string;
  /** transcription attempts so far, and when a retry may start */
  tries?: number; notBefore?: string;
  /** blocks of audio the transcriber had saved when its last attempt ended (scripts/transcribe-kreyol.py resumes after them) */
  savedBlocks?: number;
};
export type Batch = {
  id: string; routineId: string; searchRunId: string; sessionId?: string; provider: Provider; model?: string;
  trigger: RoutineRunInfo['trigger']; dispatch?: RoutineRunInfo['dispatch']; input?: string;
  createdAt: string; items: Item[];
  state: 'working' | 'excerpting' | 'done'; excerptRunId?: string; note?: string;
  /** excerpt runs that failed so far, and when the next may start */
  retries?: number; retryAfter?: string;
};
type Batches = { version: 1; batches: Batch[] };
const SPEC = { name: 'scout/batches', empty: (): Batches => ({ version: 1, batches: [] }), valid: (v: unknown): v is Batches => !!v && Array.isArray((v as Batches).batches) };
export const readBatches = () => readJson(SPEC);
export async function withBatches<T>(fn: (b: Batches) => T | Promise<T>) {
  await fsp.mkdir(path.join(storeDir(), 'scout'), { recursive: true }); // its lock file lives there, before any job exists
  return withJson(SPEC, async b => { const r = await fn(b); b.batches = b.batches.slice(-50); return r; });
}

export const mediaDir = (key: string) => path.join(storeDir(), 'scout', 'media', key.replace(/[^a-zA-Z0-9_-]+/g, '_'));
const ytdlp = () => process.env.AGENT_HUB_YTDLP_BIN || (fs.existsSync('/opt/homebrew/bin/yt-dlp') ? '/opt/homebrew/bin/yt-dlp' : 'yt-dlp');

/** Search answers often carry Google's grounding redirect instead of the page: follow it to the real link. */
export async function resolveLink(url: string): Promise<string> {
  let u: URL;
  try { u = new URL(url); } catch { throw new Error('not a link'); }
  if (!/grounding-api-redirect|vertexaisearch\.cloud\.google\.com/.test(u.href)) return url;
  const r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(15e3) });
  const loc = r.headers.get('location');
  if (!loc) throw new Error(`the search link didn’t lead anywhere (HTTP ${r.status})`);
  return new URL(loc, u).href;
}

type Meta = { id: string; extractor_key?: string; extractor?: string; webpage_url?: string; title?: string; channel?: string; uploader?: string; channel_id?: string; channel_url?: string; uploader_url?: string; upload_date?: string; duration?: number; language?: string;
  subtitles?: Record<string, unknown>; automatic_captions?: Record<string, unknown>; _type?: string };

async function meta(url: string): Promise<Meta> {
  const { stdout } = await exec(ytdlp(), ['--no-update', '-J', '--skip-download', '--no-playlist', '--no-warnings', url], { timeout: 90e3, maxBuffer: 64 * 1024 * 1024 });
  const m = JSON.parse(stdout) as Meta;
  if (!m?.id || m._type === 'playlist') throw new Error('not a single recording');
  return m;
}

async function captions(url: string, dir: string, lang: string, auto: boolean): Promise<Segment[]> {
  await fsp.mkdir(dir, { recursive: true });
  await exec(ytdlp(), ['--no-update', '--skip-download', '--no-playlist', '--no-warnings', auto ? '--write-auto-subs' : '--write-subs', '--sub-langs', lang, '--sub-format', 'json3', '-o', path.join(dir, 'cap'), url], { timeout: 90e3 });
  const f = (await fsp.readdir(dir)).find(x => x.startsWith('cap.') && x.endsWith('.json3'));
  return f ? parseJson3(await fsp.readFile(path.join(dir, f), 'utf8')) : [];
}

const day = (d?: string) => (d && /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : null);
export const segmentsOf = async (it: Pick<Item, 'dir'>): Promise<Segment[]> => JSON.parse(await fsp.readFile(path.join(it.dir, 'segments.json'), 'utf8').catch(() => '[]'));

export type FetchLimits = { maxPerSpeaker: number; maxTranscribe: number; maxMinutes: number; searchMode?: 'deep' | 'periodic'; channels?: ChannelRecord[] };
/**
 * Open every candidate: follow the link, read the page's facts and captions, and decide what needs the
 * Kreyòl model. Links that don't open are dropped with the reason; known sources and skipped/already-mined
 * channels (in periodic discovery) are dropped. Returns channel observations so the registry stays current.
 */
export async function fetchCandidates(cands: Candidate[], known: Set<string>, lim: FetchLimits): Promise<{ items: Item[]; dropped: string[]; observations: ChannelObservation[] }> {
  const dropped: string[] = [];
  const opened: (Item & { who: string })[] = [];
  const seen = new Set<string>();
  const chanByKey = new Map<string, ChannelRecord>();
  for (const ch of lim.channels ?? []) chanByKey.set(ch.key, ch);
  const obsMap = new Map<string, ChannelObservation>();
  // usable: has words or is queued; held: kept back only by a limit; failed: nothing usable
  const noteObs = (platform: string, channelId: string | null, name: string, url: string | null, what: 'usable' | 'held' | 'failed') => {
    const k = channelKey(platform, channelId, name);
    if (!k) return;
    const cur = obsMap.get(k) ?? { platform, channelId, name, url, usableCount: 0, failedCount: 0, heldCount: 0 };
    if (what === 'usable') cur.usableCount++;
    else if (what === 'held') cur.heldCount = (cur.heldCount ?? 0) + 1;
    else cur.failedCount++;
    if (url && !cur.url) cur.url = url;
    obsMap.set(k, cur);
  };

  for (const c of cands) {
    const label = c.title || c.url;
    let url: string, m: Meta;
    try { url = await resolveLink(c.url); }
    catch (e) { dropped.push(`${label}: ${(e as Error).message}`); continue; }
    try { m = await meta(url); }
    catch (e) {
      dropped.push(`${label}: couldn’t open it (${String((e as Error).message).split('\n').find(l => /ERROR/.test(l))?.slice(0, 160) || 'not a recording yt-dlp can read'})`);
      if (c.ministry || c.speaker) noteObs('youtube', null, c.ministry || c.speaker || '', null, 'failed');
      continue;
    }
    const key = sourceKey(m.extractor_key || m.extractor || 'web', m.id);
    if (known.has(key)) { dropped.push(`${m.title || label}: already logged in an earlier run`); continue; }
    if (seen.has(key)) continue;
    seen.add(key);

    const platform = (m.extractor_key || 'other').toLowerCase().replace(/[^a-z]/g, '') || 'other';
    const chanName = m.channel || m.uploader || c.ministry || c.speaker || '';
    const chanId = m.channel_id || null;
    const chanUrl = m.channel_url || m.uploader_url || null;
    const cKey = channelKey(platform, chanId, chanName);
    const existingChan = cKey ? chanByKey.get(cKey) : undefined;
    if (existingChan?.status === 'skip') {
      dropped.push(`${m.title || label}: channel “${existingChan.name}” is marked skip`);
      continue;
    }
    if (lim.searchMode === 'periodic' && existingChan && existingChan.status !== 'priority' && !existingChan.waiting) {
      dropped.push(`${m.title || label}: channel “${existingChan.name}” already discovered (${existingChan.status})`);
      continue;
    }

    const lang = c.languages?.[0] ?? (m.language ? m.language.slice(0, 2).toLowerCase() : null);
    opened.push({
      key, url: m.webpage_url || url, candidate: c, dir: mediaDir(key), title: m.title || c.title || '(untitled)',
      channel: m.channel || m.uploader || null, channelId: chanId, channelUrl: chanUrl,
      published: day(m.upload_date), durationMin: m.duration ? Math.round(m.duration / 60) : null, platform,
      lang, transcript: 'none', state: 'skipped', who: c.speaker || m.channel || m.uploader || key,
      ...({ subs: m.subtitles, auto: m.automatic_captions } as object),
    } as Item & { who: string });
  }
  const { keep, dropped: over } = capPerSpeaker(opened, lim.maxPerSpeaker);
  for (const o of over) dropped.push(`${o.title}: more than ${lim.maxPerSpeaker} from ${o.who}`);

  let queued = 0;
  const items: Item[] = [];
  for (const raw of keep) {
    const { who, subs, auto, ...it } = raw as Item & { who: string; subs?: Record<string, unknown>; auto?: Record<string, unknown> };
    void who;
    // words from an earlier run's transcript or captions are reused
    const cached = await segmentsOf(it);
    if (cached.length) {
      const kind = await fsp.readFile(path.join(it.dir, 'kind.txt'), 'utf8').catch(() => 'machine-transcript');
      items.push({ ...it, transcript: kind.trim() as TranscriptKind, state: 'ready' });
      noteObs(it.platform, it.channelId ?? null, it.channel || '', it.channelUrl ?? null, 'usable');
      continue;
    }
    const pick = pickCaptions(it.lang, subs, auto);
    if (pick) {
      try {
        const segs = await captions(it.url, it.dir, pick.lang, pick.auto);
        if (segs.length) {
          const kind: TranscriptKind = pick.auto ? 'auto-captions' : 'captions';
          await fsp.writeFile(path.join(it.dir, 'segments.json'), JSON.stringify(segs));
          await fsp.writeFile(path.join(it.dir, 'kind.txt'), kind);
          items.push({ ...it, transcript: kind, state: 'ready' });
          noteObs(it.platform, it.channelId ?? null, it.channel || '', it.channelUrl ?? null, 'usable');
          continue;
        }
      } catch { /* fall through to transcription */ }
    }
    if (it.lang && it.lang !== 'ht') {
      items.push({ ...it, state: 'skipped', note: `no captions in ${it.lang === 'fr' ? 'French' : 'English'}; only Kreyòl audio is transcribed here` });
      noteObs(it.platform, it.channelId ?? null, it.channel || '', it.channelUrl ?? null, 'failed');
      continue;
    }
    if (it.durationMin === null) {
      items.push({ ...it, state: 'skipped', note: 'length unknown (live or unfinished?), not transcribed' });
      noteObs(it.platform, it.channelId ?? null, it.channel || '', it.channelUrl ?? null, 'held');
      continue;
    }
    if (it.durationMin > lim.maxMinutes) {
      items.push({ ...it, state: 'skipped', note: `${it.durationMin} min is over the ${lim.maxMinutes}-minute transcription limit` });
      noteObs(it.platform, it.channelId ?? null, it.channel || '', it.channelUrl ?? null, 'held');
      continue;
    }
    if (queued >= lim.maxTranscribe) {
      items.push({ ...it, state: 'skipped', note: `over this run’s limit of ${lim.maxTranscribe} transcriptions; worth transcribing later` });
      noteObs(it.platform, it.channelId ?? null, it.channel || '', it.channelUrl ?? null, 'held');
      continue;
    }
    queued++;
    items.push({ ...it, state: 'queued' });
    noteObs(it.platform, it.channelId ?? null, it.channel || '', it.channelUrl ?? null, 'usable');
  }
  return { items, dropped, observations: [...obsMap.values()] };
}

export async function createBatch(b: Omit<Batch, 'id' | 'createdAt' | 'state'>): Promise<Batch> {
  const batch: Batch = { ...b, id: randomUUID().slice(0, 8), createdAt: new Date().toISOString(), state: 'working' };
  await withBatches(x => { x.batches.push(batch); });
  return batch;
}

/** A job still in flight: the watcher keeps ticking while one is. */
export async function scoutBusy() { return (await readBatches()).batches.some(b => b.state !== 'done'); }
export async function workingBatch(routineId: string) { return (await readBatches()).batches.find(b => b.routineId === routineId && b.state !== 'done'); }

/** A failure that may pass: no network (a Mac just woken, Wi-Fi down), a sign-in that couldn't refresh offline, memory, a stall. */
export const passing = (note = '') => /resolve|nodename nor servname|Unable to download|timed out|network|ENOTFOUND|ECONNRESET|ETIMEDOUT|authentication|out of memory|stopped after/i.test(note);
const MAX_TRIES = 3, MAX_RETRIES = 2;
const waitMs = () => Number(process.env.AGENT_HUB_SCOUT_RETRY_MS ?? 180e3);
const later = () => new Date(Date.now() + waitMs()).toISOString();

/** A transcription failed: try again later when the reason may pass, else leave it failed. An attempt that saved new blocks
 *  (`progressed`) doesn't count against the limit: the next one resumes where it stopped, so it always gets further. */
function failItem(it: Item, note: string, progressed = false) {
  if (!progressed) it.tries = (it.tries ?? 0) + 1;
  if (passing(note) && (it.tries ?? 0) < MAX_TRIES) Object.assign(it, { state: 'queued', note: `retrying: ${note}`, notBefore: later(), pid: undefined });
  else Object.assign(it, { state: 'failed', note, pid: undefined });
}

/** How long one transcription may take before it is stopped: 3× the recording, at least 30 minutes. */
const limitMs = (it: Item) => Math.max(30 * 60e3, 3 * (it.durationMin ?? 30) * 60e3) * Number(process.env.AGENT_HUB_SCOUT_TIME_FACTOR ?? 1);

function startTranscription(it: Item): number | undefined {
  fs.mkdirSync(it.dir, { recursive: true });
  const fd = fs.openSync(path.join(it.dir, 'transcribe.log'), 'a');
  const script = process.env.AGENT_HUB_SCOUT_TRANSCRIBE || path.join(process.cwd(), 'scripts', 'scout-transcribe.sh');
  try {
    const child = spawn(script, [it.url, it.dir], { detached: true, stdio: ['ignore', fd, fd], env: process.env });
    child.on('error', () => { /* no pid: the next tick marks it failed */ });
    child.unref();
    return child.pid;
  } finally { fs.closeSync(fd); }
}

/** What the transcriber has saved so far (<dir>/transcript.json.partial.json): blocks done, of how many, and minutes. */
async function savedSoFar(it: Item) {
  try {
    const p = JSON.parse(await fsp.readFile(path.join(it.dir, 'transcript.json.partial.json'), 'utf8')) as { done: number; cuts: number[] };
    return { done: p.done, total: p.cuts.length - 1, min: Math.round(p.cuts[p.done] / 16000 / 60), of: Math.round(p.cuts[p.cuts.length - 1] / 16000 / 60) };
  } catch { return null; }
}

async function logTail(it: Item) {
  const t = await fsp.readFile(path.join(it.dir, 'transcribe.log'), 'utf8').catch(() => '');
  return t.trim().split('\n').filter(l => l.trim() && !/warn/i.test(l)).slice(-2).join(' / ').slice(0, 300) || 'no output';
}

/**
 * One step of every job in flight: finish or stop transcriptions, start the next one (one at a time
 * across all jobs), and start a job's excerpt run once nothing is left to wait for.
 */
export async function tickScout(): Promise<void> {
  const ready: Batch[] = [];
  await withBatches(async x => {
    // 1) transcriptions that ended or ran too long
    for (const b of x.batches) for (const it of b.items) {
      if (it.state !== 'transcribing') continue;
      const out = path.join(it.dir, 'transcript.json');
      const saved = await savedSoFar(it);
      if (it.pid && alive(it.pid)) {
        if (saved) it.note = `transcribing: ${saved.min} of ${saved.of} min saved`;
        if (Date.now() - Date.parse(it.startedAt!) > limitMs(it)) {
          try { process.kill(-it.pid, 'SIGTERM'); } catch { try { process.kill(it.pid, 'SIGTERM'); } catch { /* gone */ } }
          const progressed = !!saved && saved.done > (it.savedBlocks ?? 0);
          if (saved) it.savedBlocks = saved.done;
          failItem(it, `transcription stopped after ${Math.round(limitMs(it) / 60e3)} min (the Mac may be short on memory)${saved ? `; ${saved.min} of ${saved.of} min saved, the next try resumes there` : ''}`, progressed);
        }
        continue;
      }
      const t = await fsp.readFile(out, 'utf8').catch(() => '');
      let segs: Segment[] = [];
      try { segs = (JSON.parse(t).segments ?? []).filter((s: Segment) => s?.text); } catch { /* not written */ }
      if (segs.length) {
        await fsp.writeFile(path.join(it.dir, 'segments.json'), JSON.stringify(segs));
        await fsp.writeFile(path.join(it.dir, 'kind.txt'), 'machine-transcript');
        Object.assign(it, { state: 'ready', transcript: 'machine-transcript', pid: undefined, notBefore: undefined, note: undefined });
      } else failItem(it, `transcription failed: ${await logTail(it)}`);
    }
    // 2) the next transcription, if none is running
    if (!x.batches.some(b => b.items.some(i => i.state === 'transcribing'))) {
      const now = Date.now();
      const next = x.batches.filter(b => b.state === 'working').flatMap(b => b.items).find(i => i.state === 'queued' && (!i.notBefore || Date.parse(i.notBefore) <= now));
      if (next) {
        const pid = startTranscription(next);
        Object.assign(next, pid ? { state: 'transcribing', pid, startedAt: new Date().toISOString() } : { state: 'failed', note: 'the transcription script didn’t start' });
      }
    }
    // 3) a failed excerpt run: the job goes back to work (failed transcriptions with a passing reason
    //    are tried again first), at most twice; then it ends with the reason
    const runs = await listRuns();
    for (const b of x.batches) {
      if (b.state !== 'excerpting' || !b.excerptRunId) continue;
      const r = runs.find(y => y.id === b.excerptRunId);
      if (!r || r.status === 'running' || r.routine?.processed !== 'done' || r.routine.outcome !== 'failed') continue;
      const why = r.routine.note || r.result || 'the excerpt run failed';
      b.retries = (b.retries ?? 0) + 1;
      if (b.retries > MAX_RETRIES || !passing(why)) { b.state = 'done'; b.note = `excerpt run failed${b.retries > 1 ? ` ${b.retries} times` : ''}; last: ${why.slice(0, 300)}`; continue; }
      for (const it of b.items) if (it.state === 'failed' && passing(it.note) && (it.tries ?? 1) < MAX_TRIES) Object.assign(it, { state: 'queued', notBefore: undefined });
      Object.assign(b, { state: 'working', excerptRunId: undefined, retryAfter: later(), note: `retry ${b.retries}: ${why.slice(0, 200)}` });
    }
    // 4) jobs with nothing left to wait for move on to their excerpt run
    for (const b of x.batches) {
      if (b.state === 'working' && b.items.every(i => i.state !== 'queued' && i.state !== 'transcribing') && (!b.retryAfter || Date.parse(b.retryAfter) <= Date.now())) { b.state = 'excerpting'; ready.push({ ...b }); }
    }
  });

  for (const b of ready) {
    try {
      const { runRoutine } = await import('./routines');
      const run = await runRoutine(b.routineId, { stage: { name: 'excerpt', ref: b.id }, sessionId: b.sessionId, provider: b.provider, model: b.model,
        trigger: b.trigger, input: b.input, dispatch: b.dispatch, fallbackFrom: b.searchRunId });
      await withBatches(x => { const y = x.batches.find(z => z.id === b.id); if (y) y.excerptRunId = run.id; });
      await patchRun(b.searchRunId, r => { if (r.routine) r.routine.fallbackRunId = run.id; });
    } catch (e) {
      const note = `The excerpt run couldn’t start: ${(e as Error).message}`;
      await withBatches(x => { const y = x.batches.find(z => z.id === b.id); if (y) { y.state = 'done'; y.note = note; } });
      await patchRun(b.searchRunId, r => { if (r.routine) Object.assign(r.routine, { outcome: 'failed', note, summary: `Failed: ${note.slice(0, 160)}` }); });
      try { await (await import('./team')).routineFinished(b.searchRunId); } catch { /* the inbox is best effort here */ }
    }
  }
}

export async function finishBatch(id: string, note?: string) {
  await withBatches(x => { const y = x.batches.find(z => z.id === id); if (y) { y.state = 'done'; if (note) y.note = note; } });
}
