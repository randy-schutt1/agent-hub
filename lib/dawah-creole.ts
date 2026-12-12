// Pure checks for the Haitian Creole Linguist (kinds/dawah-creole.ts).
// Transcreation only starts after the human scholar gate (.scholar.json) is open.
// Code splices verbatim imam-approved Kreyòl from quran_ht (or scholar creole_overrides) into [QURAN …]
// placeholders, refuses drafts that drop/paraphrase unapproved Qur'an ayahs or quote scripture from memory,
// checks glossary avoid-terms and section correspondence, and validates glossary approval decisions.
// No I/O; tested in tests/dawah-creole.test.ts.

import { norm } from './scout';
import { WORDS_PER_MINUTE } from './dawah-script';
import { hasUnapprovedScriptureQuote, refKey, type ResolvedQuranRef } from './dawah-validate';

export type GlossaryDecision = {
  term: string; decision: 'approved' | 'keep-proposed';
  dawah_use?: 'use' | 'use-with-care' | 'avoid'; instead?: string | null; notes?: string | null;
};

export type CreoleScript = {
  lesson: string; title_ht: string; sections: { name: string; text: string }[];
  words: number; minutes: number;
  notes_for_backcheck: string; notes_for_peer_reviewer: string;
};

const str = (v: unknown, n = 20000) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const PLACEHOLDER = /\[(QURAN|HADITH|BIBLE)\s+([^\]]+)\]/gi;
const QURAN_PLACEHOLDER = /\[QURAN\s+([^\]]+)\]/gi;
const HADITH_PLACEHOLDER = /\[HADITH\s+([^\]]+)\]/gi;
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function lookupOverride(overrides: Record<string, string>, kind: 'quran' | 'hadith', raw: string, normalized?: string | null) {
  return overrides[raw] || (normalized ? overrides[normalized] : '') || overrides[refKey(kind, raw)] || (normalized ? overrides[refKey(kind, normalized)] : '') || null;
}

/** Splice verbatim imam-approved Kreyòl (quran_ht) or scholar creole_overrides into [QURAN …] (and scholar [HADITH …] overrides) in code. */
export function spliceCreoleQuran(
  sections: { name: string; text: string }[],
  resolvedQuran: ResolvedQuranRef[],
  scholarOverrides: Record<string, string> = {},
) {
  const byRaw = new Map<string, ResolvedQuranRef>();
  const byNorm = new Map<string, ResolvedQuranRef>();
  for (const r of resolvedQuran) {
    byRaw.set(r.raw.trim(), r);
    if (r.normalized) byNorm.set(r.normalized, r);
  }
  return sections.map(s => {
    let text = s.text.replace(QURAN_PLACEHOLDER, (full, inner: string) => {
      const raw = inner.trim();
      const r = byRaw.get(raw) ?? byNorm.get(raw);
      const label = r?.normalized || raw;
      const approved = (r?.htApprovedComplete && r.htApprovedText) ? r.htApprovedText : lookupOverride(scholarOverrides, 'quran', raw, r?.normalized);
      if (!approved) return full;
      return `“${approved}” (Koran ${label})`;
    });
    text = text.replace(HADITH_PLACEHOLDER, (full, inner: string) => {
      const raw = inner.trim();
      const override = lookupOverride(scholarOverrides, 'hadith', raw);
      if (!override) return full;
      return `“${override}” (${raw})`;
    });
    return { name: s.name, text };
  });
}

