// Pure checks for the Quranic Validator (kinds/dawah-validate.ts) and the human scholar gate.
// No model ever writes Qur'an or hadith wording from memory: code parses every [QURAN …] placeholder,
// resolves it against approved text (Saheeh International for English, imam-approved quran_ht for Kreyòl),
// splices the approved text in code, keeps unresolved references and all [HADITH …] placeholders intact and
// flagged, and refuses any Validator output that quotes Qur'an or hadith wording not supplied by code.
// Passing English validation moves a draft to "awaiting-scholar" — never past the human scholar gate.
// No I/O; tested in tests/dawah-validate.test.ts.

import { norm } from './scout';
import { QURAN, quotedSpans } from './dawah-research';

export type RefKind = 'quran' | 'hadith' | 'bible';
export type RefVerdict = 'ok' | 'misapplied' | 'needs-scholar' | 'remove';
export type Severity = 'blocking' | 'caution';
export type ValidationStatus = 'awaiting-scholar' | 'revise';
export type BackcheckStatus = 'ready-for-peer-review' | 'revise-creole' | 'needs-scholar';

export type ParsedQuranRef = { surah: number; start: number; end: number; keys: string[]; label: string };
export type ResolvedQuranRef = {
  raw: string; normalized: string | null; keys: string[];
  enText: string | null; arabicText: string | null;
  htApprovedText: string | null; htApprovedComplete: boolean;
  htStatuses?: Record<string, string>;
  unresolved: boolean; reason?: string;
};
export type RefCheck = { kind: RefKind; ref: string; status: RefVerdict; note: string };
export type UnresolvedRef = { kind: 'quran' | 'hadith'; ref: string; key: string; reason: string };
export type ValidationIssue = { section: string; quote: string; severity: Severity; issue: string; fix: string };

export type EnglishValidation = {
  mode: 'english'; verdict: 'pass' | 'revise'; status: ValidationStatus; summary: string;
  references: RefCheck[]; unresolved: UnresolvedRef[]; issues: ValidationIssue[]; for_scholar: string;
};
export type ScholarApproval = {
  approved: true; scholar: string; date: string; draft: string; validationRun: string;
  resolved_refs: Record<string, string>; removed_refs: string[]; creole_overrides: Record<string, string>; notes: string;
};
export type Backcheck = {
  mode: 'back-check'; verdict: 'pass' | 'revise-creole' | 'needs-scholar'; status: BackcheckStatus; summary: string;
  faithfulness: { meaning_preserved: boolean; scripture_accurate: boolean; no_doctrinal_drift: boolean };
  issues: ValidationIssue[]; missing_creole_quran: string[]; for_peer_reviewer: string;
};

const MAX_SPAN = 50;
const str = (v: unknown, n = 1000) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const SAYS = /(allah|god|the (holy )?qur.?an|the prophet|muhammad)[^.!?\n]{0,40}\b(says|said|tells us|declares)\b[^.!?\n]{0,10}["“«]/i;
const QURAN_PLACEHOLDER = /\[QURAN\s+([^\]]+)\]/gi;

export const refKey = (kind: 'quran' | 'hadith', ref: string) => `${kind}:${ref.trim()}`;

/** Parse "112:1-4", "Qur'an 2:255", "Surah 19:30–34" → surah + ayah keys. */
export function parseQuranRef(raw: string): ParsedQuranRef | null {
  const cleaned = raw.trim().replace(/^(qur.?an|koran|kouran|surah?|sura)\s+/i, '').trim();
  const m = /^(\d{1,3})\s*:\s*(\d{1,3})(?:\s*[-–—]\s*(\d{1,3}))?$/.exec(cleaned);
  if (!m) return null;
  const surah = Number(m[1]), start = Number(m[2]), end = m[3] ? Number(m[3]) : start;
  if (surah < 1 || surah > 114 || start < 1 || end < start || end - start + 1 > MAX_SPAN) return null;
  const keys: string[] = [];
  for (let a = start; a <= end; a++) keys.push(`${surah}:${a}`);
  return { surah, start, end, keys, label: start === end ? `${surah}:${start}` : `${surah}:${start}-${end}` };
}

