// Pure parts of the Research Manager (kinds/dawah-lead.ts): what the research team has done so far, and
// checking his dossier. A finding is kept only if what it rests on exists in the round's records; "strong"
// needs support from two sources or two analysts. No I/O; tested in tests/dawah-lead.test.ts.

import type { Excerpt, SourceRecord } from './scout';
import type { GlossaryEntry, Insight, ResearchRole } from './dawah-research';

export const THEMES = ['who-god-is', 'unseen', 'afterlife', 'prophets', 'scripture', 'culture', 'language', 'other'] as const;

/** One research round: a Scout file and what each analyst wrote about it. */
export type Round = {
  file: string;
  scout: { brief?: string; sources: SourceRecord[]; excerpts: Excerpt[] };
  analyses: { role: ResearchRole; file: string; insights?: Insight[]; glossary?: GlossaryEntry[]; excerpts?: Excerpt[]; report?: string }[];
};

export type Finding = { id: string; theme: string; finding: string; supports: string[]; strength: 'strong' | 'moderate' | 'thin'; for_strategy: string };
export type Dossier = { summary: string; findings: Finding[]; conflicts: { ids: string[]; note: string }[]; gaps: string[]; next_scout_brief: string };

const str = (v: unknown, n = 800) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

/** Every id in a round, and what it traces back to: the analyst who wrote it and the sources behind it. */
export function idIndex(round: Round) {
  const idx = new Map<string, { role: string; sources: Set<string> }>();
  const srcOf = new Map<string, string>();
  for (const s of round.scout.sources) { idx.set(s.id, { role: 'scout', sources: new Set([s.id]) }); srcOf.set(s.id, s.id); }
  const allExcerpts = [...round.scout.excerpts, ...round.analyses.flatMap(a => a.excerpts ?? [])];
  for (const e of allExcerpts) { idx.set(e.id, { role: 'scout', sources: new Set([e.source]) }); srcOf.set(e.id, e.source); }
  for (const a of round.analyses) {
    for (const i of a.insights ?? []) idx.set(i.id, { role: a.role, sources: new Set(i.evidence.map(x => srcOf.get(x)).filter((x): x is string => !!x)) });
    for (const g of a.glossary ?? []) idx.set(g.id, { role: a.role, sources: new Set(g.evidence.map(x => srcOf.get(x)).filter((x): x is string => !!x)) });
  }
  return idx;
}

export function checkDossier(json: unknown, round: Round) {
  const j = ((json as { dossier?: unknown })?.dossier ?? json ?? {}) as Record<string, unknown>;
  const idx = idIndex(round);
  const rejected: { id: string; reason: string }[] = [];
  const notes: { id: string; note: string }[] = [];
  const findings: Finding[] = [];
  for (const f of Array.isArray(j.findings) ? j.findings as Record<string, unknown>[] : []) {
    const id = str(f?.id, 12) || `F${findings.length + rejected.length + 1}`;
    const text = str(f.finding, 1200);
    if (!text) { rejected.push({ id, reason: 'no finding' }); continue; }
    const asked = (Array.isArray(f.supports) ? f.supports : []).map(x => str(x, 12));
    const supports = asked.filter(x => idx.has(x));
    if (!supports.length) { rejected.push({ id, reason: `nothing it rests on exists in this round${asked.length ? ` (${asked.join(', ')})` : ''}` }); continue; }
    if (supports.length < asked.length) notes.push({ id, note: `${asked.filter(x => !idx.has(x)).join(', ')} removed: not in this round` });
    const roles = new Set(supports.map(x => idx.get(x)!.role));
    const sources = new Set(supports.flatMap(x => [...idx.get(x)!.sources]));
    let strength = (['strong', 'moderate', 'thin'] as const).find(s => s === str(f.strength, 12).toLowerCase()) ?? 'moderate';
    if (strength === 'strong' && sources.size < 2 && roles.size < 2) { strength = 'moderate'; notes.push({ id, note: 'strong → moderate: one source and one analyst' }); }
    const theme = str(f.theme, 30).toLowerCase();
    findings.push({ id, theme: (THEMES as readonly string[]).includes(theme) ? theme : 'other', finding: text, supports, strength, for_strategy: str(f.for_strategy, 600) });
  }
  const conflicts = (Array.isArray(j.conflicts) ? j.conflicts as Record<string, unknown>[] : []).map(c => ({ ids: (Array.isArray(c?.ids) ? c.ids : []).map(x => str(x, 12)).filter(x => idx.has(x)), note: str(c?.note, 600) }))
    .filter(c => c.ids.length && c.note);
  const dossier: Dossier = {
    summary: str(j.summary, 3000), findings, conflicts,
    gaps: (Array.isArray(j.gaps) ? j.gaps : []).map(x => str(x, 300)).filter(Boolean).slice(0, 12),
    next_scout_brief: str(j.next_scout_brief, 1500),
  };
  return { dossier, rejected, notes };
}

/** What the plan run sees about each round: coverage by topic, which analyses are in, whether a dossier exists. */
export function roundState(r: Round, roles: ResearchRole[], hasDossier: boolean) {
  const topics: Record<string, number> = {};
  for (const s of r.scout.sources) for (const t of s.topics ?? []) topics[t] = (topics[t] ?? 0) + 1;
  return {
    file: r.file, brief: r.scout.brief ?? '', sources: r.scout.sources.length, withWords: r.scout.sources.filter(s => s.reviewed !== 'not-reviewed').length,
    excerpts: r.scout.excerpts.length, topics, analysed: roles.filter(x => r.analyses.some(a => a.role === x)), missing: roles.filter(x => !r.analyses.some(a => a.role === x)), dossier: hasDossier,
  };
}
