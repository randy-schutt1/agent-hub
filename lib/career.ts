// Pure checks for the career team's answers (curator picks, applier go/drop list, outreach drafts).
// The agent proposes; these decide what Agent Hub acts on. No I/O; tested in tests/career.test.ts.

const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const arr = (v: unknown) => (Array.isArray(v) ? v : []);

export type Pick = { applicationId: string; rank: number; reason: string; resumeAngle?: string };
/**
 * Basira's picks: ids must be in today's Saved backlog and never shortlisted before; at most `max`,
 * best rank first. Everything else is refused with a reason.
 */
export function checkPicks(json: unknown, o: { backlog: Set<string>; taken: Set<string>; max: number }) {
  const picks: Pick[] = [], refused: { applicationId: string; reason: string }[] = [];
  const raw = arr((json as { picks?: unknown })?.picks).map((p, i) => ({
    applicationId: str((p as Record<string, unknown>)?.applicationId, 80), rank: Number((p as Record<string, unknown>)?.rank) || i + 1,
    reason: str((p as Record<string, unknown>)?.reason, 600), resumeAngle: str((p as Record<string, unknown>)?.resumeAngle, 400) || undefined,
  })).sort((a, b) => a.rank - b.rank);
  const seen = new Set<string>();
  for (const p of raw) {
    if (!p.applicationId) { refused.push({ applicationId: '(none)', reason: 'No applicationId.' }); continue; }
    if (seen.has(p.applicationId)) continue;
    seen.add(p.applicationId);
    if (!o.backlog.has(p.applicationId)) { refused.push({ applicationId: p.applicationId, reason: 'Not in JobPilot’s Saved backlog now.' }); continue; }
    if (o.taken.has(p.applicationId)) { refused.push({ applicationId: p.applicationId, reason: 'Already shortlisted before.' }); continue; }
    if (!p.reason) { refused.push({ applicationId: p.applicationId, reason: 'No reason given.' }); continue; }
    if (picks.length >= o.max) { refused.push({ applicationId: p.applicationId, reason: `Over the limit of ${o.max} picks.` }); continue; }
    picks.push(p);
  }
  const passed = arr((json as { passed?: unknown })?.passed).map(p => ({ applicationId: str((p as Record<string, unknown>)?.applicationId, 80), reason: str((p as Record<string, unknown>)?.reason, 400) })).filter(p => p.applicationId);
  return { picks, refused, passed };
}

/**
 * Zayd's go/drop list: only open shortlist items; at most `max` to apply to this run. An open item
 * he doesn't mention stays open for next time.
 */
export function checkApplyPlan(json: unknown, o: { open: Set<string>; max: number }) {
  const apply: string[] = [], refused: { applicationId: string; reason: string }[] = [];
  for (const v of arr((json as { apply?: unknown })?.apply)) {
    const id = typeof v === 'string' ? v.trim() : str((v as Record<string, unknown>)?.applicationId, 80);
    if (!id || apply.includes(id)) continue;
    if (!o.open.has(id)) { refused.push({ applicationId: id, reason: 'Not an open item on the shortlist.' }); continue; }
    if (apply.length >= o.max) { refused.push({ applicationId: id, reason: `Over the limit of ${o.max} per run; it stays open.` }); continue; }
    apply.push(id);
  }
  const drop = arr((json as { drop?: unknown })?.drop).map(d => ({ applicationId: str((d as Record<string, unknown>)?.applicationId, 80), reason: str((d as Record<string, unknown>)?.reason, 400) }))
    .filter(d => d.applicationId && o.open.has(d.applicationId) && !apply.includes(d.applicationId) && d.reason);
  return { apply, drop, refused };
}

/** How many to submit now: the reports Autopilot marked ready, within what's left of today's cap. */
export function submitBatch(readyIds: string[], o: { submitOn: boolean; cap: number; submittedToday: number }) {
  if (!o.submitOn) return { submit: [] as string[], held: readyIds, why: 'Submitting is off for this routine (prepare only).' };
  const room = Math.max(0, o.cap - o.submittedToday);
  return { submit: readyIds.slice(0, room), held: readyIds.slice(room), why: room < readyIds.length ? `Today’s limit is ${o.cap} submissions.` : '' };
}

export const DRAFT_KINDS = ['networking_message', 'linkedin_message', 'follow_up_email'] as const;
export type Draft = { kind: typeof DRAFT_KINDS[number]; title: string; body: string; contactId?: string; companyId?: string; applicationId?: string };
/**
 * Fahd's drafts: a known kind, a title and a body; contact/company/application ids must be ones he
 * was given; no contact gets two drafts in one run, or one it already got in the last `recentDays`.
 */
