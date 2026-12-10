import { guard } from '@/lib/server/guard';
import { listAgents } from '@/lib/server/sessions';
import { startRun } from '@/lib/server/runs';

// Send a message to an existing session: resumes it headless with the CLI that owns it.
export async function POST(req: Request) {
  const blocked = guard(req, true); if (blocked) return blocked;
  const { agentId, text } = await req.json().catch(() => ({}));
  if (!agentId || !String(text || '').trim()) return Response.json({ error: 'agentId and text are required.' }, { status: 400 });
  const agent = (await listAgents()).find(a => a.id === agentId);
  if (!agent) return Response.json({ error: 'That agent is no longer in the window of recent sessions.' }, { status: 404 });
  if (!agent.cwd) return Response.json({ error: 'This session has no folder recorded.' }, { status: 400 });
  if (agent.canMessage === false) return Response.json({ error: 'This conversation lives in the Antigravity app — open it there to reply.' }, { status: 400 });
  try {
    const run = await startRun({ kind: 'message', agent: agent.kind, buildingId: agent.buildingId, cwd: agent.cwd, sessionId: agent.sessionId, agentId: agent.id, text: String(text) });
    return Response.json({ run });
  } catch (e) { return Response.json({ error: (e as Error).message }, { status: 500 }); }
}
