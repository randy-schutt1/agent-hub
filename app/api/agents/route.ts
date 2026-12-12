import { guard } from '@/lib/server/guard';
import { listAgents } from '@/lib/server/sessions';
import { listRuns } from '@/lib/server/runs';
import { bindAssignments, decorate, withRoster } from '@/lib/server/roster';
import { deployableBuildings } from '@/lib/server/buildings';
import { ensureWatcher } from '@/lib/server/routines';
import { teamOverview } from '@/lib/server/team';
import { orgWork } from '@/lib/server/org';

export async function GET(req: Request) {
  const blocked = guard(req); if (blocked) return blocked;
  const [agents, runs] = await Promise.all([listAgents(), listRuns()]);
  // a summon that just produced its session id becomes that assignment's session (writes only on change)
  const roster = await withRoster(r => { bindAssignments(r, runs, agents); return r; });
  if (runs.some(r => r.routine && r.routine.processed !== 'done')) ensureWatcher(); // e.g. after a server restart mid-run
  return Response.json({
    agents: decorate(agents, roster),
    runs: runs.slice(-40),
    // what the Guild Hall line-up needs: who, their specialty/look/CLI, and where they already work
    roster: roster.agents.filter(a => !a.retiredAt).map(a => ({ id: a.id, name: a.name, specialty: a.specialty || '', provider: a.provider, look: a.look, models: a.models || {}, on: a.assignments.filter(s => !s.endedAt).map(s => s.buildingId) })),
    deployable: deployableBuildings(),
    // the hover card: each team member's role, lead and last routine run
    team: (await teamOverview()).members,
    // desk visitors: Technology Director roles working for a session right now
    org: (await orgWork(new Map(agents.filter(a => a.kind === 'claude').map(a => [a.sessionId, { title: a.title, name: a.name }])))).filter(w => w.state === 'working'),
    at: new Date().toISOString(),
  });
}
