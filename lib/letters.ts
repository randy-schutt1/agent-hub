// Kitab's cover letters (Randy, 2026-12-17): read the posting, read the résumé, write the letter, and keep it
// semi-professional. Code checks every letter before it is saved; a letter that fails is refused with a reason.

const str = (v: unknown, max = 8000) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, max) : '');
const arr = (v: unknown) => (Array.isArray(v) ? v : []);

export const MIN_WORDS = 200;
export const MAX_WORDS = 360;
export const words = (t: string) => t.split(/\s+/).filter(Boolean).length;

// Phrases Randy's approved letters never use.
const CLICHES = /\b(i am (so |very |truly )?(excited|thrilled|delighted)|passionate about|perfect fit|dream job|rockstar|ninja|synerg|leverage my|results-driven|team player|go-getter|think outside the box|hit the ground running)\b/i;
const SIGNATURE = /\n\s*(sincerely|best regards|kind regards|regards|respectfully|best|thank you)[,.]?\s*(\n[^\n]{0,60})?\s*$/i;

/** Why a letter can't be saved, or null. */
export function letterProblem(text: string, o: { company: string; title: string }): string | null {
  const t = str(text);
  const n = words(t);
  if (n < MIN_WORDS) return `Only ${n} words; Randy's letters run ${MIN_WORDS} to ${MAX_WORDS}.`;
  if (n > MAX_WORDS) return `${n} words; Randy's letters run ${MIN_WORDS} to ${MAX_WORDS}.`;
  if (!/^dear\b/i.test(t)) return 'Does not open with a greeting ("Dear Hiring Team,").';
  const co = o.company.replace(/\b(inc|llc|ltd|corp|corporation|company|co|plc)\b\.?/gi, '').replace(/[,.]/g, ' ').trim().split(/\s+/)[0] ?? '';
  if (co.length >= 3 && !t.toLowerCase().includes(co.toLowerCase())) return `Never names the company (${o.company}).`;
  const c = t.match(CLICHES);
  if (c) return `Uses a cliché Randy avoids ("${c[0]}").`;
  if (/^\s*[-•*]\s/m.test(t)) return 'Has bullet points; letters are plain paragraphs.';
  if (/[—–]/.test(t)) return 'Uses long dashes; use commas or periods.';
  if (/\[[^\]]{2,40}\]|\bTODO\b|lorem ipsum/i.test(t)) return 'Has a placeholder.';
  return null;
}

/** The letter without a sign-off or name: JobPilot adds "Sincerely, Randy Schutt" itself. */
export const cleanLetter = (t: string) => str(t).replace(/\n{3,}/g, '\n\n').replace(SIGNATURE, '').trim();

export type LetterOut = { applicationId: string; letter: string };
/** The agent's answer: only letters for jobs on the list, one per job, each one checked. */
export function checkLetters(json: unknown, o: { jobs: Map<string, { company: string; title: string }>; max: number }) {
  const ok: (LetterOut & { words: number })[] = [], refused: { applicationId: string; reason: string }[] = [];
  const seen = new Set<string>();
  for (const x of arr((json as { letters?: unknown })?.letters)) {
    const id = str((x as Record<string, unknown>)?.applicationId, 80);
    if (!id) { refused.push({ applicationId: '(none)', reason: 'No applicationId.' }); continue; }
    if (seen.has(id)) continue;
    seen.add(id);
    const job = o.jobs.get(id);
    if (!job) { refused.push({ applicationId: id, reason: 'Not a job on this run’s list.' }); continue; }
    if (ok.length >= o.max) { refused.push({ applicationId: id, reason: `Over the limit of ${o.max} letters.` }); continue; }
    const letter = cleanLetter(str((x as Record<string, unknown>)?.letter));
    const why = letterProblem(letter, job);
    if (why) { refused.push({ applicationId: id, reason: why }); continue; }
    ok.push({ applicationId: id, letter, words: words(letter) });
  }
  return { ok, refused };
}
