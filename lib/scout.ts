// Pure parts of the Scout (the dawah curriculum's research scout, kinds/dawah-scout.ts): the shared
// record values, reading the search stage's candidates, reading captions, and checking the excerpt
// stage's answer against the transcripts Agent Hub fetched. No I/O; tested in tests/scout.test.ts.

export const TOPICS = ['god-nature', 'trinity', 'jesus-divinity', 'holy-spirit', 'prophets', 'scripture', 'salvation', 'blood-of-jesus', 'spiritual-warfare', 'deliverance',
  'demons-jinn', 'angels', 'vodou-lwa', 'curses-protection', 'healing-miracles', 'prophecy-tongues', 'prayer-fasting', 'death-afterlife', 'heaven-paradise', 'hell', 'judgment',
  'resurrection', 'islam-muslims', 'identity-culture', 'suffering-hope', 'prosperity', 'morality', 'other'] as const;
const TRADITIONS = ['pentecostal', 'charismatic', 'baptist', 'adventist', 'other-protestant', 'catholic-charismatic', 'catholic', 'vodou', 'other', 'unknown'];
const AUDIENCES = ['haiti', 'diaspora', 'both', 'unknown'];
const LANGS = ['ht', 'fr', 'en'];
const CONF = ['high', 'medium', 'low'];

export type Segment = { start: number | null; end: number | null; text: string };
/** How Agent Hub got a source's words: real captions, the platform's speech recognition, or our Kreyòl model. */
export type TranscriptKind = 'captions' | 'auto-captions' | 'machine-transcript' | 'none';

/** What the search stage proposes; nothing here is trusted until Agent Hub has opened the link. */
export type Candidate = {
  url: string; title?: string; speaker?: string; ministry?: string; place?: string; audience?: string;
  languages?: string[]; tradition?: string; topics?: string[]; why?: string;
};

/** A source as the excerpt stage sees it: facts Agent Hub read from the page, plus the candidate's notes. */
export type BatchSource = {
  sid: string; key: string; url: string; title: string; channel: string | null; published: string | null; durationMin: number | null;
  platform: string; transcript: TranscriptKind; lang: string | null; candidate: Candidate; segments?: Segment[]; note?: string;
};

export type SourceRecord = {
  id: string; kind: string; title: string; speaker: string | null; ministry: string | null; tradition: string; place: string | null; audience: string;
  languages: string[]; published: string | null; url: string; platform: string; duration_min: number | null; transcript: TranscriptKind | 'text';
  reviewed: 'full' | 'partial' | 'not-reviewed'; topics: string[]; why: string; notes: string | null;
};
export type Excerpt = {
  id: string; source: string; where: string; lang: string; text: string; gloss_en: string; topics: string[]; scripture_cited: string[];
  heard_as: 'read' | 'heard' | 'auto-captions' | 'machine-transcript' | 'captions'; confidence: 'high' | 'medium' | 'low';
};

const str = (v: unknown, n = 400) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const strOrNull = (v: unknown, n = 200) => str(v, n) || null;
const oneOf = (v: unknown, list: readonly string[], dflt: string) => (typeof v === 'string' && list.includes(v.trim().toLowerCase()) ? v.trim().toLowerCase() : dflt);
const listOf = (v: unknown, list: readonly string[]) => (Array.isArray(v) ? [...new Set(v.map(x => String(x).trim().toLowerCase()).filter(x => list.includes(x)))] : []);

/* ---------- the search stage ---------- */