/** Resolve one [QURAN …] placeholder against code-loaded Saheeh International English + optional Arabic & imam-approved Kreyòl. */
export function resolveQuranRef(
  raw: string,
  enMap: Record<string, string>,
  htApproved: Record<string, string> = {},
  arabicMap: Record<string, string> = {},
  htStatuses: Record<string, string> = {},
): ResolvedQuranRef {
  const parsed = parseQuranRef(raw);
  if (!parsed) return { raw, normalized: null, keys: [], enText: null, arabicText: null, htApprovedText: null, htApprovedComplete: false, unresolved: true, reason: `could not parse Qur’an reference “${raw}”` };
  const missingEn = parsed.keys.filter(k => !enMap[k]?.trim());
  if (missingEn.length) return { raw, normalized: parsed.label, keys: parsed.keys, enText: null, arabicText: null, htApprovedText: null, htApprovedComplete: false, unresolved: true, reason: `ayah ${missingEn.join(', ')} not found in Saheeh International source` };
  const enText = parsed.keys.map(k => enMap[k].trim()).join(' ');
  const hasArabic = parsed.keys.every(k => !!arabicMap[k]?.trim());
  const arabicText = hasArabic ? parsed.keys.map(k => arabicMap[k].trim()).join(' ') : null;
  const htApprovedComplete = parsed.keys.every(k => !!htApproved[k]?.trim());
  const htApprovedText = htApprovedComplete ? parsed.keys.map(k => htApproved[k].trim()).join(' ') : null;
  const statuses: Record<string, string> = {};
  for (const k of parsed.keys) if (htStatuses[k]) statuses[k] = htStatuses[k];
  return { raw, normalized: parsed.label, keys: parsed.keys, enText, arabicText, htApprovedText, htApprovedComplete, htStatuses: Object.keys(statuses).length ? statuses : undefined, unresolved: false };
}

/** Replace resolved [QURAN …] placeholders in code with exact Saheeh International text; leave unresolved/hadith/bible placeholders untouched. */
export function spliceEnglishQuran(sections: { name: string; text: string }[], resolved: Map<string, ResolvedQuranRef>, skipRaw = new Set<string>()) {
  return sections.map(s => ({
    name: s.name,
    text: s.text.replace(QURAN_PLACEHOLDER, (full, inner: string) => {
      const raw = inner.trim();
      if (skipRaw.has(raw)) return full;
      const r = resolved.get(raw);
      if (!r || r.unresolved || !r.enText || !r.normalized) return full;
      return `“${r.enText}” (Qur’an ${r.normalized}, Saheeh International)`;
    }),
  }));
}

/** True when `text` puts ≥6 words of Qur'an/hadith wording in quotes that do NOT appear inside the code-supplied `allowedTexts`. */
export function hasUnapprovedScriptureQuote(text: string, allowedTexts: string[]): string | null {
  const allowed = allowedTexts.map(t => ` ${norm(t)} `).filter(t => t.trim().length > 0);
  for (const para of text.split(/\n+/)) {
    const spans = quotedSpans(para);
    const mentions = QURAN.test(para) || SAYS.test(para);
    if (!mentions) continue;
    for (const q of spans) {
      const nq = norm(q);
      if (!nq) continue;
      if (!allowed.some(a => a.includes(` ${nq} `))) return q;
    }
    if (!spans.length && SAYS.test(para)) {
      // e.g. short quote right after "Allah says" or "the Prophet said"
      const m = /["“«]([^"”»]{8,})["”»]/.exec(para);
      if (m) {
        const nq = norm(m[1]);
        if (nq && !allowed.some(a => a.includes(` ${nq} `))) return m[1];
      }
    }
  }
  return null;
}

