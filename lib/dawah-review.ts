// Pure checks for the Strategy Manager's draft review (kinds/dawah-strategy-lead.ts). His verdict must agree with
// what he found: a draft he marks "ready" with a checklist item not met, or a path step no section carries, goes
// back for revision. A change he asks for must name a real section, and its quote must be in the draft. After
// `maxRevisions` revisions a draft that still isn't ready goes to the owner. No I/O; tested in tests/dawah-review.test.ts.

import { norm } from './scout';
import type { Lesson } from './dawah-strategy';

export const REVIEW_ITEMS = ['bridge', 'path', 'reflection', 'scope', 'tone', 'scripture'] as const;
type Item = typeof REVIEW_ITEMS[number];
const ASK: Record<Item, string> = {
  bridge: 'Open from the lesson’s bridge, in the listener’s own world.',
  path: 'Carry every step of the lesson’s path, in order.',
  reflection: 'End with the lesson’s reflection, as a question to take home.',
  scope: 'Stay inside the Meccan Master Plan: no rulings, no call to convert, no doctrine the lesson didn’t plan.',
  tone: 'Keep the tone warm and respectful of the listener’s love for God: no mockery, no pressure.',
  scripture: 'Scripture as placeholders only, never its wording.',
};

export type ReviewStatus = 'ready-for-validation' | 'revise' | 'needs-owner';
export type Change = { section: string; quote: string; ask: string };
export type Review = {
  verdict: 'ready' | 'revise'; status: ReviewStatus; summary: string; checklist: Record<Item, boolean>;
  path: { step: number; text: string; section: string | null }[]; changes: Change[]; for_validator: string;
};

const str = (v: unknown, n = 800) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

/** `revision`: how many times this lesson was redrafted before this draft (0 = first draft). */
export function checkReview(json: unknown, ctx: { lesson: Lesson; sections: { name: string; text: string }[]; revision: number; maxRevisions: number }) {
  const j = (json ?? {}) as Record<string, unknown>;
  const notes: string[] = [];
  const asked = str(j.verdict, 20).toLowerCase();
  if (asked !== 'ready' && asked !== 'revise') return { fail: `the verdict was “${asked || '(none)'}”; it must be ready or revise` };
  let verdict: 'ready' | 'revise' = asked;
  const section = (name: unknown) => {
    const n = norm(str(name, 120));
    return n ? ctx.sections.find(s => norm(s.name) === n) ?? null : null;
  };

  const given = (j.checklist ?? {}) as Record<string, unknown>;
  const checklist = Object.fromEntries(REVIEW_ITEMS.map(k => [k, given[k] === true])) as Record<Item, boolean>;
  const last = ctx.sections[ctx.sections.length - 1];
  if (checklist.reflection && !last?.text.includes('?')) { checklist.reflection = false; notes.push('reflection → not met: the last section asks no question'); }

  const mapped = Array.isArray(j.path) ? j.path as Record<string, unknown>[] : [];
  const path = ctx.lesson.path.map((text, i) => {
    const m = mapped.find(x => Number(x?.step) === i + 1);
    const s = m ? section(m.section) : null;
    if (m && str(m.section, 120) && !s) notes.push(`step ${i + 1}: no section is called “${str(m.section, 120)}”`);
    return { step: i + 1, text, section: s?.name ?? null };
  });
  const missing = path.filter(p => !p.section);
  if (missing.length && checklist.path) { checklist.path = false; notes.push(`path → not met: no section carries step ${missing.map(p => p.step).join(', ')}`); }

  const changes: Change[] = [];
  for (const c of (Array.isArray(j.changes) ? j.changes as Record<string, unknown>[] : []).slice(0, 12)) {
    const ask = str(c?.ask, 1000);
    const s = section(c?.section);
    if (!ask) continue;
    if (!s) { notes.push(`a change for “${str(c?.section, 120) || '(no section)'}” was dropped: no such section`); continue; }
    let quote = str(c.quote, 600);
    if (quote && !` ${norm(s.text)} `.includes(` ${norm(quote)} `)) { notes.push(`the quote for “${s.name}” isn’t in that section; kept the change without it`); quote = ''; }
    changes.push({ section: s.name, quote, ask });
  }

  const unmet = REVIEW_ITEMS.filter(k => !checklist[k]);
  if (verdict === 'ready' && (unmet.length || missing.length)) {
    verdict = 'revise';
    notes.push(`ready → revise: ${[...unmet.map(k => `${k} not met`), ...(missing.length && !unmet.includes('path') ? [`step ${missing.map(p => p.step).join(', ')} not carried`] : [])].join(', ')}`);
  }
  if (verdict === 'revise') {
    // what he found but didn't turn into a change still goes back to the Scriptwriter
    for (const k of unmet) if (!changes.some(c => c.ask === ASK[k])) changes.push({ section: '', quote: '', ask: ASK[k] });
    for (const p of missing) changes.push({ section: '', quote: '', ask: `Add step ${p.step} of the path: ${p.text}` });
    if (!changes.length) return { fail: 'the verdict was revise, but no change names a real section and every checklist item was met' };
  }
  const status: ReviewStatus = verdict === 'ready' ? 'ready-for-validation' : ctx.revision >= ctx.maxRevisions ? 'needs-owner' : 'revise';
  if (status === 'needs-owner') notes.push(`still not ready after ${ctx.revision} revision${ctx.revision === 1 ? '' : 's'}: goes to the owner`);
  const review: Review = { verdict, status, summary: str(j.summary, 1500), checklist, path, changes: verdict === 'ready' ? changes.filter(c => c.section) : changes, for_validator: str(j.for_validator, 1500) };
  return { review, notes };
}