/** The candidates in the search stage's JSON, up to `max`, one per link. */
export function parseCandidates(json: unknown, max: number): { candidates: Candidate[]; dropped: string[] } {
  const raw = (json as { candidates?: unknown })?.candidates;
  if (!Array.isArray(raw)) return { candidates: [], dropped: ['The answer has no "candidates" list.'] };
  const seen = new Set<string>(), out: Candidate[] = [], dropped: string[] = [];
  for (const c of raw as Record<string, unknown>[]) {
    const url = str(c?.url, 2000);
    if (!/^https?:\/\//i.test(url)) { dropped.push(`${str(c?.title, 80) || 'A candidate'}: no usable link`); continue; }
    if (seen.has(url)) continue;
    seen.add(url);
    if (out.length >= max) { dropped.push(`${str(c.title, 80) || url}: over the limit of ${max}`); continue; }
    out.push({ url, title: str(c.title, 300), speaker: str(c.speaker, 120), ministry: str(c.ministry, 160), place: str(c.place, 120), audience: oneOf(c.audience, AUDIENCES, 'unknown'),
      languages: listOf(c.languages, LANGS), tradition: oneOf(c.tradition, TRADITIONS, 'unknown'), topics: listOf(c.topics, TOPICS), why: str(c.why, 300) });
  }
  return { candidates: out, dropped };
}

/** A video's identity across runs: the platform and its own id (so the same sermon is never logged twice). */
export const sourceKey = (extractor: string, id: string) => `${extractor.toLowerCase()}:${id}`;

/** Keep at most `max` sources per speaker or channel (the brief's spread rule); returns the keys dropped. */
export function capPerSpeaker<T extends { key: string; who: string }>(items: T[], max: number): { keep: T[]; dropped: T[] } {
  const n = new Map<string, number>(), keep: T[] = [], dropped: T[] = [];
  for (const it of items) {
    const who = norm(it.who) || it.key;
    const c = n.get(who) ?? 0;
    if (c >= max) dropped.push(it); else { keep.push(it); n.set(who, c + 1); }
  }
  return { keep, dropped };
}

/* ---------- captions ---------- */

/** YouTube's json3 caption format → timed segments. */
export function parseJson3(text: string): Segment[] {
  let d: { events?: { tStartMs?: number; dDurationMs?: number; segs?: { utf8?: string }[] }[] };
  try { d = JSON.parse(text); } catch { return []; }
  const out: Segment[] = [];
  for (const e of d.events ?? []) {
    const t = (e.segs ?? []).map(s => s.utf8 ?? '').join('').replace(/\s+/g, ' ').trim();
    if (!t || e.tStartMs === undefined) continue;
    const start = e.tStartMs / 1000;
    out.push({ start, end: e.dDurationMs ? start + e.dDurationMs / 1000 : null, text: t });
  }
  return out;
}

/**
 * Which caption track to use. Real (uploaded) captions in the spoken language win. YouTube's own speech
 * recognition ("<lang>-orig") counts only for French or English spoken in that language: it has no Haitian
 * Creole, and on a Kreyòl sermon it mislabels the speech as English (seen 2026-12-11).
 */
export function pickCaptions(lang: string | null, subs: Record<string, unknown> | undefined, auto: Record<string, unknown> | undefined): { lang: string; auto: boolean } | null {
  const has = (o: Record<string, unknown> | undefined, k: string) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const want = lang && LANGS.includes(lang) ? [lang] : [];
  for (const l of want) for (const k of [l, `${l}-HT`, `${l}-FR`, `${l}-US`]) if (has(subs, k)) return { lang: k, auto: false };
  if (lang === 'fr' || lang === 'en') if (has(auto, `${lang}-orig`)) return { lang: `${lang}-orig`, auto: true };
  return null;
}

/* ---------- checking quotes ---------- */

/** Lowercase, no accents, no punctuation: how a quote and a transcript are compared. */
export function norm(s: string): string {
  return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** A transcript's words: `norm` (compared), and for each the segment it's in and the transcript word it came from. */
type Tokens = { norm: string[]; seg: number[]; word: number[]; words: string[] };
export function tokenize(segments: Segment[]): Tokens {
  const t: Tokens = { norm: [], seg: [], word: [], words: [] };
  segments.forEach((s, i) => {
    for (const raw of s.text.split(/\s+/).filter(Boolean)) {
      const n = norm(raw);
      if (!n) continue;
      t.words.push(raw);
      for (const piece of n.split(' ')) { t.norm.push(piece); t.seg.push(i); t.word.push(t.words.length - 1); }
    }
  });
  return t;
}

/**
 * Where a quote sits in a transcript: approximate matching (Sellers' algorithm) over words, so a quote
 * that drops or changes a word or two is still found. Returns the first and last word of the best match
 * and how many word edits it needs.
 */
export function locate(quote: string, t: Tokens): { start: number; end: number; edits: number } | null {
  const q = norm(quote).split(' ').filter(Boolean);
  const n = q.length, T = t.norm.length;
  if (!n || !T) return null;
  let prev = new Array<number>(T + 1).fill(0), prevS = Array.from({ length: T + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = new Array<number>(T + 1), curS = new Array<number>(T + 1);
    cur[0] = i; curS[0] = 0;
    for (let j = 1; j <= T; j++) {
      const sub = prev[j - 1] + (q[i - 1] === t.norm[j - 1] ? 0 : 1), del = prev[j] + 1, ins = cur[j - 1] + 1;
      if (sub <= del && sub <= ins) { cur[j] = sub; curS[j] = prevS[j - 1]; }
      else if (del <= ins) { cur[j] = del; curS[j] = prevS[j]; }
      else { cur[j] = ins; curS[j] = curS[j - 1]; }
    }
    prev = cur; prevS = curS;
  }
  let best = 1, bestJ = -1;
  for (let j = 1; j <= T; j++) if (bestJ < 0 || prev[j] < best) { best = prev[j]; bestJ = j; }
  if (bestJ < 0) return null;
  // a tie at the next word means the last quote word was swapped, not dropped: keep the whole span
  while (bestJ < T && prev[bestJ + 1] === best) bestJ++;
  return { start: prevS[bestJ], end: bestJ - 1, edits: best };
}

export const clock = (sec: number | null) => {
  if (sec === null || !Number.isFinite(sec)) return '?';
  const s = Math.max(0, Math.round(sec)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`;
};

/** A transcript as the excerpt stage reads it: one "[mm:ss] text" line per segment, cut at `max` characters. */
export function transcriptText(segments: Segment[], max: number): { text: string; cut: boolean } {
  let out = '', cut = false;
  for (const s of segments) {
    const line = `[${clock(s.start)}] ${s.text}\n`;
    if (out.length + line.length > max) { cut = true; break; }
    out += line;
  }
  return { text: out, cut };
}

/**
 * Check the excerpt stage's answer. Agent Hub owns the facts it read itself (link, title, date, length,
 * platform, how the words were got) and overwrites whatever the answer says about them. An excerpt is kept
 * only if its words are in that source's transcript; its text becomes the transcript's own words and its
 * time the transcript's time. Machine transcripts and auto-captions never get "high" confidence.
 */
export function checkExcerpts(json: unknown, batch: BatchSource[], o: { maxPerSource: number; maxEditShare?: number }) {
  const j = (json ?? {}) as { sources?: Record<string, unknown>[]; excerpts?: Record<string, unknown>[] };
  const bySid = new Map(batch.map(b => [b.sid, b]));
  const given = new Map((Array.isArray(j.sources) ? j.sources : []).map(s => [str(s?.id, 20), s]));
  const tokens = new Map<string, Tokens>();
  const rejected: { id: string; source: string; reason: string }[] = [];
  const excerpts: Excerpt[] = [];
  const perSource = new Map<string, number>();
  const editShare = o.maxEditShare ?? 0.12;

  for (const e of Array.isArray(j.excerpts) ? j.excerpts : []) {
    const id = str(e?.id, 20) || `E${excerpts.length + rejected.length + 1}`;
    const sid = str(e?.source, 20);
    const b = bySid.get(sid);
    if (!b) { rejected.push({ id, source: sid, reason: 'no such source in this batch' }); continue; }
    if (!b.segments?.length) { rejected.push({ id, source: sid, reason: 'Agent Hub has no transcript or captions for this source, so the quote can’t be checked' }); continue; }
    const text = str(e.text, 2000);
    if (norm(text).split(' ').filter(Boolean).length < 4) { rejected.push({ id, source: sid, reason: 'quote too short to check (under 4 words)' }); continue; }
    if (!tokens.has(sid)) tokens.set(sid, tokenize(b.segments));
    const t = tokens.get(sid)!;
    const hit = locate(text, t);
    const words = norm(text).split(' ').filter(Boolean).length;
    if (!hit || hit.edits > Math.max(1, Math.floor(words * editShare))) { rejected.push({ id, source: sid, reason: `quote not found in the ${b.transcript === 'machine-transcript' ? 'transcript' : 'captions'}${hit ? ` (closest match differs by ${hit.edits} of ${words} words)` : ''}` }); continue; }
    if ((perSource.get(sid) ?? 0) >= o.maxPerSource) { rejected.push({ id, source: sid, reason: `more than ${o.maxPerSource} excerpts for this source` }); continue; }
    perSource.set(sid, (perSource.get(sid) ?? 0) + 1);
    // the transcript's own words for the matched span
    const raw = t.words.slice(t.word[hit.start], t.word[hit.end] + 1);
    const s0 = b.segments[t.seg[hit.start]], s1 = b.segments[t.seg[hit.end]];
    const machine = b.transcript !== 'captions';
    const conf = oneOf(e.confidence, CONF, 'medium') as Excerpt['confidence'];
    excerpts.push({
      id, source: sid, where: `${clock(s0.start)}-${clock(s1.end ?? s1.start)}`, lang: oneOf(e.lang, LANGS, b.lang && LANGS.includes(b.lang) ? b.lang : 'ht'),
      text: raw.join(' '), gloss_en: str(e.gloss_en, 2000), topics: listOf(e.topics, TOPICS),
      scripture_cited: Array.isArray(e.scripture_cited) ? e.scripture_cited.map(x => str(x, 60)).filter(Boolean).slice(0, 10) : [],
      heard_as: b.transcript === 'captions' ? 'captions' : b.transcript === 'auto-captions' ? 'auto-captions' : 'machine-transcript',
      confidence: machine && conf === 'high' ? 'medium' : conf,
    });
  }

  const quoted = new Set(excerpts.map(x => x.source));
  const sources: SourceRecord[] = batch.map(b => {
    const g = (given.get(b.sid) ?? {}) as Record<string, unknown>;
    const c = b.candidate;
    return {
      id: b.sid, kind: 'video', title: b.title, speaker: strOrNull(g.speaker) ?? (c.speaker || null), ministry: strOrNull(g.ministry) ?? (c.ministry || b.channel),
      tradition: oneOf(g.tradition, TRADITIONS, c.tradition || 'unknown'), place: strOrNull(g.place) ?? (c.place || null), audience: oneOf(g.audience, AUDIENCES, c.audience || 'unknown'),
      languages: listOf(g.languages, LANGS).length ? listOf(g.languages, LANGS) : (c.languages?.length ? c.languages : b.lang ? [b.lang] : []),
      published: b.published, url: b.url, platform: b.platform, duration_min: b.durationMin, transcript: b.transcript,
      reviewed: b.segments?.length ? (quoted.has(b.sid) ? 'full' : 'partial') : 'not-reviewed',
      topics: listOf(g.topics, TOPICS).length ? listOf(g.topics, TOPICS) : (c.topics ?? []), why: str(g.why, 300) || c.why || '',
      notes: [strOrNull(g.notes, 400), b.note].filter(Boolean).join(' · ') || null,
    };
  });
  return { sources, excerpts, rejected };
}

/* ---------- YouTube-first Channel Registry (deep vs periodic discovery) ---------- */

export type ChannelStatus = 'priority' | 'active' | 'exhausted' | 'skip';
export type ChannelRecord = {
  key: string;
  platform: string;
  name: string;
  url: string | null;
  status: ChannelStatus;
  firstSeen: string;
  lastChecked: string;
  videosLogged: number;
  emptyChecks: number;
  /** recordings held back by a limit (per-run cap, length) at the last check: still worth transcribing */
  waiting?: number;
  queriesUsed: string[];
  notes: string | null;
};
export type ChannelsDoc = {
  version: 1;
  queriesTried: string[];
  channels: ChannelRecord[];
};

export function channelKey(platform: string, channelId?: string | null, name?: string | null): string | null {
  const p = (platform || 'youtube').toLowerCase().replace(/[^a-z]/g, '') || 'youtube';
  const id = (channelId || '').trim();
  if (id) return `${p}:${id}`;
  const n = norm(name || '');
  return n ? `${p}:name:${n}` : null;
}

export type ChannelObservation = {
  platform: string;
  channelId?: string | null;
  name: string;
  url?: string | null;
  usableCount: number;
  failedCount: number;
  /** recordings held back by a limit this run: not a sign the channel is empty */
  heldCount?: number;
  query?: string;
  note?: string | null;
};

/**
 * Merge newly observed channels into the persistent registry without duplicating existing or skipped
 * accounts. A channel with usable recordings is `active` (`priority` is kept). Recordings held back
 * only by a limit (per-run cap, length) are counted as `waiting` and never count against the channel.
 * A check that found nothing usable and nothing held adds to `emptyChecks`; after 2 the channel moves
 * to `skip` (or `exhausted` if it had logged videos before). `priority` channels never move.
 */
export function mergeChannels(
  doc: ChannelsDoc,
  observations: ChannelObservation[],
  today: string,
  queries: string[] = [],
): { doc: ChannelsDoc; added: ChannelRecord[]; updated: ChannelRecord[] } {
  const channels = doc.channels.map(c => ({ ...c, queriesUsed: [...(c.queriesUsed ?? [])] }));
  const byKey = new Map<string, ChannelRecord>();
  const byName = new Map<string, ChannelRecord>();
  for (const c of channels) {
    byKey.set(c.key, c);
    const n = norm(c.name);
    if (n && !byName.has(n)) byName.set(n, c);
  }

  const added: ChannelRecord[] = [];
  const updated: ChannelRecord[] = [];

  for (const obs of observations) {
    const key = channelKey(obs.platform, obs.channelId, obs.name);
    if (!key) continue;
    const n = norm(obs.name);
    const held = obs.heldCount ?? 0;
    const existing = byKey.get(key) ?? (n ? byName.get(n) : undefined);
    if (existing) {
      // upgrade name-keyed placeholder to real channelId key once observed
      if (obs.channelId && existing.key.includes(':name:')) {
        byKey.delete(existing.key);
        existing.key = key;
        byKey.set(key, existing);
      }
      existing.lastChecked = today;
      if (obs.url && !existing.url) existing.url = obs.url;
      if (obs.name && (!existing.name || existing.name === 'unknown')) existing.name = obs.name;
      if (obs.query && !existing.queriesUsed.includes(obs.query)) existing.queriesUsed.push(obs.query);
      existing.waiting = held;
      if (obs.usableCount > 0 || held > 0) {
        existing.videosLogged += obs.usableCount;
        existing.emptyChecks = 0;
        if (existing.status === 'skip' || existing.status === 'exhausted') existing.status = 'active';
      } else {
        existing.emptyChecks = (existing.emptyChecks ?? 0) + 1;
        if (existing.status !== 'priority' && existing.emptyChecks >= 2) {
          existing.status = existing.videosLogged > 0 ? 'exhausted' : 'skip';
        }
      }
      if (obs.note) existing.notes = obs.note;
      if (!updated.includes(existing)) updated.push(existing);
    } else {
      const found = obs.usableCount > 0 || held > 0;
      const rec: ChannelRecord = {
        key,
        platform: (obs.platform || 'youtube').toLowerCase(),
        name: obs.name || obs.channelId || key,
        url: obs.url ?? null,
        status: 'active',
        firstSeen: today,
        lastChecked: today,
        videosLogged: obs.usableCount,
        emptyChecks: found ? 0 : 1,
        ...(held > 0 ? { waiting: held } : {}),
        queriesUsed: obs.query ? [obs.query] : [],
        notes: obs.note ?? (found ? null : 'Checked once with 0 usable recordings'),
      };
      channels.push(rec);
      byKey.set(key, rec);
      if (n && !byName.has(n)) byName.set(n, rec);
      added.push(rec);
    }
  }

  const queriesTried = [...new Set([...(doc.queriesTried ?? []), ...queries.map(q => q.trim()).filter(Boolean)])].slice(-120);
  return { doc: { version: 1, queriesTried, channels }, added, updated };
}

export function formatChannelsMd(doc: ChannelsDoc): string {
  const byStatus = (s: ChannelStatus) => doc.channels.filter(c => c.status === s);
  const rows = (list: ChannelRecord[]) => list.length
    ? ['| Channel | Platform | Videos | Waiting | Last checked | Notes |', '|---|---|---|---|---|---|',
        ...list.map(c => `| ${c.url ? `[${c.name.replace(/\|/g, '/')}](${c.url})` : c.name.replace(/\|/g, '/')} | ${c.platform} | ${c.videosLogged} | ${c.waiting ?? 0} | ${c.lastChecked} | ${(c.notes || '—').replace(/\|/g, '/')} |`)].join('\n')
    : '- none';
  return [
    '# Haitian Dawah — Discovered Sermon Channels',
    '',
    `Total channels tracked: **${doc.channels.length}** (${byStatus('priority').length} priority, ${byStatus('active').length} active, ${byStatus('exhausted').length} exhausted, ${byStatus('skip').length} skipped).`,
    '',
    '## Priority channels',
    rows(byStatus('priority')),
    '',
    '## Active channels',
    rows(byStatus('active')),
    '',
    '## Exhausted (already mined)',
    rows(byStatus('exhausted')),
    '',
    '## Skipped (2 checks with no usable recordings — not searched again)',
    rows(byStatus('skip')),
    '',
    '## Search queries already tried',
    doc.queriesTried.length ? doc.queriesTried.map(q => `- ${q}`).join('\n') : '- none yet',
    '',
  ].join('\n');
}

