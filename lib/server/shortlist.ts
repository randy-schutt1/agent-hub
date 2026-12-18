import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { readJson, storeDir, withJson } from './store';

// The hand-off between the curator (Basira) and the applier (Zayd): <store>/team/shortlist.json.
// Basira adds picks ("open"); Zayd works only on open (or filled-but-unsent "ready") items and moves each one on. A job is never
// shortlisted twice, whatever happened to it.

export type ShortState = 'open' | 'dropped' | 'needs-you' | 'ready' | 'submitted' | 'failed';
export type ShortItem = {
  applicationId: string; companyId: string | null; company: string; title: string; url: string | null;
  rank: number; reason: string; resumeAngle?: string;
  pickedBy: string; pickedRunId: string; pickedAt: string;
  /** the cover letter Kitab wrote ahead of time (JobPilot Autopilot attaches it instead of writing its own) */
  letter?: { path: string; words: number; at: string; runId: string };
  state: ShortState; note?: string; updatedAt: string; runId?: string;
};
type Shortlist = { version: 1; items: ShortItem[] };
const SPEC = { name: 'team/shortlist', empty: (): Shortlist => ({ version: 1, items: [] }), valid: (v: unknown): v is Shortlist => !!v && Array.isArray((v as Shortlist).items) };
export const readShortlist = () => readJson(SPEC);
export async function withShortlist<T>(fn: (s: Shortlist) => T | Promise<T>) { await fsp.mkdir(path.join(storeDir(), 'team'), { recursive: true }); return withJson(SPEC, fn); }
/** What Zayd may work on: new picks, and jobs filled earlier but not submitted (e.g. while submitting was off or over the day's cap). */
export const openItems = async () => (await readShortlist()).items.filter(i => i.state === 'open' || i.state === 'ready');
