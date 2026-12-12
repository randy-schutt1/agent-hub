// Pure checks for the Dawah Strategist (kinds/dawah-strategy.ts): his series of lessons is kept only where it
// stays inside the Meccan Master Plan and rests on the research. No I/O; tested in tests/dawah-strategy.test.ts.

import { norm } from './scout';
import { QURAN, QURAN_REF, quotedSpans } from './dawah-research';

export const LESSON_THEMES = ['who-god-is', 'unseen', 'afterlife', 'prophets'] as const;

export type Lesson = {
  id: string; order: number; title: string; title_ht: string; theme: typeof LESSON_THEMES[number]; goal: string; starts_from: string; path: string[];
  quran: string[]; bible_bridges: string[]; meets: string[]; cautions: string[]; words: { use: string[]; avoid: string[] }; reflection: string; builds_on: string[]; supports: string[];
};
export type Series = { title: string; summary: string; arc: string };

const str = (v: unknown, n = 800) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const list = (v: unknown, n = 300, max = 12) => (Array.isArray(v) ? v.map(x => str(x, n)).filter(Boolean).slice(0, max) : []);

/**
 * `findings`: every dossier finding as "D<n>/F<m>". `glossary`: normalised term → its dawah_use.
 * A lesson is dropped when it has no theme of the four, no support that exists, fewer than 3 path steps,
 * no reflection, or Qur'an/hadith wording in quotation marks. Smaller problems are corrected and noted.
 */
export function checkSeries(json: unknown, ctx: { findings: Set<string>; glossary: Map<string, string> }) {
  const j = (json ?? {}) as { series?: Record<string, unknown>; lessons?: Record<string, unknown>[] };
  const rejected: { id: string; reason: string }[] = [];
  const notes: { id: string; note: string }[] = [];
  const kept: Lesson[] = [];
  const seen = new Set<string>();
  (Array.isArray(j.lessons) ? j.lessons : []).forEach((l, i) => {
    const id = str(l?.id, 12) || `L${i + 1}`;
    if (seen.has(id)) return rejected.push({ id, reason: 'duplicate id' });
    seen.add(id);
    const theme = str(l.theme, 30).toLowerCase();
    if (!(LESSON_THEMES as readonly string[]).includes(theme)) return rejected.push({ id, reason: `theme “${theme || '(none)'}” is outside the Meccan Master Plan (who-god-is, unseen, afterlife, prophets)` });
    const asked = list(l.supports, 20, 30);
    const supports = asked.filter(x => ctx.findings.has(x));
    if (!supports.length) return rejected.push({ id, reason: `rests on no dossier finding that exists${asked.length ? ` (${asked.join(', ')})` : ''}: needs research first` });
    if (supports.length < asked.length) notes.push({ id, note: `${asked.filter(x => !ctx.findings.has(x)).join(', ')} removed: no such finding` });
    let path = list(l.path, 400, 20);
    if (path.length < 3) return rejected.push({ id, reason: `path has ${path.length} step${path.length === 1 ? '' : 's'}; it needs 3 to 8` });
    if (path.length > 8) { notes.push({ id, note: `path cut from ${path.length} to 8 steps` }); path = path.slice(0, 8); }
    const reflection = str(l.reflection, 500);
    if (!reflection) return rejected.push({ id, reason: 'no reflection: a lesson leaves the listener a question' });
    const texts = [str(l.goal, 800), str(l.starts_from, 600), ...path, reflection];
    if (texts.some(t => quotedSpans(t).length && QURAN.test(t))) return rejected.push({ id, reason: 'quotes Qur’an or hadith wording; references only' });
    const qAsked = list(l.quran, 80);
    const quran = qAsked.filter(x => QURAN_REF.test(x)).map(x => (/to verify/i.test(x) ? x : `${x} (to verify)`));
    if (quran.length < qAsked.length) notes.push({ id, note: `not a Qur’an reference, removed: ${qAsked.filter(x => !QURAN_REF.test(x)).join('; ')}` });
    const w = (l.words ?? {}) as { use?: unknown; avoid?: unknown };
    const use: string[] = [];
    for (const t of list(w.use, 60, 30)) {
      const u = ctx.glossary.get(norm(t));
      if (!u) notes.push({ id, note: `“${t}” isn’t in the glossary yet: removed from use (ask the Lexicographer)` });
      else if (u === 'avoid') notes.push({ id, note: `“${t}” is marked avoid in the glossary: removed from use` });
      else use.push(t);
    }
    const avoid = list(w.avoid, 60, 30);
    const order = Number.isFinite(Number(l.order)) ? Number(l.order) : i + 1;
    kept.push({
      id, order, title: str(l.title, 160), title_ht: str(l.title_ht, 160), theme: theme as Lesson['theme'], goal: str(l.goal, 800), starts_from: str(l.starts_from, 600), path,
      quran, bible_bridges: list(l.bible_bridges, 80), meets: list(l.meets, 300), cautions: list(l.cautions, 300), words: { use, avoid }, reflection,
      builds_on: list(l.builds_on, 12, 20), supports,
    });
  });
  kept.sort((a, b) => a.order - b.order);
  kept.forEach((l, i) => {
    l.order = i + 1;
    const earlier = new Set(kept.slice(0, i).map(x => x.id));
    const bad = l.builds_on.filter(x => !earlier.has(x));
    if (bad.length) { notes.push({ id: l.id, note: `builds_on ${bad.join(', ')} removed: not an earlier lesson` }); l.builds_on = l.builds_on.filter(x => earlier.has(x)); }
  });
  const s = (j.series ?? {}) as Record<string, unknown>;
  const series: Series = { title: str(s.title, 200), summary: str(s.summary, 1500), arc: str(s.arc, 2000) };
  return { series, lessons: kept, rejected, notes };
}
