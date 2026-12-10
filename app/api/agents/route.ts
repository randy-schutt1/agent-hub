import { guard } from '@/lib/server/guard';
import { listAgents } from '@/lib/server/sessions';
import { listRuns } from '@/lib/server/runs';

export async function GET(req: Request) {
  const blocked = guard(req); if (blocked) return blocked;
  const [agents, runs] = await Promise.all([listAgents(), listRuns()]);
  return Response.json({ agents, runs: runs.slice(-40), at: new Date().toISOString() });
}
