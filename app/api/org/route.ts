import { guard } from '@/lib/server/guard';
import { listAgents } from '@/lib/server/sessions';
import { orgWork } from '@/lib/server/org';

// GET → the Technology Director org's work from Claude Code's logs: active dispatches and the last 72 h. Read-only.
export async function GET(req: Request) {
  const blocked = guard(req); if (blocked) return blocked;
  const agents = await listAgents();
  const sessions = new Map(agents.filter(a => a.kind === 'claude').map(a => [a.sessionId, { title: a.title, name: a.name }]));
  return Response.json({ work: await orgWork(sessions), at: new Date().toISOString() });
}
