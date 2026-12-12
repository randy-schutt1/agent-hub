// Pure checks for the dawah curriculum's research analysts (kinds/dawah-research.ts), which work from the
// Scout's records: today the Ethnographer. An Insight is kept only when its evidence points at records that
// exist; "several" or "pervasive" needs at least two different sources; new excerpts must be in a transcript.
// No I/O; tested in tests/dawah-research.test.ts.

import { checkExcerpts, type BatchSource, type Excerpt, type SourceRecord } from './scout';

export type ResearchRole = 'ethnographer' | 'comparative-theologian';
type RoleSpec = {
  title: string; types: string[]; firstId: number;
  /** an Insight may rest on external references alone (Bible or Qur'an), not only on the Scout's records */
  externalOk?: boolean;
  /** extra lines for the run prompt: what Agent Hub checks for this role */
  rules: string[];
};
export const ROLES: Record<ResearchRole, RoleSpec> = {
  ethnographer: { title: 'the Ethnographer', types: ['felt-need', 'belief', 'rhetorical-pattern', 'bridge-point', 'friction-point', 'sensitivity-flag'], firstId: 101, rules: [] },
  'comparative-theologian': {
    title: 'the Comparative Theologian', types: ['shared-ground', 'divergence', 'strongest-case', 'tension-in-text', 'weak-argument', 'quran-theme'], firstId: 201, externalOk: true,
    rules: [
      'Qur\'an and hadith: references only, in "external" (e.g. "Qur\'an 112:1-4"). Agent Hub marks each "(to verify)" for the Quranic Validator and drops any Insight that quotes their wording, so never put Qur\'an or hadith words in quotation marks.',
      'Every quran-theme Insight needs at least one Qur\'an reference in "external"; Agent Hub drops one without.',
      'Bible: quote only text a search result showed you, and name the translation (Louis Segond 1910, Bib la …) in the claim or in "external". Otherwise give the reference only. Agent Hub lowers to low confidence any Bible quote without a named translation.',
      'An Insight may rest on Bible or Qur\'an references alone (in "external"), or on the Scout\'s records (in "evidence"), or both.',
      'Write a strongest-case for every divergence; Agent Hub reports any divergence left without one.',
    ],
  },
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
  const theologian = role === 'comparative-theologian';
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
    let external = (Array.isArray(i.external) ? i.external : []).map(x => str(x, 300)).filter(Boolean).slice(0, 8);
    if (!evidence.length && !(R.externalOk && external.length)) { rejected.push({ id, reason: `no evidence that exists in this set${ev.length ? ` (${ev.join(', ')})` : ''}${R.externalOk ? ' and no external reference' : ''}` }); continue; }
    if (evidence.length < ev.length) notes.push({ id, note: `evidence ${ev.filter(x => !sourceOf.has(x)).join(', ')} removed: not in this set` });
    let confidence = pick(i.confidence, ['high', 'medium', 'low'] as const, 'medium');
    if (theologian) {
      const spans = quotedSpans(claim);
      if (spans.length && (type === 'quran-theme' || QURAN.test(claim))) { rejected.push({ id, reason: 'quotes Qur’an or hadith wording; references only (the Quranic Validator supplies the text)' }); continue; }
      external = external.map(x => (QURAN_REF.test(x) || /hadith|bukhari|muslim \d|tirmidhi|abu dawud|ibn majah|nasa.?i/i.test(x)) && !/to verify/i.test(x) ? `${x} (to verify)` : x);
      if (type === 'quran-theme' && !external.some(x => QURAN_REF.test(x))) { rejected.push({ id, reason: 'quran-theme without a Qur’an reference in external' }); continue; }
      if (spans.length && BIBLE_REF.test(claim + ' ' + external.join(' ')) && !TRANSLATION.test(claim + ' ' + external.join(' '))) {
        confidence = 'low'; notes.push({ id, note: 'Bible quote without a named translation: confidence set to low' });
      }
    }
    const sources = new Set(evidence.map(x => sourceOf.get(x)!));
    let spread = pick(i.spread, ['one-source', 'several', 'pervasive'] as const, 'one-source');
    // "several"/"pervasive" from the Scout's records needs two sources; a doctrine shown by references alone keeps its own word
    if (spread !== 'one-source' && sources.size < 2 && (evidence.length || !external.length)) { spread = 'one-source'; notes.push({ id, note: 'marked one-source: its evidence comes from a single source' }); }
    insights.push({
      id, by: role, type, claim, evidence, external,
      spread, confidence, for_teaching: str(i.for_teaching, 400), caution: str(i.caution, 400) || null,
    });
  }
  if (theologian) {
    const d = insights.filter(x => x.type === 'divergence').length, s = insights.filter(x => x.type === 'strongest-case').length;
    if (d > s) notes.push({ id: '(set)', note: `${d} divergences but only ${s} strongest cases: some divergence has no Christian case beside it` });
  }
  return { insights, excerpts, rejected, notes };
}

const QURAN = /qur.?an|koran|kouran|hadith|surah|sura\b/i;
const QURAN_REF = /(qur.?an|koran|kouran|surah?)\s*\d{1,3}\s*:\s*\d{1,3}/i;
const BIBLE_REF = /\b(?:[1-3]\s?)?[A-Z][a-zè]+\.?\s\d{1,3}:\d{1,3}/;
const TRANSLATION = /segond|\bLSG\b|bib la|haitian creole bible|\bKJV\b|\bNIV\b|\bESV\b|\bNKJV\b|\bNASB\b|darby|semeur|parole de vie/i;
/** Quoted passages of six words or more (straight or curly quotes, or « »). */
export function quotedSpans(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/"([^"]+)"|“([^”]+)”|«([^»]+)»/g)) {
    const q = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (q.split(/\s+/).length >= 6) out.push(q);
  }
  return out;
}