function checkIssues(raw: unknown, sections: { name: string; text: string }[], notes: string[]): ValidationIssue[] {
  const findSection = (name: unknown) => {
    const n = norm(str(name, 120));
    return n ? sections.find(s => norm(s.name) === n) ?? null : null;
  };
  const out: ValidationIssue[] = [];
  for (const item of (Array.isArray(raw) ? raw as Record<string, unknown>[] : []).slice(0, 20)) {
    const issue = str(item?.issue, 1000);
    if (!issue) continue;
    const s = findSection(item?.section);
    if (!s) { notes.push(`an issue for “${str(item?.section, 120) || '(no section)'}” was dropped: no such section`); continue; }
    let quote = str(item?.quote, 600);
    if (quote && !` ${norm(s.text)} `.includes(` ${norm(quote)} `)) {
      notes.push(`the quote for “${s.name}” isn’t in that section; kept the issue without it`);
      quote = '';
    }
    const sev = str(item?.severity, 20).toLowerCase() === 'blocking' ? 'blocking' : 'caution';
    out.push({ section: s.name, quote, severity: sev, issue, fix: str(item?.fix, 1000) });
  }
  return out;
}

const VALID_REF_VERDICTS: readonly RefVerdict[] = ['ok', 'misapplied', 'needs-scholar', 'remove'];

