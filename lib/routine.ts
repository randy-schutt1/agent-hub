// Pure helpers for routines (a roster assignment's repeatable job, e.g. Nura's daily job search):
// time zones, the search window, the next scheduled time, and the prompt each run gets.
// No I/O; tested in tests/routine.test.ts.

/** Wall-clock parts of an instant in a time zone. */
function parts(at: Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(at).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, s: +p.second };
}
/** The instant when the wall clock in `tz` shows this date and time. */
export function zonedTime(y: number, m: number, d: number, h: number, min: number, tz: string): Date {
  let guess = Date.UTC(y, m - 1, d, h, min);
  for (let i = 0; i < 3; i++) {
    const p = parts(new Date(guess), tz);
    const shown = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s);
    const want = Date.UTC(y, m - 1, d, h, min);
    if (shown === want) break;
    guess += want - shown;
  }
  return new Date(guess);
}
/** YYYY-MM-DD in `tz`. */
export function localDate(at: Date, tz: string) { const p = parts(at, tz); return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`; }
export function addDays(date: string, n: number) { const [y, m, d] = date.split('-').map(Number); const x = new Date(Date.UTC(y, m - 1, d + n)); return x.toISOString().slice(0, 10); }

export type Window = { from: string; to: string; basis: 'first' | 'since-last-success' };
/**
 * First successful run: back to midnight `lookbackDays` calendar days ago in `tz`.
 * Later runs: from the last successful search minus `overlapHours`. A failed run never moves
 * lastSuccessAt, so the next run covers what it missed.
 */
export function searchWindow(lastSuccessAt: string | undefined, now: Date, o: { tz: string; lookbackDays: number; overlapHours: number }): Window {
  if (lastSuccessAt && !Number.isNaN(Date.parse(lastSuccessAt))) {
    return { from: new Date(Date.parse(lastSuccessAt) - o.overlapHours * 3600e3).toISOString(), to: now.toISOString(), basis: 'since-last-success' };
  }
  const [y, m, d] = addDays(localDate(now, o.tz), -o.lookbackDays).split('-').map(Number);
  return { from: zonedTime(y, m, d, 0, 0, o.tz).toISOString(), to: now.toISOString(), basis: 'first' };
}

/** The next time the wall clock in `tz` reads `time` (HH:MM), strictly after `now`. */
export function nextRunAt(time: string, tz: string, now: Date): Date {
  const [h, min] = time.split(':').map(Number);
  const today = localDate(now, tz);
  for (const day of [today, addDays(today, 1), addDays(today, 2)]) {
    const [y, m, d] = day.split('-').map(Number);
    const at = zonedTime(y, m, d, h, min, tz);
    if (at.getTime() > now.getTime()) return at;
  }
  throw new Error('unreachable');
}

/** "Thu Dec 10, 8:00 AM EST" in `tz`. */
export function showTime(at: Date | string, tz: string) {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(at));
}

/** Errors that mean "this CLI is out of tokens or rate-limited", where trying the next CLI makes sense. */
export const isQuotaError = (msg: string | undefined) =>
  /usage limit|rate.?limit|quota|insufficient_quota|exceeded your|out of credits|credit balance|too many requests|\b429\b|limit reached|try again (later|in)|resource.?exhausted/i.test(msg || '');

/** Errors that mean "no network right now" (e.g. a Mac just woken from sleep): worth one retry a few minutes later. */
export const isNetworkError = (msg: string | undefined) =>
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|can.t reach the api|getaddrinfo|socket hang up|fetch failed|network (error|is unreachable)|stream disconnected/i.test(msg || '');

export type PromptInput = {
  agentName: string; brief: string; runLabel: string; trigger: 'manual' | 'schedule' | 'fallback' | 'dispatch';
  window: Window; tz: string; today: string; contextDir: string; files: { name: string; about: string }[];
  maxLeads: number; payTarget: number; payTargetHourly?: number;
};

/** The whole prompt for one run: the standing brief (loaded fresh every run), this run's inputs, and the output contract. */
export function routinePrompt(p: PromptInput) {
  const from = showTime(p.window.from, p.tz), to = showTime(p.window.to, p.tz);
  return `You are ${p.agentName}. This is an Agent Hub routine run (${p.runLabel}, ${p.trigger}). Your standing brief is below; it is loaded fresh for every run and is the source of truth.

<standing-brief>
${p.brief.trim()}
</standing-brief>

## This run
- Today (America/New_York): ${p.today}.
- Search window: ${from} → ${to} (${p.window.basis === 'first' ? `first successful run: ${p.window.from.slice(0, 10)} onward` : 'since the last successful search, with a 24-hour overlap'}). Postings dated before the window are out of scope.
- Read-only inputs, in ${p.contextDir}:
${p.files.map(f => `  - ${f.name}: ${f.about}`).join('\n')}
- You only find jobs and report them; another agent (the curator) decides what gets applied to. You cannot change anything: no file edits, no JobPilot writes, no applications, no contact with employers. Agent Hub saves your leads to JobPilot after you finish, create-only, as new "Saved" records (JobPilot's state before application prep). It checks duplicates again against live JobPilot and appends the record IDs to your report. If you could not read the JobPilot snapshot, say so; Agent Hub will hold the leads instead of saving them.
- Verify every opening on the employer's career site or official application portal (Greenhouse, Lever, Ashby, Workday and similar count). Job boards are for discovery only. Never use LinkedIn.

## Your answer
1. A short markdown report: counts (found, skipped with reasons, held with reasons), ranked leads with links, tools you used, and checks you could not complete.
2. Then, last, one fenced \`\`\`json block exactly in this shape (at most ${p.maxLeads} leads, best first; [] when none qualify):
\`\`\`
{"leads":[{"rank":1,"employer":"","title":"","reqId":"or null","url":"direct employer or ATS URL","postedDate":"YYYY-MM-DD or Undisclosed","dateFound":"${p.today}","location":"","workArrangement":"remote | hybrid | on-site","employmentType":"full-time | contract (length) | contract-to-hire (months to conversion)","basePay":"as posted (annual or hourly), or Undisclosed","baseMax":null,"totalComp":null,"benchmark":"label of the closest benchmark in your inputs","reasons":["specific reason 1","specific reason 2"],"gap":"biggest gap or open question","matchStrength":"strong | good | stretch","availabilityConfirmed":true,"verifiedAt":"ISO time you checked","verification":"what the employer page showed","changeNote":null}],
 "skipped":[{"employer":"","title":"","url":"","reason":""}],
 "held":[{"employer":"","title":"","url":"","reason":""}],
 "toolsUsed":[""],"checksNotCompleted":[""]}
\`\`\`
baseMax is the top of the posted base range (annual dollars, or the hourly rate for hourly pay) as a number, or null. Pay minimum: $${p.payTarget.toLocaleString('en-US')}/year base${p.payTargetHourly ? ` or $${p.payTargetHourly}/hour` : ''}; Agent Hub skips postings whose range tops out below it (Undisclosed pay is kept). Keep base pay and total compensation separate.`;
}
