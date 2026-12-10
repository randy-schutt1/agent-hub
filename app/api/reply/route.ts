import { guard } from '@/lib/server/guard';
import { listAgents } from '@/lib/server/sessions';

// One agent's full last reply (the agents list only carries a short preview), for reading a report in the UI.
export async function GET(req: Request) {
  const blocked = guard(req, true); if (blocked) return blocked;
  const agentId = new URL(req.url).searchParams.get('agentId') || '';
  const agent = (await listAgents({ full: true })).find(a => a.id === agentId);
  if (!agent) return Response.json({ error: 'That agent is no longer in the window of recent sessions.' }, { status: 404 });
  return Response.json({ text: agent.lastFull || agent.last || '', model: agent.model ?? null, state: agent.state, ask: agent.ask ?? null });
}
