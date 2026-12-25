import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { Existing } from '../leads';

// JobPilot (apps/job-search-app) keeps its jobs in Supabase. Agent Hub talks to it over HTTPS with
// the same public key and fixed single user JobPilot itself uses (read from JobPilot's .env.local),
// and it can ONLY read and create: `request` refuses any method but GET and POST, and nothing here
// sends PATCH, PUT or DELETE. New records mirror JobPilot's own create path (applications-service
// `create` + its timeline "Application Created" event): status "Saved", the state before Autopilot
// moves a job to "Preparing" (application prep).

export const JOBPILOT_USER = process.env.AGENT_HUB_JOBPILOT_USER_ID || '11111111-1111-1111-1111-111111111111';
export const jobpilotDir = () => process.env.AGENT_HUB_JOBPILOT_DIR || path.join(os.homedir(), 'projects/apps/job-search-app');
/** Where a record opens in JobPilot (the hosted app; it reads the same database). */
export const recordUrl = (id: string) => `${process.env.AGENT_HUB_JOBPILOT_WEB || 'https://job-search-app-sigma-pearl.vercel.app'}/applications/${id}`;

type Conn = { url: string; key: string };
async function conn(): Promise<Conn> {
  if (process.env.AGENT_HUB_JOBPILOT_SUPABASE_URL && process.env.AGENT_HUB_JOBPILOT_SUPABASE_KEY) {
    return { url: process.env.AGENT_HUB_JOBPILOT_SUPABASE_URL, key: process.env.AGENT_HUB_JOBPILOT_SUPABASE_KEY };
  }
  const raw = await fsp.readFile(path.join(jobpilotDir(), '.env.local'), 'utf8').catch(() => '');
  const env = Object.fromEntries(raw.split('\n').filter(l => /^[A-Z_]+=/.test(l)).map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^"|"$/g, '')]; }));
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.NEXT_PUBLIC_SUPABASE_ANON_KEY) throw new Error(`Can't find JobPilot's database settings in ${jobpilotDir()}/.env.local.`);
  return { url: env.NEXT_PUBLIC_SUPABASE_URL, key: env.NEXT_PUBLIC_SUPABASE_ANON_KEY };
}

async function request<T>(method: 'GET' | 'POST', route: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  if (method !== 'GET' && method !== 'POST') throw new Error('JobPilot access is read and create only.');
  const c = await conn();
  const r = await fetch(`${c.url}/rest/v1/${route}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { apikey: c.key, Authorization: `Bearer ${c.key}`, 'content-type': 'application/json', ...headers },
    signal: AbortSignal.timeout(30e3),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`JobPilot ${method} ${route.split('?')[0]} failed (${r.status}): ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
}

async function all<T>(route: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const page = await request<T[]>('GET', route, undefined, { Range: `${from}-${from + 999}`, 'Range-Unit': 'items' });
    out.push(...page);
    if (page.length < 1000) return out;
  }
}

type AppRow = { id: string; company_id: string; job_title: string; job_url: string | null; status: string; notes: string | null; source: string | null; date_found: string | null; location?: string | null; salary_range?: string | null; remote_type?: string | null; created_at?: string };

/** Every job JobPilot tracks (any status), with its company name: what duplicates are checked against. */
export async function snapshot(): Promise<{ records: Existing[]; companies: { id: string; name: string }[] }> {
  const u = `user_id=eq.${JOBPILOT_USER}`;
  const [apps, companies] = await Promise.all([
    all<AppRow>(`applications?select=id,company_id,job_title,job_url,status,notes,source,date_found&${u}&order=id`),
    all<{ id: string; name: string }>(`companies?select=id,name&${u}&order=id`),
  ]);
  const name = new Map(companies.map(c => [c.id, c.name]));
  return { companies, records: apps.map(a => ({ id: a.id, company: name.get(a.company_id) ?? '', title: a.job_title, url: a.job_url, status: a.status, notes: a.notes, source: a.source, dateFound: a.date_found })) };
}