/** Check the Quranic Validator's English pass against the draft and code-fetched approved text. */
export function checkEnglishValidation(
  json: unknown,
  ctx: { sections: { name: string; text: string }[]; refs: { quran: string[]; hadith: string[]; bible: string[] }; resolvedQuran: ResolvedQuranRef[] },
) {
  const j = (json ?? {}) as Record<string, unknown>;
  const notes: string[] = [];
  const asked = str(j.verdict, 20).toLowerCase();
  if (asked !== 'pass' && asked !== 'revise') return { fail: `the verdict was “${asked || '(none)'}”; it must be pass or revise` };

  const allowedTexts = ctx.resolvedQuran.flatMap(r => [r.enText ?? '', r.arabicText ?? '', r.htApprovedText ?? '']).filter(Boolean);
  const proseToScan = [
    str(j.summary, 1500),
    str(j.for_scholar, 2000),
    ...(Array.isArray(j.references) ? (j.references as Record<string, unknown>[]).map(r => str(r?.note, 800)) : []),
    ...(Array.isArray(j.issues) ? (j.issues as Record<string, unknown>[]).flatMap(i => [str(i?.issue, 1000), str(i?.fix, 1000)]) : []),
  ].join('\n');
  const badQuote = hasUnapprovedScriptureQuote(proseToScan, allowedTexts);
  if (badQuote) return { fail: `Validator quoted Qur’an or hadith wording not in the code-supplied source (“${badQuote.slice(0, 100)}…”)` };

  const resolvedMap = new Map(ctx.resolvedQuran.map(r => [r.raw, r]));
  const rawRefs = Array.isArray(j.references) ? j.references as Record<string, unknown>[] : [];
  const findGiven = (kind: RefKind, ref: string) => rawRefs.find(x =>
    str(x?.kind, 20).toLowerCase() === kind && (norm(str(x?.ref, 120)) === norm(ref) || (kind === 'quran' && parseQuranRef(str(x?.ref, 120))?.label === parseQuranRef(ref)?.label)));

  const references: RefCheck[] = [];
  const unresolved: UnresolvedRef[] = [];

  for (const ref of ctx.refs.quran) {
    const res = resolvedMap.get(ref);
    const given = findGiven('quran', ref);
    let status: RefVerdict = given && VALID_REF_VERDICTS.includes(str(given.status, 30).toLowerCase() as RefVerdict)
      ? str(given.status, 30).toLowerCase() as RefVerdict
      : 'needs-scholar';
    let note = given ? str(given.note, 800) : '';
    if (!given) { notes.push(`Qur’an ${ref} wasn’t listed in references; marked needs-scholar`); note = 'Not evaluated by Validator; requires scholar check.'; }
    if (!res || res.unresolved) {
      if (status === 'ok') { status = 'needs-scholar'; notes.push(`Qur’an ${ref}: not found in approved English source; forced to needs-scholar and placeholder kept`); }
      unresolved.push({ kind: 'quran', ref, key: refKey('quran', ref), reason: res?.reason || 'not found in approved English source' });
    }
    references.push({ kind: 'quran', ref, status, note });
  }
  for (const ref of ctx.refs.hadith) {
    const given = findGiven('hadith', ref);
    let status: RefVerdict = given && VALID_REF_VERDICTS.includes(str(given.status, 30).toLowerCase() as RefVerdict)
      ? str(given.status, 30).toLowerCase() as RefVerdict
      : 'needs-scholar';
    let note = given ? str(given.note, 800) : '';
    if (!given) { notes.push(`Hadith “${ref}” wasn’t listed in references; marked needs-scholar`); note = 'Not evaluated by Validator; requires scholar verification.'; }
    if (status === 'ok') { status = 'needs-scholar'; notes.push(`Hadith “${ref}”: no local approved hadith source; kept placeholder and marked needs-scholar`); }
    unresolved.push({ kind: 'hadith', ref, key: refKey('hadith', ref), reason: 'no local approved hadith source; human scholar must verify and supply approved text or remove' });
    references.push({ kind: 'hadith', ref, status, note });
  }
  for (const ref of ctx.refs.bible) {
    const given = findGiven('bible', ref);
    const status: RefVerdict = given && VALID_REF_VERDICTS.includes(str(given.status, 30).toLowerCase() as RefVerdict)
      ? str(given.status, 30).toLowerCase() as RefVerdict
      : 'ok';
    references.push({ kind: 'bible', ref, status, note: given ? str(given.note, 800) : 'Placeholder kept for audience translation.' });
  }

  const issues = checkIssues(j.issues, ctx.sections, notes);
  const hasBlocking = issues.some(i => i.severity === 'blocking');
  const badRefs = references.filter(r => r.status === 'misapplied' || r.status === 'remove');

  let verdict: 'pass' | 'revise' = asked;
  if (verdict === 'pass' && (hasBlocking || badRefs.length)) {
    verdict = 'revise';
    notes.push(`pass → revise: ${[...(hasBlocking ? ['blocking accuracy issue(s)'] : []), ...(badRefs.length ? [`${badRefs.map(r => `${r.kind} ${r.ref} (${r.status})`).join(', ')}`] : [])].join('; ')}`);
  }
  if (verdict === 'revise' && !hasBlocking && !badRefs.length && !issues.length) {
    return { fail: 'the verdict was revise, but no blocking issue or misapplied reference was listed' };
  }

  const status: ValidationStatus = verdict === 'pass' ? 'awaiting-scholar' : 'revise';
  const validation: EnglishValidation = {
    mode: 'english', verdict, status, summary: str(j.summary, 1500),
    references, unresolved, issues, for_scholar: str(j.for_scholar, 2000),
  };
  const skipRaw = new Set(badRefs.filter(r => r.kind === 'quran').map(r => r.ref));
  const validatedSections = status === 'awaiting-scholar' ? spliceEnglishQuran(ctx.sections, resolvedMap, skipRaw) : null;
  return { validation, validatedSections, notes };
}

