// Pure checks for the Scriptwriter (kinds/dawah-script.ts). A draft is refused if it puts Qur'an or hadith
// words in quotation marks: scripture goes in as placeholders ([QURAN 112:1-4], [HADITH …], [BIBLE …]) for the
// Quranic Validator. Smaller problems are noted for the reviewers. No I/O; tested in tests/dawah-script.test.ts.

import { norm } from './scout';
import { QURAN, quotedSpans } from './dawah-research';
import type { Lesson } from './dawah-strategy';

export const WORDS_PER_MINUTE = 130;
export type Script = {
  lesson: string; title: string; sections: { name: string; text: string }[];
  references: { quran: string[]; hadith: string[]; bible: string[] }; words: number; minutes: number;
  notes_for_validator: string; notes_for_linguist: string;
};

const str = (v: unknown, n = 20000) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const PLACEHOLDER = /\[(QURAN|HADITH|BIBLE)\s+([^\]]+)\]/gi;
const BIBLE_REF = /\b(?:[1-3]\s?)?[A-Z][a-z]+\.?\s\d{1,3}:\d{1,3}/;
/** "Allah says" / "the Prophet said" followed by a quotation: scripture wording, whatever the marks. */
const SAYS = /(allah|god|the (holy )?qur.?an|the prophet|muhammad)[^.!?\n]{0,40}\b(says|said|tells us|declares)\b[^.!?\n]{0,10}["“«]/i;

export function scriptRefs(text: string) {
  const out = { quran: [] as string[], hadith: [] as string[], bible: [] as string[] };
  for (const m of text.matchAll(PLACEHOLDER)) {
    const k = m[1].toLowerCase() as 'quran' | 'hadith' | 'bible';
    const v = m[2].trim();
    if (!out[k].includes(v)) out[k].push(v);
  }
  return out;
}

export function checkScript(json: unknown, lesson: Lesson, ctx: { avoid: string[]; minutes: number }) {
  const j = (json ?? {}) as Record<string, unknown>;
  const notes: string[] = [];
  const sections = (Array.isArray(j.sections) ? j.sections as Record<string, unknown>[] : []).map(s => ({ name: str(s?.name, 120), text: str(s?.text) })).filter(s => s.text);
  if (sections.length < 3) return { fail: `the draft has ${sections.length} section${sections.length === 1 ? '' : 's'} with text; a lesson needs at least 3` };
  const all = sections.map(s => s.text).join('\n\n');
  // scripture wording: refused outright
  for (const s of sections) for (const para of s.text.split(/\n+/)) {
    const bare = para.replace(PLACEHOLDER, '');
    if ((quotedSpans(bare).length && QURAN.test(bare)) || SAYS.test(bare)) {
      return { fail: `“${s.name}” quotes Qur’an or hadith wording (“${para.slice(0, 120)}…”); scripture goes in as placeholders only` };
    }
    if (quotedSpans(bare).some(q => q.split(/\s+/).length >= 6) && BIBLE_REF.test(bare)) notes.push(`“${s.name}” quotes a Bible verse in words; use a [BIBLE …] placeholder so the audience’s own translation is used`);
  }
  const refs = scriptRefs(all);
  const planned = new Set(lesson.quran.map(q => q.replace(/\(to verify\)/i, '').replace(/^(qur.?an|surah?)\s*/i, '').trim()));
  const extra = refs.quran.filter(q => !planned.has(q));
  if (extra.length) notes.push(`Qur’an placeholders not in the lesson’s list: ${extra.join(', ')} — Validator, check these first`);
  const unused = [...planned].filter(q => !refs.quran.includes(q));
  if (unused.length) notes.push(`the lesson lists Qur’an ${unused.join(', ')} but the draft doesn’t use it`);
  for (const t of ctx.avoid) if (` ${norm(all)} `.includes(` ${norm(t)} `)) notes.push(`uses “${t}”, which the glossary marks avoid`);
  const words = all.replace(PLACEHOLDER, '').split(/\s+/).filter(w => /\p{L}/u.test(w)).length;
  const minutes = Math.round((words / WORDS_PER_MINUTE) * 10) / 10;
  if (minutes < ctx.minutes * 0.75 || minutes > ctx.minutes * 1.25) notes.push(`about ${minutes} spoken minutes; the brief asks for ${ctx.minutes}`);
  if (!sections[sections.length - 1].text.includes('?')) notes.push('it doesn’t end with the lesson’s reflection question');
  const lessonId = str(j.lesson, 12);
  if (lessonId && lessonId !== lesson.id) notes.push(`the draft said it was lesson ${lessonId}; it was written for ${lesson.id}`);
  const script: Script = {
    lesson: lesson.id, title: str(j.title, 200) || lesson.title, sections, references: refs, words, minutes,
    notes_for_validator: str(j.notes_for_validator, 2000), notes_for_linguist: str(j.notes_for_linguist, 2000),
  };
  return { script, notes };
}