/** Companies Randy tracks in JobPilot, with careers page, industry and location: employers worth checking first. */
export async function trackedCompanies() {
  return all<{ name: string; career_url: string | null; industry: string | null; location: string | null; priority: string | null; interest_level: number | null }>(
    `companies?select=name,career_url,industry,location,priority,interest_level&user_id=eq.${JOBPILOT_USER}&order=name`);
}

/** A JobPilot record's job description (for benchmark roles), or '' when it has none. */
export async function jobDescription(id: string): Promise<{ title: string; text: string } | null> {
  const rows = await request<{ job_title: string; job_description: string | null }[]>('GET', `applications?select=job_title,job_description&id=eq.${encodeURIComponent(id)}&user_id=eq.${JOBPILOT_USER}`);
  return rows[0] ? { title: rows[0].job_title, text: rows[0].job_description || '' } : null;
}

export type NewLead = { company: string; job_title: string; job_url: string; location: string | null; remote_type: string | null; salary_range: string | null; date_found: string; notes: string; source: string };

/**
 * Create one Saved record, under `companyId` (an existing company the caller matched by name) or a
 * new company. Never touches an existing record.
 */
export async function createLead(l: NewLead, existingCompanyId?: string): Promise<AppRow> {
  const companyId = existingCompanyId ?? (await request<{ id: string }[]>('POST', 'companies', { user_id: JOBPILOT_USER, name: l.company, notes: `Created by ${l.source} (Agent Hub)` }, { Prefer: 'return=representation' }))[0].id;
  const [row] = await request<AppRow[]>('POST', 'applications', {
    user_id: JOBPILOT_USER, company_id: companyId, job_title: l.job_title, job_url: l.job_url, location: l.location,
    remote_type: l.remote_type, salary_range: l.salary_range, source: l.source, date_found: l.date_found, status: 'Saved', notes: l.notes,
  }, { Prefer: 'return=representation' });
  // JobPilot logs an "Application Created" timeline event for every new record; best effort, as it does.
  await request('POST', 'timeline_entries', {
    user_id: JOBPILOT_USER, application_id: row.id, kind: 'event', body: 'Status "Saved"', event_type: 'application_created',
    title: `Application Created: ${row.job_title}`, description: 'Status "Saved"', event_date: new Date().toISOString().slice(0, 10),
    source: 'application', related_company_id: companyId, occurred_at: new Date().toISOString(),
  }).catch(() => { /* the record exists; a missing timeline line is not worth failing over */ });
  return row;
}

/** Read records back after writing, to prove they are there. */
export async function readBack(ids: string[]): Promise<AppRow[]> {
  if (!ids.length) return [];
  return request<AppRow[]>('GET', `applications?select=id,job_title,job_url,status,source,date_found,location,salary_range,remote_type,notes&user_id=eq.${JOBPILOT_USER}&id=in.(${ids.map(encodeURIComponent).join(',')})`);
}

/* ---------- for the career team (curator, applier, outreach): still GET and POST only ---------- */

export type BacklogRow = { id: string; company_id: string; company: string; job_title: string; job_url: string | null; status: string; source: string | null; date_found: string | null;
  location: string | null; salary_range: string | null; remote_type: string | null; notes: string | null; job_description: string | null };

/** Every record in one status (default Saved: the backlog the curator picks from), with its company name. */
export async function byStatus(status = 'Saved'): Promise<BacklogRow[]> {
  const u = `user_id=eq.${JOBPILOT_USER}`;
  const [apps, companies] = await Promise.all([
    all<Omit<BacklogRow, 'company'>>(`applications?select=id,company_id,job_title,job_url,status,source,date_found,location,salary_range,remote_type,notes,job_description&${u}&status=eq.${encodeURIComponent(status)}&order=id`),
    all<{ id: string; name: string }>(`companies?select=id,name&${u}&order=id`),
  ]);
  const name = new Map(companies.map(c => [c.id, c.name]));
  return apps.map(a => ({ ...a, company: name.get(a.company_id) ?? '' }));
}

