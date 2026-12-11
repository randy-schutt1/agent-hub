import 'server-only';
import { snapshot } from '../jobpilot';
import { readRoster } from '../roster';
import { readShortlist } from '../shortlist';
import { dispatch, readInbox, readPlans, teamRoutines } from '../team';
import { readRoutines, type PlanRoutine } from '../routine-store';
import { listRuns } from '../runs';
import { lastJsonBlock } from '../../leads';
import { subtree, teamContract } from '../../team';
import { showTime } from '../../routine';
import { teamPrompt } from './prompt';
import type { Kind } from './types';

// Rashid, the orchestrator: reads where the team stands (who does what, each routine's last result,
// what finished since his last plan, JobPilot's pipeline, the shortlist) and answers with today's
// tasks. Agent Hub checks and starts them (team.ts `dispatch`); he never runs anything himself.

const TZ = 'America/New_York';

export const planKind: Kind<PlanRoutine> = {
  window: () => ({ lookbackDays: 2, overlapHours: 0 }),

  async prepare(rt, dir, write) {
    const [roster, { routines }, runs, inbox, plans, shortlist] = await Promise.all([readRoster(), readRoutines(), listRuns(), readInbox(rt.lastSuccessAt), readPlans(), readShortlist()]);
    const team = subtree(roster.agents, rt.agentId);
    await write('team.json', JSON.stringify(team.map(a => ({
      name: a.name, role: a.role ?? a.specialty ?? '', reportsTo: roster.agents.find(x => x.id === a.reportsTo)?.name ?? null,
      routines: routines.filter(x => x.agentId === a.id).map(x => {
        const last = [...runs].reverse().find(y => y.routine?.id === x.id);
        return { id: x.id, name: x.name, kind: x.kind, paused: !!x.paused, schedule: x.schedule?.enabled ? `daily ${x.schedule.time}` : null,
          lastRun: last ? { at: showTime(last.startedAt, TZ), status: last.status === 'running' ? 'running' : last.routine?.outcome ?? last.status, summary: last.routine?.summary ?? null } : null };
      }),
    })), null, 1), 'everyone on your team, their roles and routines, and each routine’s last run');
    await write('inbox.json', JSON.stringify(inbox.slice(-60).map(e => ({ at: showTime(e.at, TZ), agent: e.agentName, routine: e.routineName, status: e.status, summary: e.summary })), null, 1),
      'what finished since your last plan');
    await write('recent-plans.json', JSON.stringify(plans.plans.filter(p => p.by === rt.agentId).slice(-3).map(p => ({ at: showTime(p.createdAt, TZ), brief: p.brief,
      tasks: p.tasks.map(t => ({ agent: t.agentName ?? t.agent, routine: t.routineName, message: t.message, state: t.state, reason: t.reason, summary: t.summary })) })), null, 1), 'your last few plans and how each task went');
    try {
      const snap = await snapshot();
      const by = (k: (r: typeof snap.records[number]) => string) => snap.records.reduce<Record<string, number>>((m, r) => { const v = k(r) || '(none)'; m[v] = (m[v] ?? 0) + 1; return m; }, {});
      const saved = snap.records.filter(r => r.status === 'Saved');
      await write('pipeline.json', JSON.stringify({ byStatus: by(r => r.status), savedBySource: saved.reduce<Record<string, number>>((m, r) => { const v = r.source || '(none)'; m[v] = (m[v] ?? 0) + 1; return m; }, {}),
        shortlist: shortlist.items.reduce<Record<string, number>>((m, i) => { m[i.state] = (m[i.state] ?? 0) + 1; return m; }, {}) }, null, 1),
        'JobPilot pipeline counts (by status; Saved backlog by source) and the shortlist by state');
    } catch (e) {
      await write('pipeline.json', '{}', `EMPTY: JobPilot could not be read (${(e as Error).message}).`);
    }
    const me = roster.agents.find(a => a.id === rt.agentId);
    return { extra: me ? teamContract(me, roster.agents, await teamRoutines(), rt.maxTasks) : '' };
  },

  prompt: (rt, c) => teamPrompt(c, {
    rules: [
      'You plan and hand out work; you do none of it yourself and change nothing. Agent Hub checks every task you hand out and starts only what passes.',
      'Hand out only what today needs: skip a routine that just ran well, and don’t start the next step when the one before has nothing for it (for example, applying with an empty shortlist).',
    ],
    answer: `1. A short markdown note for Randy: what you're starting today and why, and anything he should do himself.
2. Then, last, the JSON block described under "Handing out work".

${c.extra ?? ''}`,
  }),

  async finish(rt, r, text, c) {
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `${rt.name} finished without a usable plan: ${parsed.error}` };
    const plan = await dispatch(rt.agentId, parsed.json, { runId: r.id, kind: 'routine', maxTasks: rt.maxTasks });
    if ('error' in plan) return { fail: `${rt.name}’s plan couldn’t be used: ${plan.error}` };
    const started = plan.tasks.filter(t => t.state !== 'refused' && t.state !== 'failed');
    const refused = plan.tasks.filter(t => t.state === 'refused' || t.state === 'failed');
    const body = [
      `- Plan ${plan.id}: **${started.length} task${started.length === 1 ? '' : 's'}** handed out${refused.length ? `, ${refused.length} refused or failed to start` : ''}`,
      plan.brief ? `\n> ${plan.brief}` : '',
      '', '## Tasks', plan.tasks.length ? plan.tasks.map(t => `- ${t.i}. ${t.agentName ?? t.agent}: ${t.routineName ? `routine “${t.routineName}”` : `message “${(t.message || '').slice(0, 120)}”`}${t.after !== undefined ? ` (after ${t.after})` : ''} — **${t.state}**${t.reason ? `: ${t.reason}` : ''}`).join('\n') : '- None today.',
      '', `## ${c.agentName}’s note`, '', parsed.report || '(no note)',
    ].join('\n');
    return { outcome: 'success', counts: { tasks: started.length, refused: refused.length }, body,
      summary: started.length ? `Planned ${started.length} task${started.length === 1 ? '' : 's'}${refused.length ? ` (${refused.length} refused)` : ''}` : 'Nothing to hand out today' };
  },
};
