import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { readJson, storeDir, withJson } from './store';

// Applications that went out, handed on from Zayd (Randy, 2026-12-11): <store>/team/applied.json.
// - Basira, the backlog evaluator, is told about each one on her next run (`basira: 'new'` → 'seen')
//   and checks JobPilot shows it Applied.
// - Nasih, the follow-up agent, watches each one for replies and writes follow-up drafts.
// An application is listed once, whoever submitted it (Autopilot, or Randy by hand in a filled tab).

export type Signal = 'no-reply' | 'rejected' | 'interview' | 'assessment' | 'offer' | 'other';
export type AppliedItem = {
  applicationId: string; companyId: string | null; company: string; title: string; url: string | null;
  appliedAt: string; by: 'autopilot' | 'randy'; proof: string;
  /** JobPilot's status when Agent Hub last read it back */
  jobpilotStatus?: string;
  basira: 'new' | 'seen';
  followUp: { lastCheckedAt?: string; signal?: Signal; evidence?: string; draftedAt?: string; drafts?: number; needsYou?: string; recorded?: string };
};
type Applied = { version: 1; items: AppliedItem[] };
const SPEC = { name: 'team/applied', empty: (): Applied => ({ version: 1, items: [] }), valid: (v: unknown): v is Applied => !!v && Array.isArray((v as Applied).items) };
export const readApplied = () => readJson(SPEC);
export async function withApplied<T>(fn: (a: Applied) => T | Promise<T>) { await fsp.mkdir(path.join(storeDir(), 'team'), { recursive: true }); return withJson(SPEC, fn); }

/**
 * Bring the list up to date with JobPilot, the record of what was sent: adds sent applications nobody handed on
 * (sent by hand, or before this list existed) and refreshes every status. Basira already sees those in JobPilot,
 * so they start as `seen`. An application no longer open there is marked Closed and is not watched.
 */
export const syncApplied = (sent: { id: string; company_id: string; company: string; job_title: string; job_url: string | null; status: string; applied_date: string | null }[]) => withApplied(a => {
  const open = new Map(sent.map(s => [s.id, s]));
  for (const it of a.items) it.jobpilotStatus = open.get(it.applicationId)?.status ?? 'Closed';
  const known = new Set(a.items.map(i => i.applicationId));
  for (const s of sent) if (!known.has(s.id)) a.items.push({ applicationId: s.id, companyId: s.company_id, company: s.company, title: s.job_title, url: s.job_url,
    appliedAt: s.applied_date ?? new Date().toISOString(), by: 'randy', proof: `JobPilot shows ${s.status}`, jobpilotStatus: s.status, basira: 'seen', followUp: {} });
});

/** Record applications that went out; one entry per job, never twice. Returns the ones that are new. */
export const recordApplied = (items: Omit<AppliedItem, 'basira' | 'followUp'>[]) => withApplied(a => {
  const added: AppliedItem[] = [];
  for (const it of items) {
    if (a.items.some(x => x.applicationId === it.applicationId)) continue;
    const row: AppliedItem = { ...it, basira: 'new', followUp: {} };
    a.items.push(row); added.push(row);
  }
  return added;
});
