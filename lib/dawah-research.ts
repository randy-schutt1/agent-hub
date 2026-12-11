// Pure checks for the dawah curriculum's research analysts (kinds/dawah-research.ts), which work from the
// Scout's records: today the Ethnographer. An Insight is kept only when its evidence points at records that
// exist; "several" or "pervasive" needs at least two different sources; new excerpts must be in a transcript.
// No I/O; tested in tests/dawah-research.test.ts.

import { checkExcerpts, type BatchSource, type Excerpt, type SourceRecord } from './scout';

export type ResearchRole = 'ethnographer';
export const ROLES: Record<ResearchRole, { title: string; types: string[]; firstId: number }> = {
  ethnographer: { title: 'the Ethnographer', types: ['felt-need', 'belief', 'rhetorical-pattern', 'bridge-point', 'friction-point', 'sensitivity-flag'], firstId: 101 },
};
export const isResearchRole = (r: unknown): r is ResearchRole => typeof r === 'string' && r in ROLES;

export type Insight = {
  id: string; by: ResearchRole; type: string; claim: string; evidence: string[]; external: string[];
  spread: 'one-source' | 'several' | 'pervasive'; confidence: 'high' | 'medium' | 'low'; for_teaching: string; caution: string | null;
};
/** The Scout's envelope, as read from research/inbox/*-scout-*.json. */
export type ScoutRecords = { brief?: string; sources: SourceRecord[]; excerpts: Excerpt[] };

const str = (v: unknown, n = 600) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const pick = <T extends string>(v: unknown, list: readonly T[], d: T): T => (typeof v === 'string' && (list as readonly string[]).includes(v.trim().toLowerCase()) ? v.trim().toLowerCase() as T : d);

export function checkInsights(json: unknown, role: ResearchRole, given: ScoutRecords, transcripts: BatchSource[], o: { maxNewExcerptsPerSource: number }) {
  const R = ROLES[role];
  const j = (json ?? {}) as { insights?: Record<string, unknown>[]; excerpts?: Record<string, unknown>[] };
  const rejected: { id: string; reason: string }[] = [];
  const notes: { id: string; note: string }[] = [];

  // new excerpts: only from the transcripts the run was given, in this role's id range
  const fresh = (Array.isArray(j.excerpts) ? j.excerpts : []).filter(e => {
    const n = Number(/^E(\d+)$/.exec(str(e?.id, 12))?.[1]);
    if (n >= R.firstId && n < R.firstId + 100) return true;
    rejected.push({ id: str(e?.id, 12) || '(no id)', reason: `new excerpts must be numbered from E${R.firstId}` });
    return false;
  });
  const ex = checkExcerpts({ excerpts: fresh }, transcripts, { maxPerSource: o.maxNewExcerptsPerSource });
  for (const x of ex.rejected) rejected.push({ id: x.id, reason: x.reason });
  const excerpts = ex.excerpts;

  const sourceOf = new Map<string, string>();
  for (const s of given.sources) sourceOf.set(s.id, s.id);
  for (const e of [...given.excerpts, ...excerpts]) sourceOf.set(e.id, e.source);

  const insights: Insight[] = [];
  const seen = new Set<string>();
  for (const i of Array.isArray(j.insights) ? j.insights : []) {
    const id = str(i?.id, 12) || `I${R.firstId + insights.length + rejected.length}`;
    if (seen.has(id)) { rejected.push({ id, reason: 'duplicate id' }); continue; }
    seen.add(id);
    const type = str(i.type, 40).toLowerCase();
    if (!R.types.includes(type)) { rejected.push({ id, reason: `type “${type || '(none)'}” isn’t one of ${R.title}’s` }); continue; }
    const claim = str(i.claim, 800);
    if (!claim) { rejected.push({ id, reason: 'no claim' }); continue; }
    const ev = (Array.isArray(i.evidence) ? i.evidence : []).map(x => str(x, 12));
    const evidence = ev.filter(x => sourceOf.has(x));
    if (!evidence.length) { rejected.push({ id, reason: `no evidence that exists in this set${ev.length ? ` (${ev.join(', ')})` : ''}` }); continue; }
    if (evidence.length < ev.length) notes.push({ id, note: `evidence ${ev.filter(x => !sourceOf.has(x)).join(', ')} removed: not in this set` });
    const sources = new Set(evidence.map(x => sourceOf.get(x)!));
    let spread = pick(i.spread, ['one-source', 'several', 'pervasive'] as const, 'one-source');
    if (spread !== 'one-source' && sources.size < 2) { spread = 'one-source'; notes.push({ id, note: 'marked one-source: its evidence comes from a single source' }); }
    insights.push({
      id, by: role, type, claim, evidence, external: (Array.isArray(i.external) ? i.external : []).map(x => str(x, 300)).filter(Boolean).slice(0, 5),
      spread, confidence: pick(i.confidence, ['high', 'medium', 'low'] as const, 'medium'), for_teaching: str(i.for_teaching, 400), caution: str(i.caution, 400) || null,
    });
  }
  return { insights, excerpts, rejected, notes };
}
