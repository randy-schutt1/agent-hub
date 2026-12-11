import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentInfo } from '@/lib/server/sessions';
import type { Run } from '@/lib/server/runs';
import type { Roster } from '@/lib/server/roster';

let home: string;
beforeEach(async () => { home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-roster-')); process.env.AGENT_HUB_HOME = home; });
afterEach(async () => { await fsp.rm(home, { recursive: true, force: true }); });
async function mod() { vi.resetModules(); return await import('@/lib/server/roster'); }

const session = (p: Partial<AgentInfo> & { id: string; sessionId: string; kind: AgentInfo['kind'] }): AgentInfo => ({
  name: 'Free', role: 'x', cwd: '/w', buildingId: 'taqwa:hifdh-platform', state: 'idle', title: 't', last: '', updatedAt: new Date().toISOString(), ageSec: 1, ...p,
});
const run = (p: Partial<Run> & { id: string }): Run => ({
  kind: 'summon', agent: 'claude', buildingId: 'taqwa:hifdh-platform', cwd: '/w', text: '', startedAt: new Date(Date.now() - 60e3).toISOString(), status: 'done', ...p,
});

describe('roster operations', () => {
  it('creates agents with unique names and a fixed look', async () => {
    const { createAgent, readRoster } = await mod();
    const q = await createAgent({ name: 'Quinn', provider: 'claude', persona: 'Careful engineer.' });
    await expect(createAgent({ name: 'quinn' })).rejects.toThrow(/already a Quinn/);
    expect(q.look).toHaveLength(4);
    expect((await readRoster()).agents.map(a => a.name)).toEqual(['Quinn']);
  });

  it('keeps a short specialty for the Guild Hall line-up', async () => {
    const { createAgent, updateAgent } = await mod();
    const q = await createAgent({ name: 'Quinn', specialty: '  Frontend   engineering and much more text than fits ' });
    expect(q.specialty).toBe('Frontend engineering and');
    expect((await updateAgent(q.id, { specialty: 'Research' })).specialty).toBe('Research');
  });

  it('a role and a lead: no loops, no retired lead, reports move up when their lead retires', async () => {
    const { createAgent, updateAgent, retireAgent, readRoster } = await mod();
    const r = await createAgent({ name: 'Rashid', role: '  Career   orchestrator ' });
    const f = await createAgent({ name: 'Fahd', reportsTo: r.id });
    const z = await createAgent({ name: 'Zayd', reportsTo: f.id, role: 'Application specialist' });
    expect(r.role).toBe('Career orchestrator');
    await expect(updateAgent(r.id, { reportsTo: z.id })).rejects.toThrow(/loop/);
    await expect(updateAgent(z.id, { reportsTo: z.id })).rejects.toThrow(/loop/);
    await expect(updateAgent(z.id, { reportsTo: 'nobody' })).rejects.toThrow(/active agent/);
    await retireAgent(f.id);
    expect((await readRoster()).agents.find(a => a.id === z.id)!.reportsTo).toBe(r.id);
    expect((await updateAgent(z.id, { reportsTo: '', role: '' })).reportsTo).toBeUndefined();
    expect((await readRoster()).agents.find(a => a.id === z.id)!.role).toBeUndefined();
  });

  it('one agent works several projects; never twice in the same building', async () => {
    const { createAgent, reserveAssignment, readRoster } = await mod();
    const q = await createAgent({ name: 'Quinn', provider: 'claude' });
    await reserveAssignment(q.id, 'taqwa:hifdh-platform');
    await reserveAssignment(q.id, 'taqwa:quran-class-mastery', 'codex');
    await expect(reserveAssignment(q.id, 'taqwa:hifdh-platform')).rejects.toThrow(/already works there/);
    const a = (await readRoster()).agents[0];
    expect(a.assignments.map(s => [s.buildingId, s.provider])).toEqual([['taqwa:hifdh-platform', 'claude'], ['taqwa:quran-class-mastery', 'codex']]);
  });

  it('a session can be adopted by only one agent', async () => {
    const { createAgent, adoptSession } = await mod();
    const q = await createAgent({ name: 'Quinn' }), c = await createAgent({ name: 'Cleo' });
    const s = session({ id: 'cc:s1', sessionId: 's1', kind: 'claude' });
    await adoptSession(q.id, s);
    await expect(adoptSession(c.id, s)).rejects.toThrow(/belongs to Quinn/);
  });

  it('adoption follows the same one-assignment-per-project rule', async () => {
    const { createAgent, reserveAssignment, adoptSession } = await mod();
    const q = await createAgent({ name: 'Quinn' });
    await reserveAssignment(q.id, 'taqwa:hifdh-platform');
    await expect(adoptSession(q.id, session({ id: 'cc:s9', sessionId: 's9', kind: 'claude' }))).rejects.toThrow(/one assignment per project/);
  });

  it('retiring ends assignments and frees the name', async () => {
    const { createAgent, reserveAssignment, retireAgent, readRoster } = await mod();
    const q = await createAgent({ name: 'Quinn' });
    await reserveAssignment(q.id, 'taqwa:hifdh-platform');
    await retireAgent(q.id);
    const r = await readRoster();
    expect(r.agents[0].retiredAt).toBeTruthy();
    expect(r.agents[0].assignments.every(s => s.endedAt)).toBe(true);
    await expect(createAgent({ name: 'Quinn' })).resolves.toBeTruthy();
  });

  it('concurrent edits from separate module copies are all kept', async () => {
    const a = await mod(), b = await mod();
    await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).createAgent({ name: `Agent${i}` })));
    expect((await a.readRoster()).agents).toHaveLength(12);
  });
});

