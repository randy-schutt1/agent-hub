import { guard } from '@/lib/server/guard';
import { listRuns, startRun } from '@/lib/server/runs';
import { attachRun, readRoster, ownerOf } from '@/lib/server/roster';
import { ModelError, modelFields } from '@/lib/server/modelpick';
import { runRoutine, RoutineError } from '@/lib/server/routines';

// Retry a failed run: same agent, session, folder and text, as a new run. { model } picks the model for
// this retry only (else the agent's default, else Agent Hub's). The failed run stays in history as it was.
export async function POST(req: Request) {
  const blocked = guard(req, true); if (blocked) return blocked;
  const { runId, model } = await req.json().catch(() => ({}));
  const prev = (await listRuns()).find(r => r.id === runId);
  if (!prev) return Response.json({ error: 'No such run.' }, { status: 404 });
  if (prev.status !== 'failed') return Response.json({ error: 'Only a failed run can be retried.' }, { status: 409 });
  // a routine run is retried as a fresh run of the routine (new window, inputs and read-only tools), never as raw text
  if (prev.routine) {
    try { return Response.json({ run: await runRoutine(prev.routine.id, { provider: prev.agent, model: model || undefined }) }); }
    catch (e) { return Response.json({ error: (e as Error).message }, { status: e instanceof RoutineError || e instanceof ModelError ? e.status : 500 }); }
  }
  try {
    const roster = await readRoster();
    const agent = prev.rosterAgentId ? roster.agents.find(a => a.id === prev.rosterAgentId && !a.retiredAt) : prev.agentId ? ownerOf(roster, prev.agentId) : undefined;
    const assignment = agent && prev.assignmentId ? agent.assignments.find(s => s.id === prev.assignmentId && !s.endedAt) : undefined;
    if (prev.assignmentId && !assignment) return Response.json({ error: 'That assignment has ended; assign the agent again instead.' }, { status: 409 });
    const m = await modelFields(prev.agent, model, agent?.models);
    const run = await startRun({
      kind: prev.kind, agent: prev.agent, buildingId: prev.buildingId, cwd: prev.cwd, text: prev.text,
      sessionId: prev.sessionId, agentId: prev.agentId, rosterAgentId: prev.rosterAgentId, assignmentId: prev.assignmentId, ...m,
    });
    // a summon that failed before its session existed: the assignment now waits on the new run
    if (agent && assignment && !assignment.sessionId) await attachRun(agent.id, assignment.id, run.id, run.status === 'running' ? run.newSessionId : undefined);
    return Response.json({ run });
  } catch (e) { return Response.json({ error: (e as Error).message }, { status: e instanceof ModelError ? 400 : 500 }); }
}
