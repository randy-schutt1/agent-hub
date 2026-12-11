import type { Look } from '@/lib/looks';

// What GET /api/team returns (lib/server/team.ts teamOverview).
export type TeamRoutine = { id: string; name: string; kind: string; paused: boolean; schedule: string; nextRun: string | null; reportRunId: string | null;
  last: { id: string; status: string; outcome: string | null; summary: string | null; note: string | null; startedAt: string } | null };
export type Member = { id: string; name: string; role: string; reportsTo: string | null; reportsToId: string | null; reports: string[]; last: string | null; look: Look; sessionAgentId: string | null; routines: TeamRoutine[] };
export type PlanTask = { i: number; agent: string; agentName?: string; routineName?: string; message?: string; state: 'waiting' | 'started' | 'done' | 'failed' | 'dropped' | 'refused'; reason?: string; summary?: string };
export type ShortItem = { applicationId: string; company: string; title: string; state: 'open' | 'dropped' | 'needs-you' | 'ready' | 'submitted' | 'failed'; note?: string; updatedAt: string };
export type TeamData = {
  today: string; members: Member[];
  tiles: { found: number; applied: number; needsYou: number; drafts: number };
  plan: { id: string; byName: string; createdAt: string; brief: string; tasks: PlanTask[] } | null;
  inbox: { at: string; agentName: string; routineName?: string; status: 'done' | 'failed'; summary: string }[];
  shortlist: ShortItem[];
  caps: { id: string; agentId: string; cap: number; submit: boolean; submittedToday: number }[];
  replies: { applicationId: string; company: string; title: string; signal: string; evidence: string; action: string }[];
};

export const H = { 'content-type': 'application/json', 'x-agent-hub': '1' };
export async function post(url: string, body: unknown) {
  const r = await fetch(url, { method: 'POST', headers: H, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
export const loadTeam = (): Promise<TeamData> => fetch('/api/team', { cache: 'no-store' }).then(r => r.json());
export const taskMark = (s: PlanTask['state']) => (s === 'done' ? '✓' : s === 'failed' ? '✕' : s === 'refused' || s === 'dropped' ? '–' : s === 'started' ? '…' : '·');
/** The day (YYYY-MM-DD) of an instant in Eastern time, the zone the team's "today" uses. */
export const etDate = (at: string) => new Date(at).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
export const time = (at: string) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
