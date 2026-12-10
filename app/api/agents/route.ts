import { guard } from '@/lib/server/guard';
import { listAgents } from '@/lib/server/sessions';
import { listRuns } from '@/lib/server/runs';
import { bindAssignments, decorate, withRoster } from '@/lib/server/roster';

export async function GET(req: Request) {
  const blocked = guard(req); if (blocked) return blocked;
  const [agents, runs] = await Promise.all([listAgents(), listRuns()]);
  // a summon that just produced its session id becomes that assignment's session (writes only on change)
  const roster = await withRoster(r => { bindAssignments(r, runs, agents); return r; });
  return Response.json({
    agents: decorate(agents, roster),
    runs: runs.slice(-40),
    roster: roster.agents.filter(a => !a.retiredAt).map(a => ({ id: a.id, name: a.name })),
    at: new Date().toISOString(),
  });
}