describe('binding and display', () => {
  it('binds an assignment to the session its summon created, and shows it under the roster name', async () => {
    const { bindAssignments, decorate } = await mod();
    const roster: Roster = { version: 1, agents: [{ id: 'q', name: 'Quinn', provider: 'claude', persona: '', look: ['#1', '#2', '#3', '#4'], createdAt: '', assignments: [
      { id: 'a1', buildingId: 'taqwa:hifdh-platform', provider: 'claude', origin: 'assigned', runId: 'r1', createdAt: '' },
    ] }] };
    const sessions = [session({ id: 'cc:new1', sessionId: 'new1', kind: 'claude', name: 'Zara' }), session({ id: 'cc:other', sessionId: 'other', kind: 'claude', name: 'Quinn' })];
    expect(bindAssignments(roster, [run({ id: 'r1', newSessionId: 'new1' })], sessions)).toBe(true);
    expect(roster.agents[0].assignments[0].sessionId).toBe('new1');
    const shown = decorate(sessions, roster);
    expect(shown[0]).toMatchObject({ name: 'Quinn', rosterId: 'q', assignmentId: 'a1', look: ['#1', '#2', '#3', '#4'] });
    expect(shown[1].name).toBe('Quinn oth'); // a freelancer can't borrow a roster name
    expect(shown[1].rosterId).toBeUndefined();
  });

  it('the same agent appears once per assignment, each on its own session', async () => {
    const { decorate } = await mod();
    const roster: Roster = { version: 1, agents: [{ id: 'q', name: 'Quinn', provider: 'claude', persona: '', look: ['#1', '#2', '#3', '#4'], createdAt: '', assignments: [
      { id: 'a1', buildingId: 'taqwa:hifdh-platform', provider: 'claude', origin: 'assigned', sessionId: 's1', createdAt: '' },
      { id: 'a2', buildingId: 'taqwa:arabic-learning', provider: 'codex', origin: 'assigned', sessionId: 's2', createdAt: '' },
    ] }] };
    const shown = decorate([session({ id: 'cc:s1', sessionId: 's1', kind: 'claude' }), session({ id: 'cx:s2', sessionId: 's2', kind: 'codex', buildingId: 'taqwa:arabic-learning' })], roster);
    expect(shown.map(s => [s.name, s.assignmentId, s.buildingId])).toEqual([['Quinn', 'a1', 'taqwa:hifdh-platform'], ['Quinn', 'a2', 'taqwa:arabic-learning']]);
  });

  it('Codex (no session id reported) binds to the oldest new Codex session in that folder', async () => {
    const { bindAssignments } = await mod();
    const roster: Roster = { version: 1, agents: [{ id: 'w', name: 'Walt', provider: 'codex', persona: '', look: ['#1', '#2', '#3', '#4'], createdAt: '', assignments: [
      { id: 'a1', buildingId: 'amanah:wdw-acquisition', provider: 'codex', origin: 'assigned', runId: 'r1', createdAt: '' },
    ] }] };
    const started = Date.now() - 30e3;
    const r = run({ id: 'r1', agent: 'codex', cwd: '/wdw', startedAt: new Date(started).toISOString() });
    const sessions = [
      session({ id: 'cx:before', sessionId: 'before', kind: 'codex', cwd: '/wdw', updatedAt: new Date(started - 60e3).toISOString() }),
      session({ id: 'cx:mine', sessionId: 'mine', kind: 'codex', cwd: '/wdw', updatedAt: new Date(started + 5e3).toISOString() }),
      session({ id: 'cx:later', sessionId: 'later', kind: 'codex', cwd: '/wdw', updatedAt: new Date(started + 20e3).toISOString() }),
    ];
    bindAssignments(roster, [r], sessions);
    expect(roster.agents[0].assignments[0].sessionId).toBe('mine');
  });

  it('an assigned session shows its last words, not its persona prompt, as its title', async () => {
    const { decorate, personaPrompt } = await mod();
    const roster: Roster = { version: 1, agents: [{ id: 'q', name: 'Quinn', provider: 'claude', persona: 'P.', look: ['#1', '#2', '#3', '#4'], createdAt: '', assignments: [
      { id: 'a1', buildingId: 'taqwa:hifdh-platform', provider: 'claude', origin: 'assigned', sessionId: 's1', createdAt: '' }] }] };
    const title = personaPrompt({ name: 'Quinn', persona: 'P.' }, 'Hifdh Platform').slice(0, 90);
    const [shown] = decorate([session({ id: 'cc:s1', sessionId: 's1', kind: 'claude', title, last: 'Ready when you are.' })], roster);
    expect(shown.title).toBe('Ready when you are.');
  });

  it('the persona prompt names the agent, the project, and the task', async () => {
    const { personaPrompt } = await mod();
    const p = personaPrompt({ name: 'Quinn', persona: 'Careful engineer.' }, 'Hifdh Platform', 'Fix the sync bug.');
    expect(p).toContain('You are Quinn');
    expect(p).toContain('Careful engineer.');
    expect(p).toContain('"Hifdh Platform"');
    expect(p).toContain('Fix the sync bug.');
    expect(personaPrompt({ name: 'Quinn', persona: '' }, 'X')).toMatch(/Introduce yourself/);
  });
});