export function checkDrafts(json: unknown, o: { contacts: Set<string>; companies: Set<string>; applications: Set<string>; recentContacts: Set<string>; max: number }) {
  const drafts: Draft[] = [], refused: { title: string; reason: string }[] = [];
  const used = new Set<string>();
  for (const v of arr((json as { drafts?: unknown })?.drafts)) {
    const x = (v ?? {}) as Record<string, unknown>;
    const d: Draft = { kind: str(x.kind, 40) as Draft['kind'], title: str(x.title, 200), body: str(x.body, 4000),
      contactId: str(x.contactId, 80) || undefined, companyId: str(x.companyId, 80) || undefined, applicationId: str(x.applicationId, 80) || undefined };
    const no = (reason: string) => refused.push({ title: d.title || '(untitled)', reason });
    if (!DRAFT_KINDS.includes(d.kind)) { no(`Unknown kind “${d.kind}”.`); continue; }
    if (!d.title || !d.body) { no('A draft needs a title and a body.'); continue; }
    if (d.contactId && !o.contacts.has(d.contactId)) { no('Unknown contact.'); continue; }
    if (d.companyId && !o.companies.has(d.companyId)) { no('Unknown company.'); continue; }
    if (d.applicationId && !o.applications.has(d.applicationId)) { no('Unknown job record.'); continue; }
    if (d.contactId && (used.has(d.contactId) || o.recentContacts.has(d.contactId))) { no('That contact already has a recent draft.'); continue; }
    if (drafts.length >= o.max) { no(`Over the limit of ${o.max} drafts.`); continue; }
    if (d.contactId) used.add(d.contactId);
    drafts.push(d);
  }
  return { drafts, refused };
}

export const SIGNALS = ['no-reply', 'rejected', 'interview', 'assessment', 'offer', 'other'] as const;
export type FollowSignal = typeof SIGNALS[number];
export const INTERVIEW_STAGES = { recruiter: 'Recruiter Screen', 'hiring-manager': 'Hiring Manager Interview', panel: 'Panel Interview', final: 'Final Interview' } as const;
export type InterviewStage = keyof typeof INTERVIEW_STAGES;
/** The JobPilot status an employer's email supports, or null when it only needs Randy (an assessment, a question). */
export const statusFor = (u: FollowUpdate): string | null =>
  u.signal === 'rejected' ? 'Rejected' : u.signal === 'offer' ? 'Offer' : u.signal === 'interview' ? INTERVIEW_STAGES[u.stage ?? 'recruiter'] : null;
export type FollowUpdate = { applicationId: string; signal: FollowSignal; evidence: string; stage?: InterviewStage };
export type FollowDraft = { applicationId: string; title: string; body: string; contactId?: string };
/**
 * Nasih's answer: a reply signal per application (only applications he was given; a signal other
 * than "no-reply" needs evidence), and follow-up drafts only for applications marked "no-reply"
 * that are due (`due`), one each, at most `max`.
 */
export function checkFollowUps(json: unknown, o: { applied: Set<string>; due: Set<string>; contacts: Set<string>; max: number }) {
  const updates: FollowUpdate[] = [], drafts: FollowDraft[] = [], refused: { applicationId: string; reason: string }[] = [];
  for (const v of arr((json as { updates?: unknown })?.updates)) {
    const x = (v ?? {}) as Record<string, unknown>;
    const u = { applicationId: str(x.applicationId, 80), signal: str(x.signal, 20) as FollowSignal, evidence: str(x.evidence, 400), ...(str(x.stage, 20) in INTERVIEW_STAGES ? { stage: str(x.stage, 20) as InterviewStage } : {}) };
    if (!o.applied.has(u.applicationId)) { refused.push({ applicationId: u.applicationId || '(none)', reason: 'Not an application that went out.' }); continue; }
    if (!SIGNALS.includes(u.signal)) { refused.push({ applicationId: u.applicationId, reason: `Unknown signal “${u.signal}”.` }); continue; }
    if (u.signal !== 'no-reply' && !u.evidence) { refused.push({ applicationId: u.applicationId, reason: 'A reply needs evidence (what the email said).' }); continue; }
    if (updates.some(y => y.applicationId === u.applicationId)) continue;
    updates.push(u);
  }
  const quiet = new Set(updates.filter(u => u.signal === 'no-reply').map(u => u.applicationId));
  for (const v of arr((json as { drafts?: unknown })?.drafts)) {
    const x = (v ?? {}) as Record<string, unknown>;
    const d: FollowDraft = { applicationId: str(x.applicationId, 80), title: str(x.title, 200), body: str(x.body, 3000), contactId: str(x.contactId, 80) || undefined };
    const no = (reason: string) => refused.push({ applicationId: d.applicationId || '(none)', reason });
    if (!o.applied.has(d.applicationId)) { no('Not an application that went out.'); continue; }
    if (!d.title || !d.body) { no('A draft needs a title and a body.'); continue; }
    if (!o.due.has(d.applicationId)) { no('Not due for a follow-up yet.'); continue; }
    if (!quiet.has(d.applicationId)) { no('Only applications with no reply get a follow-up.'); continue; }
    if (d.contactId && !o.contacts.has(d.contactId)) { no('Unknown contact.'); continue; }
    if (drafts.some(y => y.applicationId === d.applicationId)) { no('One follow-up per application per run.'); continue; }
    if (drafts.length >= o.max) { no(`Over the limit of ${o.max} drafts.`); continue; }
    drafts.push(d);
  }
  return { updates, drafts, refused };
}
