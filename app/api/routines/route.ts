import { guard } from '@/lib/server/guard';
import { finishRoutineRuns, reportFor, routineSummaries, runRoutine, setPaused, updateRoutineConfig, upsertRoutine, RoutineError, type Routine } from '@/lib/server/routines';
import { kindOf, knownKind } from '@/lib/server/kinds';
import { normalizeRoutineProviders } from '@/lib/balance';
import { readRoster } from '@/lib/server/roster';
import { ModelError } from '@/lib/server/modelpick';
import { PROVIDERS } from '@/lib/server/roster';
import type { Provider } from '@/lib/attribution';

// GET            → routines with schedule, next run, last run and latest report (also processes finished runs)
// GET ?report=ID → that run's report, as plain text (markdown)
// POST { op: 'run', id, provider?, model?, trigger? } → start a run now (the daily tick sends trigger 'schedule')
// POST { op: 'save', routine, brief? } → create or update a routine for a live roster assignment (keeps its lastSuccessAt)
// POST { op: 'configure', id, providers?, model? } → update a routine's CLI priority/fallback list and/or Antigravity model
// POST { op: 'pause', id, paused } → pause or resume a routine (a paused routine never starts: not by schedule, dispatch or Run now)
export async function GET(req: Request) {
  const blocked = guard(req); if (blocked) return blocked;
  const report = new URL(req.url).searchParams.get('report');
  if (report) {
    const text = await reportFor(report);
    return text === null ? new Response('No report for that run (yet).', { status: 404 }) : new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
  await finishRoutineRuns();
  return Response.json({ routines: await routineSummaries() });
}

export async function POST(req: Request) {
  const blocked = guard(req, true); if (blocked) return blocked;
  const body = await req.json().catch(() => ({}));
  try {
    if (body.op === 'save') {
      const r = body.routine as Routine;
      const roster = await readRoster();
      const ok = roster.agents.some(a => a.id === r?.agentId && !a.retiredAt && a.assignments.some(s => s.id === r.assignmentId && !s.endedAt && s.buildingId === r.buildingId));
      if (!r?.id || !/^[a-z0-9-]{2,40}$/.test(r.id) || !ok) throw new RoutineError('A routine needs an id (a-z, 0-9, -) and a live roster assignment in its building.');
      if (!knownKind(r.kind)) throw new RoutineError('Unknown routine kind.');
      const norm = normalizeRoutineProviders(r.providers, !!kindOf(r).inline);
      if (!norm.ok) throw new RoutineError(norm.error);
      const saved = await upsertRoutine({ ...r, providers: norm.providers, brief: typeof body.brief === 'string' ? body.brief : undefined } as Parameters<typeof upsertRoutine>[0]);
      return Response.json({ routine: saved });
    }
    if (body.op === 'configure') return Response.json({ routine: await updateRoutineConfig(String(body.id || ''), { providers: body.providers, model: body.model }) });
    if (body.op === 'pause') return Response.json({ routine: await setPaused(String(body.id || ''), body.paused !== false) });
    if (body.op !== 'run') throw new RoutineError('Unknown op.');
    const provider = PROVIDERS.includes(body.provider) ? body.provider as Provider : undefined;
    const trigger = body.trigger === 'schedule' ? 'schedule' : 'manual';
    const run = await runRoutine(String(body.id || ''), { provider, model: body.model || undefined, trigger });
    return Response.json({ run: { id: run.id, status: run.status, agent: run.agent, model: run.model ?? null, result: run.result } });
  } catch (e) {
    const status = e instanceof RoutineError || e instanceof ModelError ? e.status : 500;
    return Response.json({ error: (e as Error).message }, { status });
  }
}
