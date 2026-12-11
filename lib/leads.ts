// Job leads a research agent (Nura) returns, and the deterministic rules that decide which of them
// Agent Hub saves to JobPilot. Pure functions: no I/O, tested directly (tests/leads.test.ts).
//
// The agent only proposes. Everything that protects JobPilot is decided here, in code:
// duplicates (requisition ID, then official URL, then title), applied-already, aggregator and
// LinkedIn links, unconfirmed or undated weak leads, and the per-run cap.

export type Lead = {
  rank: number; employer: string; title: string; reqId?: string | null; url: string;
  /** YYYY-MM-DD, or 'Undisclosed' when the employer page shows no date (never the discovery date) */
  postedDate: string; dateFound?: string;
  location: string; workArrangement: string;
  /** posted base pay as shown, or 'Undisclosed'; total compensation is kept separately */
  basePay: string; baseMax?: number | null; totalComp?: string | null;
  /** full-time, contract (with length), contract-to-hire (with months to conversion) … */
  employmentType?: string | null;
  benchmark: string; reasons: string[]; gap: string;
  matchStrength?: 'strong' | 'good' | 'stretch' | string;
  availabilityConfirmed?: boolean; verifiedAt?: string; verification?: string;
  /** anything the agent noticed about an opening JobPilot already tracks (reopened, changed) */
  changeNote?: string | null;
};

export type Existing = {
  id: string; company: string; title: string; url: string | null; status: string;
  notes: string | null; source: string | null; dateFound: string | null;
};

export type Outcome =
  | { kind: 'add'; lead: Lead; flags: string[] }
  | { kind: 'skip'; lead: Lead; reason: string; recordId?: string; flags: string[] }
  | { kind: 'hold'; lead: Lead; reason: string; flags: string[] };

/** JobPilot statuses before an application exists. Anything else (but Archived) means you applied. */
export const NOT_APPLIED = ['Saved', 'Interested', 'Preparing'];
export const CLOSED_UNAPPLIED = ['Archived'];
export const applied = (status: string) => !NOT_APPLIED.includes(status) && !CLOSED_UNAPPLIED.includes(status);

/** Job boards and aggregators: fine for discovery, never the saved link. */
const AGGREGATORS = [
  'linkedin.com', 'lnkd.in', 'indeed.com', 'glassdoor.com', 'ziprecruiter.com', 'himalayas.app', 'builtin.com',
  'simplyhired.com', 'monster.com', 'careerbuilder.com', 'dice.com', 'wellfound.com', 'angel.co', 'remoterocketship.com',
  'jobright.ai', 'welcometothejungle.com', 'otta.com', 'talent.com', 'adzuna.com', 'lensa.com', 'jooble.org',
  'theladders.com', 'flexjobs.com', 'remote.co', 'weworkremotely.com', 'remoteok.com', 'remoteok.io', 'google.com',
  'jobs.google.com', 'ycombinator.com', 'getwork.com', 'jobgether.com', 'workingnomads.com', 'dailyremote.com',
];

export const host = (u: string) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
export const isLinkedIn = (u: string) => /(^|\.)linkedin\.com$|(^|\.)lnkd\.in$/.test(host(u));
export const isAggregator = (u: string) => { const h = host(u); return AGGREGATORS.some(d => h === d || h.endsWith('.' + d)); };

const SUFFIX = /\b(incorporated|inc|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|plc|gmbh|the)\b/g;
export const normEmployer = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[.,'’]/g, '').replace(SUFFIX, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
export const normTitle = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/\bsr\b\.?/g, 'senior').replace(/\bmgr\b\.?/g, 'manager')
  .replace(/[–—]/g, '-').replace(/[^a-z0-9]+/g, ' ').trim();
