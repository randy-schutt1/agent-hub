import { guard } from '@/lib/server/guard';
import { listAgents } from '@/lib/server/sessions';
import { listRuns, startRun } from '@/lib/server/runs';
import { buildingFolder } from '@/lib/server/buildings';
import {
  PROVIDERS, RosterError, adoptSession, assignmentKeys, attachRun, bindAssignments, createAgent, decorate, dropAssignment, endAssignment,
  personaPrompt, reserveAssignment, retireAgent, setAssignmentProvider, updateAgent, withRoster,
} from '@/lib/server/roster';
import { agentKey, runTarget, type Provider } from '@/lib/attribution';
import { ModelError, modelFields } from '@/lib/server/modelpick';
import { TOWNS, allBuildings } from '@/lib/towns';
import { routineSummaries } from '@/lib/server/routines';

const TOWN = Object.fromEntries(TOWNS.map(t => [t.id, t.short]));
const BUILDINGS = allBuildings();
const place = (id: string) => { const b = BUILDINGS.find(x => x.id === id); return { buildingName: b?.name ?? id, town: b ? TOWN[b.town] : '' }; };

// Everything the Roster Book shows: agents with live assignment status, freelancers, and buildings.
export async function GET(req: Request) {
  const blocked = guard(req); if (blocked) return blocked;
  const [agents, runs, routines] = await Promise.all([listAgents(), listRuns(), routineSummaries()]);
  const roster = await withRoster(r => { bindAssignments(r, runs, agents); return r; });
  const seen = decorate(agents, roster);
  const byId = new Map(seen.map(a => [a.id, a]));
  return Response.json({
    agents: roster.agents.filter(a => !a.retiredAt).map(a => ({
      ...a,
      assignments: a.assignments.filter(s => !s.endedAt).map(s => {
        const key = s.sessionId ? agentKey(s.provider, s.sessionId) : undefined;
        const liveAgent = key ? byId.get(key) : undefined;
        // the assignment's latest run: its summon, a routine or fallback run for it, or the newest message to one of its sessions
        const keys = assignmentKeys(s);
        const run = [...runs].reverse().find(r => r.id === s.runId || r.assignmentId === s.id || keys.includes(runTarget(r) ?? ''));
        const asgRoutines = routines.filter(x => x.assignmentId === s.id);
        return {
          ...s, ...place(s.buildingId), agentId: key,
          live: liveAgent ? { state: liveAgent.state, title: liveAgent.title, last: liveAgent.last, ask: liveAgent.ask, ageSec: liveAgent.ageSec, canMessage: liveAgent.canMessage !== false, model: liveAgent.model ?? null } : null,
          run: run ? { id: run.id, kind: run.kind, agent: run.agent, status: run.status, result: run.result, model: run.model ?? null, modelSource: run.modelSource ?? null, ranModel: run.ranModel ?? null, startedAt: run.startedAt, routine: !!run.routine } : null,
          routine: asgRoutines[0] ?? null,
          routines: asgRoutines,
        };
      }),
    })),
    freelancers: seen.filter(a => !a.rosterId).slice(0, 40).map(a => ({ id: a.id, name: a.name, role: a.role, kind: a.kind, title: a.title, state: a.state, ageSec: a.ageSec, ...place(a.buildingId) })),
    buildings: BUILDINGS.map(b => ({ id: b.id, name: b.name, town: TOWN[b.town], district: b.district, hasFolder: !!buildingFolder(b.id)?.folder })),
    providers: PROVIDERS,
  });
}

// One endpoint for roster changes: { op, ... }.
export async function POST(req: Request) {
  const blocked = guard(req, true); if (blocked) return blocked;
  const body = await req.json().catch(() => ({}));
  try {
    switch (body.op) {
      case 'create': return Response.json({ agent: await createAgent(body) });
      case 'update': return Response.json({ agent: await updateAgent(String(body.agentId), body) });
      case 'retire': return Response.json({ agent: await retireAgent(String(body.agentId)) });
      case 'end': await endAssignment(String(body.agentId), String(body.assignmentId)); return Response.json({ ok: true });
      case 'set-provider': return Response.json({ assignment: await setAssignmentProvider(String(body.agentId), String(body.assignmentId), body.provider) });
      case 'adopt': {
        const session = (await listAgents()).find(a => a.id === body.sessionAgentId);
        if (!session) throw new RosterError('That session is no longer in the recent window.', 404);
        return Response.json(await adoptSession(String(body.agentId), session));
      }
      case 'assign': {
        const bd = buildingFolder(String(body.buildingId || ''));
        if (!bd) throw new RosterError('No such building.', 404);
        if (!bd.folder) throw new RosterError(`${bd.name} has no project folder on this Mac yet.`);
        const prov = PROVIDERS.includes(body.provider) ? body.provider as Provider : undefined;
        const { agent, assignment } = await reserveAssignment(String(body.agentId), String(body.buildingId), prov);
        try {
          // model: this assignment's choice, else the agent's default for that CLI, else Agent Hub's (never saved as a default)
          const m = await modelFields(assignment.provider, body.model, agent.models);
          const run = await startRun({ kind: 'summon', agent: assignment.provider, buildingId: assignment.buildingId, cwd: bd.folder,
            text: personaPrompt(agent, bd.name, body.task), rosterAgentId: agent.id, assignmentId: assignment.id, ...m });
          await attachRun(agent.id, assignment.id, run.id, run.status === 'running' ? run.newSessionId : undefined);
          return Response.json({ run, assignment });
        } catch (e) { await dropAssignment(agent.id, assignment.id); throw e; }
      }
      default: throw new RosterError('Unknown op.');
    }
  } catch (e) {
    const status = e instanceof RosterError || e instanceof ModelError ? e.status : 500;
    return Response.json({ error: (e as Error).message }, { status });
  }
}
