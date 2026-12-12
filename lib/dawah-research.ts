// Pure checks for the dawah curriculum's research analysts (kinds/dawah-research.ts), which work from the
// Scout's records: today the Ethnographer. An Insight is kept only when its evidence points at records that
// exist; "several" or "pervasive" needs at least two different sources; new excerpts must be in a transcript.
// No I/O; tested in tests/dawah-research.test.ts.

import { checkExcerpts, norm, type BatchSource, type Excerpt, type SourceRecord } from './scout';

export type ResearchRole = 'ethnographer' | 'comparative-theologian' | 'lexicographer';
type RoleSpec = {
  title: string; types: string[]; firstId: number;
  /** an Insight may rest on external references alone (Bible or Qur'an), not only on the Scout's records */
  externalOk?: boolean;
  /** extra lines for the run prompt: what Agent Hub checks for this role */
  rules: string[];
  /** what the role writes: Insights, or Glossary Entries */
  output?: 'insights' | 'glossary';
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
  lexicographer: {
    title: 'the Lexicographer', types: [], firstId: 301, output: 'glossary',
    rules: [
      'Your output is "glossary" (Glossary Entries, from G301), not insights.',
      'Cite as evidence only excerpts in which the term (or one of its variants) actually appears; Agent Hub removes evidence that doesn\'t contain the word. With no evidence, an entry is recorded as general usage.',
      'seed_match: the Kreyòl rendering from the seed list below, exactly as written there, or "new". Agent Hub checks it against the list.',
      'Terms already in the team glossary (listed below) need an entry only if these sermons show something new about them.',
      'Every use-with-care or avoid entry needs an "instead"; Agent Hub reports any without one.',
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
  const excerpts = newExcerpts(j.excerpts, R.firstId, transcripts, o, rejected);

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

export const QURAN = /qur.?an|koran|kouran|hadith|surah|sura\b/i;
export const QURAN_REF = /(qur.?an|koran|kouran|surah?)\s*\d{1,3}\s*:\s*\d{1,3}/i;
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

/* ---------- the Lexicographer ---------- */

export type Seed = { kreyol: string; transliteration: string; arabic: string; category: string };
export type GlossaryEntry = {
  id: string; term: string; variants: string[]; fr: string | null; en: string; register: 'christian' | 'vodou' | 'islamic' | 'general'; sense: string;
  evidence: string[]; dawah_use: 'use' | 'use-with-care' | 'avoid'; instead: string | null; islamic_term: string | null; seed_match: string; status: 'proposed'; notes: string | null;
};

/** Read reference/vokabile-seed.tsv (header: phase, category, arabic, transliteration, kreyol, explanation). */
export function parseSeed(tsv: string): Seed[] {
  const [head, ...rows] = tsv.split('\n').filter(Boolean);
  const col = (n: string) => head.split('\t').indexOf(n);
  return rows.map(r => r.split('\t')).map(c => ({ category: c[col('category')] ?? '', arabic: c[col('arabic')] ?? '', transliteration: c[col('transliteration')] ?? '', kreyol: c[col('kreyol')] ?? '' })).filter(s => s.kreyol);
}

const has = (text: string, word: string) => { const w = norm(word); return !!w && ` ${norm(text)} `.includes(` ${w} `); };

export function checkGlossary(json: unknown, given: ScoutRecords, transcripts: BatchSource[], seeds: Seed[], o: { maxNewExcerptsPerSource: number }) {
  const R = ROLES.lexicographer;
  const j = (json ?? {}) as { glossary?: Record<string, unknown>[]; excerpts?: Record<string, unknown>[] };
  const rejected: { id: string; reason: string }[] = [];
  const notes: { id: string; note: string }[] = [];
  const excerpts = newExcerpts(j.excerpts, R.firstId, transcripts, o, rejected);
  const textOf = new Map([...given.excerpts, ...excerpts].map(e => [e.id, e.text]));
  const seedBy = new Map<string, Seed>();
  for (const s of seeds) { for (const k of [s.kreyol, s.transliteration]) if (norm(k) && !seedBy.has(norm(k))) seedBy.set(norm(k), s); }

  const entries: GlossaryEntry[] = [];
  const seen = new Set<string>();
  for (const g of Array.isArray(j.glossary) ? j.glossary : []) {
    const id = str(g?.id, 12) || `G${R.firstId + entries.length + rejected.length}`;
    const term = str(g.term, 80);
    if (!term) { rejected.push({ id, reason: 'no term' }); continue; }
    if (seen.has(norm(term))) { rejected.push({ id, reason: `“${term}” is already in this answer` }); continue; }
    seen.add(norm(term));
    const use = str(g.dawah_use, 20).toLowerCase();
    if (!['use', 'use-with-care', 'avoid'].includes(use)) { rejected.push({ id, reason: `dawah_use “${use || '(none)'}” isn’t use, use-with-care or avoid` }); continue; }
    const variants = (Array.isArray(g.variants) ? g.variants : []).map(x => str(x, 60)).filter(Boolean).slice(0, 8);
    // evidence: an excerpt that exists and actually contains the word
    const ev = (Array.isArray(g.evidence) ? g.evidence : []).map(x => str(x, 12));
    const evidence = ev.filter(x => textOf.has(x) && [term, ...variants].some(w => has(textOf.get(x)!, w)));
    if (evidence.length < ev.length) notes.push({ id, note: `evidence ${ev.filter(x => !evidence.includes(x)).join(', ')} removed: ${ev.some(x => !textOf.has(x)) ? 'not in this set or ' : ''}the word isn’t in it` });
    let extra = str(g.notes, 400);
    if (!evidence.length && !/general usage/i.test(extra)) extra = [extra, 'general usage (no excerpt here shows it)'].filter(Boolean).join(' · ');
    // seed_match: only an entry that is really in the seed list
    const claimed = str(g.seed_match, 120);
    let seedMatch = 'new';
    const hit = (claimed && norm(claimed) !== 'new' ? seedBy.get(norm(claimed)) : undefined) ?? seedBy.get(norm(term)) ?? variants.map(v => seedBy.get(norm(v))).find(Boolean);
    const claimedReal = !!claimed && norm(claimed) !== 'new';
    if (hit) {
      seedMatch = hit.kreyol;
      if (claimedReal && seedBy.get(norm(claimed)) !== hit) notes.push({ id, note: `seed_match “${claimed}” isn’t in the seed list: corrected to “${hit.kreyol}”` });
    } else if (claimedReal) notes.push({ id, note: `seed_match “${claimed}” isn’t in the seed list: set to new` });
    const instead = str(g.instead, 120) || null;
    if (use !== 'use' && !instead) notes.push({ id, note: `${use} without an “instead”` });
    entries.push({
      id, term, variants, fr: str(g.fr, 80) || null, en: str(g.en, 200), register: pick(g.register, ['christian', 'vodou', 'islamic', 'general'] as const, 'general'),
      sense: str(g.sense, 600), evidence, dawah_use: use as GlossaryEntry['dawah_use'], instead, islamic_term: str(g.islamic_term, 120) || null,
      seed_match: seedMatch, status: 'proposed', notes: extra || null,
    });
  }
  return { entries, excerpts, rejected, notes };
}

/** New excerpts in a role's id range, kept only if their words are in a transcript. */
function newExcerpts(raw: unknown, firstId: number, transcripts: BatchSource[], o: { maxNewExcerptsPerSource: number }, rejected: { id: string; reason: string }[]) {
  const fresh = (Array.isArray(raw) ? raw : []).filter((e: Record<string, unknown>) => {
    const n = Number(/^E(\d+)$/.exec(str(e?.id, 12))?.[1]);
    if (n >= firstId && n < firstId + 100) return true;
    rejected.push({ id: str(e?.id, 12) || '(no id)', reason: `new excerpts must be numbered from E${firstId}` });
    return false;
  });
  const ex = checkExcerpts({ excerpts: fresh }, transcripts, { maxPerSource: o.maxNewExcerptsPerSource });
  for (const x of ex.rejected) rejected.push({ id: x.id, reason: x.reason });
  return ex.excerpts;
}

/** The team glossary (research/glossary.json): one entry per term; later sightings add where it was seen, never overwrite. */
export type TeamGlossary = { version: 1; entries: (GlossaryEntry & { key: string; seen_in: { file: string; run: string; evidence: string[] }[] })[] };
export function mergeGlossary(g: TeamGlossary, entries: GlossaryEntry[], file: string, run: string) {
  let added = 0, again = 0;
  for (const e of entries) {
    const key = norm(e.term);
    const cur = g.entries.find(x => x.key === key);
    if (cur) { cur.seen_in.push({ file, run, evidence: e.evidence }); again++; continue; }
    g.entries.push({ ...e, id: `G${g.entries.length + 1}`, key, seen_in: [{ file, run, evidence: e.evidence }] });
    added++;
  }
  return { added, again };
}