/** Records by id (any status), for re-checking a shortlist before acting on it. */
export async function recordsById(ids: string[]): Promise<{ id: string; status: string; job_title: string; company_id: string }[]> {
  if (!ids.length) return [];
  return request('GET', `applications?select=id,status,job_title,company_id&user_id=eq.${JOBPILOT_USER}&id=in.(${ids.map(encodeURIComponent).join(',')})`);
}

/** Sent and still open in JobPilot: what the follow-up agent watches. */
export const OPEN_STATUSES = ['Applied', 'Followed Up', 'Recruiter Screen', 'Hiring Manager Interview', 'Panel Interview', 'Final Interview'];

/** Every application JobPilot shows as sent and still open, whoever sent it. */
export async function sentApplications(): Promise<{ id: string; company_id: string; company: string; job_title: string; job_url: string | null; status: string; applied_date: string | null }[]> {
  const u = `user_id=eq.${JOBPILOT_USER}`;
  const [apps, names] = await Promise.all([
    all<{ id: string; company_id: string; job_title: string; job_url: string | null; status: string; applied_date: string | null }>(
      `applications?select=id,company_id,job_title,job_url,status,applied_date&${u}&status=in.(${OPEN_STATUSES.map(s => encodeURIComponent(s.includes(' ') ? `"${s}"` : s)).join(',')})&order=id`),
    companyNames(),
  ]);
  return apps.map(a => ({ ...a, company: names.get(a.company_id) ?? '' }));
}

/** A note on a record's timeline (e.g. "Shortlisted for applying by Basira"). Adds a line; changes nothing. */
export async function addTimelineNote(applicationId: string, companyId: string | null, title: string, body: string) {
  await request('POST', 'timeline_entries', {
    user_id: JOBPILOT_USER, application_id: applicationId, kind: 'note', body, event_type: 'agent_note', title, description: body,
    event_date: new Date().toISOString().slice(0, 10), source: 'application', related_company_id: companyId, occurred_at: new Date().toISOString(),
  });
}

export type ContactRow = { id: string; company_id: string | null; name: string; role: string | null; contact_type: string | null; relationship_status: string | null;
  last_contacted_at: string | null; next_follow_up_at: string | null; notes: string | null; linkedin_url: string | null };
export async function contacts(): Promise<ContactRow[]> {
  return all<ContactRow>(`contacts?select=id,company_id,name,role,contact_type,relationship_status,last_contacted_at,next_follow_up_at,notes,linkedin_url&user_id=eq.${JOBPILOT_USER}&order=id`);
}
export async function companyNames(): Promise<Map<string, string>> {
  return new Map((await all<{ id: string; name: string }>(`companies?select=id,name&user_id=eq.${JOBPILOT_USER}&order=id`)).map(c => [c.id, c.name]));
}

export const DRAFT_KINDS = ['networking_message', 'linkedin_message', 'follow_up_email'] as const;
export type DraftKind = typeof DRAFT_KINDS[number];
/** Save a draft message in JobPilot's Materials (generated_artifacts). It is only a draft: nothing is sent. */
export async function createDraft(d: { kind: DraftKind; title: string; body: string; applicationId?: string | null; companyId?: string | null; model?: string | null; by: string }) {
  const [row] = await request<{ id: string }[]>('POST', 'generated_artifacts', {
    user_id: JOBPILOT_USER, kind: d.kind, title: d.title, body: d.body, application_id: d.applicationId ?? null, company_id: d.companyId ?? null,
    model: d.model ?? null, prompt_version: `agent-hub:${d.by}`,
  }, { Prefer: 'return=representation' });
  return row;
}