const KEEP_PARAMS = ['gh_jid', 'jobid', 'job_id', 'jid', 'id', 'req', 'reqid', 'requisitionid', 'jk', 'pid'];
/** Host + path (no trailing slash, no tracking params); job-id query params are kept. */
export function normUrl(u: string | null | undefined): string {
  if (!u) return '';
  try {
    const x = new URL(u.trim());
    const keep = [...x.searchParams.entries()].filter(([k]) => KEEP_PARAMS.includes(k.toLowerCase())).map(([k, v]) => `${k.toLowerCase()}=${v}`).sort();
    const p = x.pathname.replace(/\/+$/, '').replace(/\/(apply|application)$/i, '').toLowerCase();
    return `${x.hostname.toLowerCase().replace(/^www\./, '')}${p}${keep.length ? '?' + keep.join('&') : ''}`;
  } catch { return u.trim().toLowerCase(); }
}
export const normReq = (s: string | null | undefined) => String(s ?? '').trim().toLowerCase().replace(/^(req(uisition)?\s*(id)?\s*[:#]?\s*)/, '').replace(/\s+/g, '');
/** Requisition ID written in a record's notes ("Req ID: R-123"). */
export function reqIdFromNotes(notes: string | null | undefined): string {
  const m = /req(?:uisition)?\s*(?:id|#)\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9_.\-/]*)/i.exec(notes || '');
  return m && !/^(none|n\/a|not|undisclosed)/i.test(m[1]) ? normReq(m[1]) : '';
}

export const isHourly = (pay: string) => /\/\s*h(ou)?r\b|per hour|hourly|\/hour/i.test(pay || '');
/** Highest posted hourly rate, from text like "$65–$80/hr" (null when the pay isn't hourly). */
export function hourlyTop(l: Pick<Lead, 'basePay' | 'baseMax'>): number | null {
  const txt = String(l.basePay || '');
  if (!isHourly(txt)) return null;
  if (typeof l.baseMax === 'number' && l.baseMax > 0 && l.baseMax < 1000) return l.baseMax;
  const nums = [...txt.matchAll(/\$?\s*(\d{1,3}(?:\.\d+)?)(?![\d,kK])/g)].map(m => Number(m[1])).filter(n => n >= 10 && n < 1000);
  return nums.length ? Math.max(...nums) : null;
}
/** Highest posted annual base pay in dollars, from the lead's number or its text ("$120K–$150K"). Null for hourly pay. */
export function baseTop(l: Pick<Lead, 'basePay' | 'baseMax'>): number | null {
  const txt = String(l.basePay || '');
  if (isHourly(txt)) return null;
  if (typeof l.baseMax === 'number' && l.baseMax >= 1000) return l.baseMax;
  if (!txt || /undisclosed/i.test(txt)) return null;
  const nums = [...txt.matchAll(/\$?\s*(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*([kK])?/g)].map(m => {
    const n = Number(m[1].replace(/,/g, '')); return m[2] ? n * 1000 : n;
  }).filter(n => n >= 1000);
  return nums.length ? Math.max(...nums) : null;
}
/** Why a posted range is below the pay minimum (annual base or hourly), or null. Missing pay is never below. */
export function belowPay(l: Lead, year: number, hour?: number): string | null {
  const h = hourlyTop(l);
  if (h !== null) return hour && h < hour ? `Posted rate tops out at $${h}/hr, below the $${hour}/hr minimum.` : null;
  const top = baseTop(l);
  return top !== null && top < year ? `Posted base tops out at $${top.toLocaleString('en-US')}, below the $${year.toLocaleString('en-US')} minimum.` : null;
}

/** The existing JobPilot record for the same opening: employer + requisition ID, then official URL, then employer + title. */
export function matchExisting(l: Lead, existing: Existing[]): { rec: Existing; by: 'requisition ID' | 'URL' | 'title' } | null {
  const emp = normEmployer(l.employer), req = normReq(l.reqId), url = normUrl(l.url), title = normTitle(l.title);
  const same = existing.filter(e => normEmployer(e.company) === emp);
  if (req) { const r = same.find(e => reqIdFromNotes(e.notes) === req); if (r) return { rec: r, by: 'requisition ID' }; }
  if (url) { const r = existing.find(e => normUrl(e.url) === url); if (r) return { rec: r, by: 'URL' }; }
  const r = same.find(e => normTitle(e.title) === title);
  return r ? { rec: r, by: 'title' } : null;
}

export type ClassifyOpts = { windowStart: string; max: number; payTarget: number; payTargetHourly?: number };

/**
 * Decide each lead's fate, best rank first. Holds are leads a person must look at before anything is
 * saved; skips are leads that must not be saved (duplicate, applied, weak and undated).
 */
export function classify(leads: Lead[], existing: Existing[], o: ClassifyOpts): Outcome[] {
  const out: Outcome[] = [];
  const batch: Existing[] = []; // leads already accepted this run, so a lead can't be saved twice
  let added = 0;
  const sorted = [...leads].sort((a, b) => (a.rank || 99) - (b.rank || 99));
  for (const l of sorted) {
    const flags: string[] = [];
    if (!l.employer?.trim() || !l.title?.trim() || !l.url?.trim()) { out.push({ kind: 'hold', lead: l, reason: 'Missing employer, title or link.', flags }); continue; }
    if (isLinkedIn(l.url)) { out.push({ kind: 'hold', lead: l, reason: 'LinkedIn link: LinkedIn is not used. Needs the employer’s own posting.', flags }); continue; }
    if (isAggregator(l.url)) { out.push({ kind: 'hold', lead: l, reason: `Link is a job board (${host(l.url)}), not the employer’s site or application portal.`, flags }); continue; }
    if (l.availabilityConfirmed === false) { out.push({ kind: 'hold', lead: l, reason: 'Opening not confirmed on the employer’s site.', flags }); continue; }
    const low = belowPay(l, o.payTarget, o.payTargetHourly);
    if (low) { out.push({ kind: 'skip', lead: l, reason: low, flags }); continue; }
    if ((l.reasons || []).filter(r => String(r).trim()).length < 2) { out.push({ kind: 'hold', lead: l, reason: 'Fewer than two specific reasons for fit.', flags }); continue; }
    const undated = !/^\d{4}-\d{2}-\d{2}$/.test(String(l.postedDate || ''));
    if (undated && l.matchStrength !== 'strong') { out.push({ kind: 'skip', lead: l, reason: 'Undated posting and not a strong match.', flags }); continue; }
    if (!undated && l.postedDate < o.windowStart.slice(0, 10)) { out.push({ kind: 'skip', lead: l, reason: `Posted ${l.postedDate}, before this search window (${o.windowStart.slice(0, 10)}).`, flags }); continue; }

    const m = matchExisting(l, existing);
    if (m) {
      const st = m.rec.status;
      if (applied(st)) { out.push({ kind: 'skip', lead: l, reason: `Already applied (JobPilot: ${st}).`, recordId: m.rec.id, flags }); continue; }
      if (st === 'Archived') {
        flags.push(`Tracked before and archived; it is listed again${l.changeNote ? `: ${l.changeNote}` : ''}. Existing record kept.`);
        out.push({ kind: 'skip', lead: l, reason: `Already in JobPilot (Archived, matched by ${m.by}).`, recordId: m.rec.id, flags }); continue;
      }
      if (l.changeNote) flags.push(`Changed since tracked: ${l.changeNote}. Existing record kept.`);
      out.push({ kind: 'skip', lead: l, reason: `Already in JobPilot (${st}, matched by ${m.by}).`, recordId: m.rec.id, flags }); continue;
    }
    if (matchExisting(l, batch)) { out.push({ kind: 'skip', lead: l, reason: 'Same opening appears twice in this run.', flags }); continue; }
    if (added >= o.max) { out.push({ kind: 'hold', lead: l, reason: `Over this run’s limit of ${o.max} new leads.`, flags }); continue; }

    const emp = normEmployer(l.employer);
    const prior = existing.filter(e => normEmployer(e.company) === emp && applied(e.status));
    for (const p of prior) flags.push(`You applied to “${p.title}” at ${p.company} (${p.status}): review before preparing this one.`);
    out.push({ kind: 'add', lead: l, flags });
    batch.push({ id: 'new', company: l.employer, title: l.title, url: l.url, status: 'Saved', notes: l.reqId ? `Req ID: ${l.reqId}` : '', source: null, dateFound: null });
    added++;
  }
  return out;
}

/** The notes text saved on a new JobPilot record: every field the brief asks for that JobPilot has no column for. */
export function leadNotes(l: Lead, flags: string[], meta: { agent: string; runId: string; dateFound: string }) {
  const lines = [
    `${meta.agent} lead · rank #${l.rank} · Agent Hub run ${meta.runId}`,
    `Req ID: ${l.reqId?.trim() || 'none listed'}`,
    `Posted: ${l.postedDate || 'Undisclosed'}`,
    `Found: ${meta.dateFound}`,
    `Location: ${l.location || 'not stated'} (${l.workArrangement || 'arrangement not stated'})`,
    `Employment: ${l.employmentType || 'not stated'}`,
    `Base pay: ${l.basePay || 'Undisclosed'}${l.totalComp ? ` · Total comp (separate): ${l.totalComp}` : ''}`,
    `Closest benchmark: ${l.benchmark || 'not stated'}`,
    'Why you fit:',
    ...(l.reasons || []).slice(0, 2).map((r, i) => `${i + 1}. ${r}`),
    `Biggest gap / open question: ${l.gap || 'none noted'}`,
    `Verified on employer site: ${l.url}${l.verifiedAt ? ` at ${l.verifiedAt}` : ''}${l.verification ? ` (${l.verification})` : ''}`,
    ...flags.map(f => `Flag: ${f}`),
  ];
  return lines.join('\n');
}

/** JobPilot's remote_type column accepts only these. */
export function remoteType(s: string): 'remote' | 'hybrid' | 'on-site' | null {
  const t = String(s || '').toLowerCase();
  if (/hybrid/.test(t)) return 'hybrid';
  if (/remote/.test(t)) return 'remote';
  if (/on-?site|in[- ]office|in person/.test(t)) return 'on-site';
  return null;
}

/** Validate the agent's JSON lead list; anything malformed is reported, never guessed. */
export function parseLeads(v: unknown): { leads: Lead[]; problems: string[] } {
  const problems: string[] = [];
  const arr = (v && typeof v === 'object' && Array.isArray((v as { leads?: unknown }).leads)) ? (v as { leads: unknown[] }).leads : null;
  if (!arr) return { leads: [], problems: ['No "leads" array in the JSON.'] };
  const leads: Lead[] = [];
  arr.forEach((x, i) => {
    if (!x || typeof x !== 'object') { problems.push(`Lead ${i + 1} is not an object.`); return; }
    const o = x as Record<string, unknown>;
    const s = (k: string) => (o[k] === null || o[k] === undefined ? '' : String(o[k]).trim());
    leads.push({
      rank: Number(o.rank) || i + 1, employer: s('employer'), title: s('title'), reqId: s('reqId') || null, url: s('url'),
      postedDate: s('postedDate') || 'Undisclosed', dateFound: s('dateFound') || undefined,
      location: s('location'), workArrangement: s('workArrangement'),
      basePay: s('basePay') || 'Undisclosed', baseMax: typeof o.baseMax === 'number' ? o.baseMax : null, totalComp: s('totalComp') || null,
      employmentType: s('employmentType') || null,
      benchmark: s('benchmark'), reasons: Array.isArray(o.reasons) ? o.reasons.map(r => String(r).trim()).filter(Boolean) : [],
      gap: s('gap'), matchStrength: s('matchStrength') || undefined,
      availabilityConfirmed: o.availabilityConfirmed === undefined ? undefined : o.availabilityConfirmed === true,
      verifiedAt: s('verifiedAt') || undefined, verification: s('verification') || undefined, changeNote: s('changeNote') || null,
    });
  });
  return { leads, problems };
}

/** The last fenced ```json block in an agent's answer (the report comes first, the data last). */
export function lastJsonBlock(text: string): { json: unknown; report: string } | { error: string } {
  const re = /```json\s*\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null, last: RegExpExecArray | null = null;
  while ((m = re.exec(text))) last = m;
  if (!last) return { error: 'The answer has no ```json block with the lead list.' };
  try { return { json: JSON.parse(last[1]), report: (text.slice(0, last.index) + text.slice(last.index + last[0].length)).trim() }; }
  catch (e) { return { error: `The lead list isn’t valid JSON (${(e as Error).message}).` }; }
}
