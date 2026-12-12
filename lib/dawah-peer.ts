// Pure checks for the Peer Reviewer (kinds/dawah-peer.ts).
// Final review of the back-checked Kreyòl lesson before it is ready to publish into lessons/.
// Enforces the 6-item checklist in code (closing ?, glossary avoid terms, no leftover [QURAN …]
// placeholders), refuses Qur'an/hadith wording quoted from memory, checks every requested change
// against real Kreyòl section headings and quotes, and escalates to needs-owner once revisions
// reach maxRevisions. No I/O; tested in tests/dawah-peer.test.ts.

import { norm } from './scout';
import { hasUnapprovedScriptureQuote } from './dawah-validate';

export const PEER_ITEMS = ['natural_kreyol', 'pastoral_tone', 'audience_fit', 'glossary_ok', 'spoken_flow', 'scripture_untouched'] as const;
export type PeerItem = typeof PEER_ITEMS[number];

const ASK: Record<PeerItem, string> = {
  natural_kreyol: 'Make the Kreyòl sound natural and spoken (1979 IPN orthography, no English/French calques).',
  pastoral_tone: 'Keep the tone warm, gentle, and respectful — no mockery or pressure to convert.',
  audience_fit: 'Speak from the Haitian Pentecostal/charismatic world without triggering avoidable defensiveness.',
  glossary_ok: 'Remove any term the team glossary marks avoid and handle use-with-care terms cleanly.',
  spoken_flow: 'Keep sentences short and rhythmic for the ear, ending with the closing reflection question (?).',
  scripture_untouched: 'Keep all approved scripture text intact with zero leftover [QURAN …] placeholders.',
};

export type PeerStatus = 'ready-to-publish' | 'peer-revise-creole' | 'needs-owner';
export type PeerChange = { section: string; quote: string; ask: string };
export type PeerReview = {
  verdict: 'approve' | 'revise-creole'; status: PeerStatus; summary: string;
  checklist: Record<PeerItem, boolean>; changes: PeerChange[]; publish_notes: string;
};

const str = (v: unknown, n = 1500) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const QURAN_PLACEHOLDER = /\[QURAN\s+[^\]]+\]/i;

export function checkPeerReview(
  json: unknown,
  ctx: {
    sections: { name: string; text: string }[];
    avoidTerms: string[];
    allowedScriptureTexts: string[];
    creoleRevision: number;
    maxRevisions: number;
  },
) {
  const j = (json ?? {}) as Record<string, unknown>;
  const notes: string[] = [];
  const asked = str(j.verdict, 30).toLowerCase();
  if (asked !== 'approve' && asked !== 'revise-creole') {
    return { fail: `the verdict was “${asked || '(none)'}”; it must be approve or revise-creole` };
  }

  // Refuse Qur'an or hadith wording quoted from memory in the peer review prose
  const proseToScan = [
    str(j.summary, 1500),
    str(j.publish_notes, 1500),
    ...(Array.isArray(j.changes) ? (j.changes as Record<string, unknown>[]).map(c => str(c?.ask, 1000)) : []),
  ].join('\n');
  const badQuote = hasUnapprovedScriptureQuote(proseToScan, ctx.allowedScriptureTexts);
  if (badQuote) return { fail: `Peer Reviewer quoted Qur’an or hadith wording not in the approved lesson text (“${badQuote.slice(0, 100)}…”)` };

  const given = (j.checklist ?? {}) as Record<string, unknown>;
  const checklist = Object.fromEntries(PEER_ITEMS.map(k => [k, given[k] === true])) as Record<PeerItem, boolean>;

  const allText = ctx.sections.map(s => s.text).join('\n\n');
  const last = ctx.sections[ctx.sections.length - 1];
  if (checklist.spoken_flow && !last?.text.includes('?')) {
    checklist.spoken_flow = false;
    notes.push('spoken_flow → false: the last Kreyòl section asks no reflection question');
  }
  const hitAvoid = ctx.avoidTerms.filter(t => norm(t) && ` ${norm(allText)} `.includes(` ${norm(t)} `));
  if (hitAvoid.length && checklist.glossary_ok) {
    checklist.glossary_ok = false;
    notes.push(`glossary_ok → false: Kreyòl draft uses glossary avoid term(s): ${hitAvoid.join(', ')}`);
  }
  if (QURAN_PLACEHOLDER.test(allText) && checklist.scripture_untouched) {
    checklist.scripture_untouched = false;
    notes.push('scripture_untouched → false: an unresolved [QURAN …] placeholder is still in the Kreyòl text');
  }

  const findSection = (name: unknown) => {
    const n = norm(str(name, 140));
    return n ? ctx.sections.find(s => norm(s.name) === n) ?? null : null;
  };
  const changes: PeerChange[] = [];
  for (const c of (Array.isArray(j.changes) ? j.changes as Record<string, unknown>[] : []).slice(0, 15)) {
    const ask = str(c?.ask, 1000);
    if (!ask) continue;
    const s = findSection(c?.section);
    if (!s) { notes.push(`a change for “${str(c?.section, 140) || '(no section)'}” was dropped: no such Kreyòl section`); continue; }
    let quote = str(c?.quote, 600);
    if (quote && !` ${norm(s.text)} `.includes(` ${norm(quote)} `)) {
      notes.push(`the quote for “${s.name}” isn’t in that section; kept the change without it`);
      quote = '';
    }
    changes.push({ section: s.name, quote, ask });
  }

  const unmet = PEER_ITEMS.filter(k => !checklist[k]);
  let verdict: 'approve' | 'revise-creole' = asked;
  if (verdict === 'approve' && unmet.length) {
    verdict = 'revise-creole';
    notes.push(`approve → revise-creole: ${unmet.map(k => `${k} not met`).join(', ')}`);
  }
  if (verdict === 'revise-creole') {
    for (const k of unmet) if (!changes.some(c => c.ask === ASK[k])) changes.push({ section: '', quote: '', ask: ASK[k] });
    if (!changes.length) return { fail: 'the verdict was revise-creole, but no change names a real Kreyòl section and every checklist item was met' };
  }

  const status: PeerStatus = verdict === 'approve' ? 'ready-to-publish' : ctx.creoleRevision >= ctx.maxRevisions ? 'needs-owner' : 'peer-revise-creole';
  if (status === 'needs-owner') notes.push(`still not approved after ${ctx.creoleRevision} Kreyòl revision${ctx.creoleRevision === 1 ? '' : 's'}: goes to the owner`);

  const review: PeerReview = {
    verdict, status, summary: str(j.summary, 1500), checklist,
    changes: verdict === 'approve' ? changes.filter(c => c.section) : changes,
    publish_notes: str(j.publish_notes, 1500),
  };
  return { review, notes };
}
