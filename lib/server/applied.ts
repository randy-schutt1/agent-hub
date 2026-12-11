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
  followUp: { lastCheckedAt?: string; signal?: Signal; evidence?: string; draftedAt?: string; drafts?: number; needsYou?: string };
};
type Applied = { version: 1; items: AppliedItem[] };
const SPEC = { name: 'team/applied', empty: (): Applied => ({ version: 1, items: [] }), valid: (v: unknown): v is Applied => !!v && Array.isArray((v as Applied).items) };
export const readApplied = () => readJson(SPEC);
export async function withApplied<T>(fn: (a: Applied) => T | Promise<T>) { await fsp.mkdir(path.join(storeDir(), 'team'), { recursive: true }); return withJson(SPEC, fn); }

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
