import 'server-only';
import { dispatch } from '../team';
import { lastJsonBlock } from '../../leads';
import type { Run } from '../runs';
import type { FinishCtx, FinishFail, FinishOk } from './types';

// A dawah manager's planning run ends with the team's dispatch JSON. Agent Hub checks every task
// (team.ts `dispatch`), starts what passes and writes the plan into the report. Shared by Naqib and Mudabbir.
export async function finishPlan(rt: { agentId: string; name: string; maxTasks: number }, r: Run, text: string, c: FinishCtx, what: string): Promise<FinishOk | FinishFail> {
  const parsed = lastJsonBlock(text);
  if ('error' in parsed) return { fail: `${rt.name} finished without a usable plan: ${parsed.error.replace('lead list', 'task list')}` };
  const plan = await dispatch(rt.agentId, parsed.json, { runId: r.id, kind: 'routine', maxTasks: rt.maxTasks });
  if ('error' in plan) return { fail: `${rt.name}’s plan couldn’t be used: ${plan.error}` };
  const started = plan.tasks.filter(t => t.state !== 'refused' && t.state !== 'failed');
  const refused = plan.tasks.filter(t => t.state === 'refused' || t.state === 'failed');
  const body = [
    `- Plan ${plan.id}: **${started.length} task${started.length === 1 ? '' : 's'}** handed out${refused.length ? `, ${refused.length} refused or failed to start` : ''}`,
    plan.brief ? `\n> ${plan.brief}` : '', '', '## Tasks',
    plan.tasks.length ? plan.tasks.map(t => `- ${t.i}. ${t.agentName ?? t.agent}: ${t.routineName ? `“${t.routineName}”` : `message “${(t.message || '').slice(0, 120)}”`}${t.after !== undefined ? ` (after ${t.after})` : ''} — **${t.state}**${t.reason ? `: ${t.reason}` : ''}`).join('\n') : '- None.',
    '', `## ${c.agentName}’s note`, '', parsed.report || '(no note)',
  ].join('\n');
  return { outcome: 'success', counts: { tasks: started.length, refused: refused.length }, body,
    summary: started.length ? `Planned ${started.length} ${what} task${started.length === 1 ? '' : 's'}${refused.length ? ` (${refused.length} refused)` : ''}` : 'Nothing to hand out' };
}