/** Verify the human scholar's sign-off file (<draft>.scholar.json). No agent can pass this gate on its own. */
export function checkScholarApproval(
  raw: unknown,
  ctx: { draftBase: string; validationRun: string; validationStatus: ValidationStatus; unresolved: UnresolvedRef[] },
): { ok: true; approval: ScholarApproval } | { ok: false; reasons: string[] } {
  const reasons: string[] = [];
  if (ctx.validationStatus !== 'awaiting-scholar') reasons.push(`validation status is “${ctx.validationStatus}”, not awaiting-scholar`);
  if (!raw || typeof raw !== 'object') return { ok: false, reasons: [...reasons, 'no human scholar sign-off (.scholar.json) yet'] };
  const j = raw as Record<string, unknown>;
  if (j.approved !== true) reasons.push('approved must be true');
  const scholar = str(j.scholar, 120);
  if (!scholar) reasons.push('scholar name is missing');
  const date = str(j.date, 20);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) reasons.push('date must be YYYY-MM-DD');
  const draft = str(j.draft, 200);
  if (draft !== ctx.draftBase) reasons.push(`draft mismatch (signed “${draft || '(none)'}”, current is “${ctx.draftBase}”)`);
  const validationRun = str(j.validationRun, 60);
  if (validationRun !== ctx.validationRun) reasons.push(`validationRun mismatch (signed “${validationRun || '(none)'}”, current is “${ctx.validationRun}”)`);

  const resolved_refs: Record<string, string> = {};
  if (j.resolved_refs && typeof j.resolved_refs === 'object') {
    for (const [k, v] of Object.entries(j.resolved_refs as Record<string, unknown>)) {
      const val = str(v, 4000);
      if (val) resolved_refs[k.trim()] = val;
    }
  }
  const removed_refs = Array.isArray(j.removed_refs) ? j.removed_refs.map(x => str(x, 200)).filter(Boolean) : [];
  const creole_overrides: Record<string, string> = {};
  if (j.creole_overrides && typeof j.creole_overrides === 'object') {
    for (const [k, v] of Object.entries(j.creole_overrides as Record<string, unknown>)) {
      const val = str(v, 4000);
      if (val) creole_overrides[k.trim()] = val;
    }
  }
  for (const u of ctx.unresolved) {
    const handled = !!resolved_refs[u.key] || !!resolved_refs[u.ref] || removed_refs.includes(u.key) || removed_refs.includes(u.ref);
    if (!handled) reasons.push(`unresolved ${u.kind} reference “${u.ref}” must be supplied in resolved_refs or listed in removed_refs`);
  }
  if (reasons.length) return { ok: false, reasons };
  return { ok: true, approval: { approved: true, scholar, date, draft, validationRun, resolved_refs, removed_refs, creole_overrides, notes: str(j.notes, 2000) } };
}

