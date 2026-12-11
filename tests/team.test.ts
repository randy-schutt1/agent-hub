import { describe, expect, it } from 'vitest';
import { checkTasks, managers, parseDispatch, subtree, teamContract, wouldCycle, type TeamAgent, type TeamRoutine } from '@/lib/team';

// The team tree and the dispatch check: the model proposes tasks, this decides what may run.
const A: TeamAgent[] = [
  { id: 'r', name: 'Rashid', role: 'Career orchestrator' },
  { id: 'f', name: 'Fahd', reportsTo: 'r', role: 'Hunter lead' },
  { id: 'n', name: 'Nura', reportsTo: 'f', role: 'Job scout' },
  { id: 'b', name: 'Basira', reportsTo: 'f', role: 'Job curator' },
  { id: 'z', name: 'Zayd', reportsTo: 'f', role: 'Application specialist' },
  { id: 's', name: 'Salma' },
  { id: 'old', name: 'Old', reportsTo: 'f', retiredAt: '2026-12-01' },
];
const R: TeamRoutine[] = [
  { id: 'nura-jobpilot', name: 'Daily job search', agentId: 'n', kind: 'jobpilot-leads' },
  { id: 'basira-curate', name: 'Shortlist', agentId: 'b', kind: 'jobpilot-curate' },
  { id: 'zayd-apply', name: 'Apply', agentId: 'z', kind: 'jobpilot-apply' },
  { id: 'fahd-outreach', name: 'Outreach drafts', agentId: 'f', kind: 'outreach-drafts', paused: true },
  { id: 'salma-x', name: 'Audit', agentId: 's', kind: 'jobpilot-leads' },
];
const ok = (c: ReturnType<typeof checkTasks>) => c.map(x => (x.ok ? `ok:${x.agentName}${x.routineId ? `/${x.routineId}` : ''}` : `no:${x.reason}`));

describe('team tree', () => {
  it('subtree is everyone below, never the lead itself or retired agents', () => {
    expect(subtree(A, 'r').map(a => a.name)).toEqual(['Fahd', 'Nura', 'Basira', 'Zayd']);
    expect(subtree(A, 'f').map(a => a.name)).toEqual(['Nura', 'Basira', 'Zayd']);
    expect(subtree(A, 'z')).toEqual([]);
  });
  it('no loops, no self-management', () => {
    expect(wouldCycle(A, 'r', 'z')).toBe(true);   // Rashid under Zayd: Zayd is below Rashid
    expect(wouldCycle(A, 'f', 'f')).toBe(true);
    expect(wouldCycle(A, 's', 'r')).toBe(false);
    expect(managers(A, 'z').map(a => a.name)).toEqual(['Fahd', 'Rashid']);
  });
});

describe('dispatch check', () => {
  it('starts routines and messages for the team; refuses outsiders, paused routines, other agents’ routines', () => {
    const p = parseDispatch({ brief: 'Today', tasks: [
      { agent: 'Nura', routine: 'nura-jobpilot' },
      { agent: 'basira', routine: 'Shortlist', after: 0 },
      { agent: 'Zayd', routine: 'zayd-apply', after: 1, note: 'Florida first' },
      { agent: 'Fahd', routine: 'fahd-outreach' },
      { agent: 'Salma', routine: 'salma-x' },
      { agent: 'Zayd', routine: 'nura-jobpilot' },
      { agent: 'Fahd', message: 'Check in with Basira' },
      { agent: 'Rashid', message: 'me' },
    ] });
    if ('error' in p) throw new Error(p.error);
    expect(ok(checkTasks(p.dispatch.tasks, { senderId: 'r', agents: A, routines: R }))).toEqual([
      'ok:Nura/nura-jobpilot', 'ok:Basira/basira-curate', 'ok:Zayd/zayd-apply',
      'no:Fahd’s “Outreach drafts” is paused.', 'no:“Salma” isn’t on your team.', 'no:Zayd has no routine “nura-jobpilot”.',
      'ok:Fahd', 'no:“Rashid” isn’t on your team.',
    ]);
  });
  it('a lead only reaches its own reports', () => {
    expect(ok(checkTasks([{ agent: 'Fahd', message: 'x' }, { agent: 'Zayd', routine: 'zayd-apply' }], { senderId: 'f', agents: A, routines: R })))
      .toEqual(['no:“Fahd” isn’t on your team.', 'ok:Zayd/zayd-apply']);
  });
  it('"after" must point at an earlier task that was accepted', () => {
    const t = [{ agent: 'Salma', routine: 'salma-x' }, { agent: 'Nura', routine: 'nura-jobpilot', after: 0 }, { agent: 'Zayd', routine: 'zayd-apply', after: 5 }, { agent: 'Basira', routine: 'basira-curate', after: 3 }];
    expect(ok(checkTasks(t, { senderId: 'r', agents: A, routines: R }))).toEqual([
      'no:“Salma” isn’t on your team.', 'no:It waits on task 0, which was refused.', 'no:"after": 5 must point at an earlier task.', 'no:"after": 3 must point at an earlier task.']);
  });
  it('one of routine/message, no repeats, a task limit, message length', () => {
    const t = [{ agent: 'Nura' }, { agent: 'Nura', routine: 'nura-jobpilot', message: 'x' }, { agent: 'Nura', routine: 'nura-jobpilot' }, { agent: 'Nura', routine: 'nura-jobpilot' }, { agent: 'Zayd', message: 'x'.repeat(2001) }, { agent: 'Zayd', message: 'ok' }];
    expect(ok(checkTasks(t, { senderId: 'r', agents: A, routines: R, maxTasks: 5 }))).toEqual([
      'no:A task needs exactly one of "routine" or "message".', 'no:A task needs exactly one of "routine" or "message".', 'ok:Nura/nura-jobpilot',
      'no:“Daily job search” is already in this plan.', 'no:The message is over 2000 characters.', 'no:Over the limit of 5 tasks per plan.']);
  });
  it('a block without a tasks list is not a dispatch', () => {
    expect(parseDispatch({ leads: [] })).toEqual({ error: 'The JSON block has no "tasks" list.' });
  });
  it('the contract lists the team and its routine ids', () => {
    const c = teamContract(A[0], A, R);
    expect(c).toMatch(/- Nura \(reports to Fahd\): Job scout\. Routines: "nura-jobpilot" \(Daily job search\)/);
    expect(c).toMatch(/"fahd-outreach" \(Outreach drafts, paused\)/);
    expect(c).not.toMatch(/Salma/);
  });
});