export function checkCreole(
  json: unknown,
  ctx: {
    lessonId: string; titleHt: string; englishSections: { name: string; text: string }[];
    resolvedQuran: ResolvedQuranRef[]; scholarCreoleOverrides?: Record<string, string>;
    avoidTerms: string[]; glossaryTerms: string[]; minutes: number;
  },
) {
  const j = (json ?? {}) as Record<string, unknown>;
  const notes: string[] = [];
  const overrides = ctx.scholarCreoleOverrides ?? {};

  const rawSections = (Array.isArray(j.sections) ? j.sections as Record<string, unknown>[] : [])
    .map(s => ({ name: str(s?.name, 140), text: str(s?.text) }))
    .filter(s => s.text);
  if (rawSections.length < 3) {
    return { fail: `the Kreyòl draft has ${rawSections.length} section${rawSections.length === 1 ? '' : 's'} with text; a lesson needs at least 3` };
  }
  if (ctx.englishSections.length >= 3 && rawSections.length !== ctx.englishSections.length) {
    return { fail: `section count mismatch: approved English has ${ctx.englishSections.length} sections, Kreyòl has ${rawSections.length}` };
  }

  const allRaw = rawSections.map(s => s.text).join('\n\n');
  const allNorm = ` ${norm(allRaw)} `;
  const allowedTexts = [
    ...ctx.resolvedQuran.flatMap(r => [r.htApprovedText ?? '', r.enText ?? '', r.arabicText ?? '']),
    ...Object.values(overrides),
  ].filter(Boolean);

  // Refuse Qur'an or hadith wording quoted from memory
  const badQuote = hasUnapprovedScriptureQuote(allRaw.replace(PLACEHOLDER, ''), allowedTexts);
  if (badQuote) {
    return { fail: `Kreyòl draft quotes Qur’an or hadith wording not in the code-supplied approved sources (“${badQuote.slice(0, 100)}…”)` };
  }

  // Every Qur'an reference from the English draft must stay represented accurately
  for (const r of ctx.resolvedQuran) {
    const label = r.normalized || r.raw;
    const hasPlaceholder = new RegExp(`\\[QURAN\\s+${escRe(r.raw)}\\]`, 'i').test(allRaw) || new RegExp(`\\[QURAN\\s+${escRe(label)}\\]`, 'i').test(allRaw);
    const approved = (r.htApprovedComplete && r.htApprovedText) ? r.htApprovedText : lookupOverride(overrides, 'quran', r.raw, r.normalized);
    if (approved) {
      const hasVerbatim = allNorm.includes(` ${norm(approved)} `);
      if (!hasPlaceholder && !hasVerbatim) {
        return { fail: `Qur’an ${label} is missing from the Kreyòl draft (keep [QURAN ${label}] so code can splice the imam-approved text)` };
      }
    } else {
      if (!hasPlaceholder) {
        return { fail: `Qur’an ${label} has no imam-approved Kreyòl yet; keep [QURAN ${label}] as a placeholder instead of translating it` };
      }
      notes.push(`Qur’an ${label}: no imam-approved Kreyòl in quran_ht yet; placeholder kept for human scholar`);
    }
  }

  const sections = spliceCreoleQuran(rawSections, ctx.resolvedQuran, overrides);
  const allSpliced = sections.map(s => s.text).join('\n\n');

  for (const t of ctx.avoidTerms) {
    if (norm(t) && ` ${norm(allSpliced)} `.includes(` ${norm(t)} `)) {
      notes.push(`uses “${t}”, which the team glossary marks avoid`);
    }
  }
  const words = allSpliced.replace(PLACEHOLDER, '').split(/\s+/).filter(w => /\p{L}/u.test(w)).length;
  const minutes = Math.round((words / WORDS_PER_MINUTE) * 10) / 10;
  if (ctx.minutes > 0 && (minutes < ctx.minutes * 0.7 || minutes > ctx.minutes * 1.3)) {
    notes.push(`about ${minutes} spoken minutes in Kreyòl; target is ${ctx.minutes}`);
  }
  if (!sections[sections.length - 1].text.includes('?')) {
    notes.push('the last Kreyòl section doesn’t end with the reflection question');
  }

  // Validate glossary approval decisions against real terms in research/glossary.json
  const canonical = new Map(ctx.glossaryTerms.map(t => [norm(t), t]));
  const glossaryReviews: GlossaryDecision[] = [];
  const seenTerms = new Set<string>();
  for (const g of (Array.isArray(j.glossary_reviews) ? j.glossary_reviews as Record<string, unknown>[] : []).slice(0, 40)) {
    const rawTerm = str(g?.term, 120);
    const canon = canonical.get(norm(rawTerm));
    if (!canon) { if (rawTerm) notes.push(`glossary review for “${rawTerm}” ignored: not in research/glossary.json`); continue; }
    if (seenTerms.has(canon)) continue;
    seenTerms.add(canon);
    const dec = str(g?.decision, 20).toLowerCase() === 'approved' ? 'approved' : 'keep-proposed';
    const du = str(g?.dawah_use, 20).toLowerCase();
    const dawah_use = (du === 'use' || du === 'use-with-care' || du === 'avoid') ? du : undefined;
    const instead = g?.instead === null ? null : (typeof g?.instead === 'string' ? str(g.instead, 160) || null : undefined);
    const gNotes = g?.notes === null ? null : (typeof g?.notes === 'string' ? str(g.notes, 400) || null : undefined);
    if ((dawah_use === 'avoid' || dawah_use === 'use-with-care') && instead === null) {
      notes.push(`glossary review for “${canon}” (${dawah_use}) has no “instead” alternative`);
    }
    glossaryReviews.push({ term: canon, decision: dec, ...(dawah_use ? { dawah_use } : {}), ...(instead !== undefined ? { instead } : {}), ...(gNotes !== undefined ? { notes: gNotes } : {}) });
  }

  const creole: CreoleScript = {
    lesson: ctx.lessonId,
    title_ht: str(j.title_ht, 200) || ctx.titleHt,
    sections,
    words,
    minutes,
    notes_for_backcheck: str(j.notes_for_backcheck, 2000),
    notes_for_peer_reviewer: str(j.notes_for_peer_reviewer, 2000),
  };
  return { creole, glossaryReviews, notes };
}