/** Check the Quranic Validator's Kreyòl back-check against the scholar-approved English and imam-approved quran_ht text. */
export function checkBackCheck(
  json: unknown,
  ctx: { sections: { name: string; text: string }[]; resolvedQuran: ResolvedQuranRef[]; scholarCreoleOverrides?: Record<string, string> },
) {
  const j = (json ?? {}) as Record<string, unknown>;
  const notes: string[] = [];
  const asked = str(j.verdict, 30).toLowerCase();
  if (asked !== 'pass' && asked !== 'revise-creole' && asked !== 'needs-scholar') {
    return { fail: `the verdict was “${asked || '(none)'}”; it must be pass, revise-creole or needs-scholar` };
  }

  const overrides = ctx.scholarCreoleOverrides ?? {};
  const allowedTexts = [
    ...ctx.resolvedQuran.flatMap(r => [r.enText ?? '', r.arabicText ?? '', r.htApprovedText ?? '']),
    ...Object.values(overrides),
  ].filter(Boolean);
  const proseToScan = [
    str(j.summary, 1500),
    str(j.for_peer_reviewer, 2000),
    ...(Array.isArray(j.issues) ? (j.issues as Record<string, unknown>[]).flatMap(i => [str(i?.issue, 1000), str(i?.fix, 1000)]) : []),
  ].join('\n');
  const badQuote = hasUnapprovedScriptureQuote(proseToScan, allowedTexts);
  if (badQuote) return { fail: `Validator quoted Qur’an or hadith wording not in the approved source (“${badQuote.slice(0, 100)}…”)` };

  const f = (j.faithfulness ?? {}) as Record<string, unknown>;
  const faithfulness = {
    meaning_preserved: f.meaning_preserved === true,
    scripture_accurate: f.scripture_accurate === true,
    no_doctrinal_drift: f.no_doctrinal_drift === true,
  };
  const issues = checkIssues(j.issues, ctx.sections, notes);

  const allCreoleNorm = ` ${norm(ctx.sections.map(s => s.text).join(' '))} `;
  const allCreoleRaw = ctx.sections.map(s => s.text).join('\n');
  const missingCreoleQuran: string[] = [];
  let creoleScriptureMismatch = false;

  for (const r of ctx.resolvedQuran) {
    const label = r.normalized || r.raw;
    const expected = (r.htApprovedComplete && r.htApprovedText) ? r.htApprovedText : (overrides[r.raw] || overrides[label] || overrides[refKey('quran', r.raw)] || null);
    if (expected) {
      if (!allCreoleNorm.includes(` ${norm(expected)} `)) {
        creoleScriptureMismatch = true;
        const msg = `Qur’an ${label}: Kreyòl script does not match the imam/scholar-approved Kreyòl wording verbatim`;
        notes.push(msg);
        issues.push({ section: ctx.sections[0]?.name || '', quote: '', severity: 'blocking', issue: msg, fix: `Use the exact approved Kreyòl text for Qur’an ${label}.` });
      }
    } else {
      missingCreoleQuran.push(label);
      const placeholderRe = new RegExp(`\\[QURAN\\s+${r.raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`, 'i');
      const altRe = new RegExp(`\\[QURAN\\s+${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`, 'i');
      if (!placeholderRe.test(allCreoleRaw) && !altRe.test(allCreoleRaw)) {
        creoleScriptureMismatch = true;
        const msg = `Qur’an ${label} has no imam-approved Kreyòl text yet, but its [QURAN ${label}] placeholder is missing (do not translate Qur’an ayahs without imam approval)`;
        notes.push(msg);
        issues.push({ section: ctx.sections[0]?.name || '', quote: '', severity: 'blocking', issue: msg, fix: `Restore [QURAN ${label}] until imam-approved Kreyòl text exists.` });
      } else {
        notes.push(`Qur’an ${label}: no imam-approved Kreyòl in quran_ht yet; placeholder kept for human scholar`);
      }
    }
  }
  if (creoleScriptureMismatch && faithfulness.scripture_accurate) {
    faithfulness.scripture_accurate = false;
    notes.push('scripture_accurate → false: Kreyòl Qur’an text did not match approved source');
  }

  const hasBlocking = issues.some(i => i.severity === 'blocking');
  const faithFailed = !faithfulness.meaning_preserved || !faithfulness.scripture_accurate || !faithfulness.no_doctrinal_drift;

  let verdict: 'pass' | 'revise-creole' | 'needs-scholar' = asked;
  if (verdict === 'pass' && (hasBlocking || faithFailed)) {
    verdict = 'revise-creole';
    notes.push('pass → revise-creole: blocking issue or faithfulness check failed');
  } else if (verdict === 'pass' && missingCreoleQuran.length) {
    verdict = 'needs-scholar';
    notes.push(`pass → needs-scholar: imam-approved Kreyòl missing for Qur’an ${missingCreoleQuran.join(', ')}`);
  }
  if (verdict === 'revise-creole' && !hasBlocking && !faithFailed && !issues.length) {
    return { fail: 'the verdict was revise-creole, but no issue or failed faithfulness check was listed' };
  }

  const status: BackcheckStatus = verdict === 'pass' ? 'ready-for-peer-review' : verdict;
  const backcheck: Backcheck = {
    mode: 'back-check', verdict, status, summary: str(j.summary, 1500),
    faithfulness, issues, missing_creole_quran: missingCreoleQuran, for_peer_reviewer: str(j.for_peer_reviewer, 2000),
  };
  return { backcheck, notes };
}
