import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  addFallbackProvider, allowedProvidersFor, moveProvider, normalizeRoutineProviders,
  providerCounts, removeProvider, setPrimaryProvider,
} from '@/lib/balance';
import { parseAgyModels } from '@/lib/server/modelpick';

const ENV = ['AGENT_HUB_HOME', 'AGENT_HUB_AGY_MODEL', 'AGENT_HUB_AGY_BIN'];
let home: string;

beforeEach(async () => {
  for (const k of ENV) delete process.env[k];
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-balance-'));
  process.env.AGENT_HUB_HOME = home;
});
afterEach(async () => {
  for (const k of ENV) delete process.env[k];
  await fsp.rm(home, { recursive: true, force: true });
});

async function fresh() {
  vi.resetModules();
  return {
    roster: await import('@/lib/server/roster'),
    routines: await import('@/lib/server/routines'),
    pick: await import('@/lib/server/modelpick'),
    rosterRoute: await import('@/app/api/roster/route'),
    routinesRoute: await import('@/app/api/routines/route'),
  };
}

describe('balance pure helpers', () => {
  it('counts active routines, paused routines, fallbacks, assignments and agent defaults per CLI', () => {
    const counts = providerCounts(
      [
        { provider: 'claude', assignments: [{ provider: 'claude' }] },
        { provider: 'codex', assignments: [{ provider: 'codex' }, { provider: 'antigravity' }] },
        { provider: 'antigravity', assignments: [] },
      ],
      [
        { providers: ['claude', 'codex'] },
        { providers: ['codex', 'claude', 'gemini'] },
        { providers: ['antigravity', 'claude'] },
        { providers: ['claude', 'codex'], paused: true },
      ],
    );
    expect(counts.claude).toMatchObject({ routines: 1, pausedRoutines: 1, fallbacks: 2, assignments: 1, agents: 1 });
    expect(counts.codex).toMatchObject({ routines: 1, pausedRoutines: 0, fallbacks: 1, assignments: 1, agents: 1 });
    expect(counts.antigravity).toMatchObject({ routines: 1, pausedRoutines: 0, fallbacks: 0, assignments: 1, agents: 1 });
    expect(counts.gemini).toMatchObject({ routines: 0, pausedRoutines: 0, fallbacks: 1, assignments: 0, agents: 0 });
  });

  it('validates routine providers and refuses Antigravity for non-inline routines', () => {
    expect(allowedProvidersFor(true)).toEqual(['claude', 'codex', 'antigravity', 'gemini']);
    expect(allowedProvidersFor(false)).toEqual(['claude', 'codex', 'gemini']);
    expect(normalizeRoutineProviders(['claude', 'codex', 'claude'], false)).toEqual({ ok: true, providers: ['claude', 'codex'] });
    expect(normalizeRoutineProviders(['antigravity', 'claude'], true)).toEqual({ ok: true, providers: ['antigravity', 'claude'] });
    expect(normalizeRoutineProviders(['antigravity'], false)).toEqual({
      ok: false,
      error: expect.stringMatching(/inline/i),
    });
    expect(normalizeRoutineProviders([], true)).toEqual({ ok: false, error: expect.stringMatching(/at least one/i) });
    expect(normalizeRoutineProviders(['bogus'], true)).toEqual({ ok: false, error: expect.stringMatching(/Unknown CLI/i) });
  });

  it('edits primary and fallback chains cleanly without duplicates or empty lists', () => {
    expect(setPrimaryProvider(['claude', 'codex'], 'codex', false)).toEqual(['codex', 'claude']);
    expect(setPrimaryProvider(['claude'], 'antigravity', true)).toEqual(['antigravity', 'claude']);
    expect(setPrimaryProvider(['claude'], 'antigravity', false)).toEqual(['claude']);
    expect(addFallbackProvider(['claude'], 'codex', false)).toEqual(['claude', 'codex']);
    expect(addFallbackProvider(['claude', 'codex'], 'codex', false)).toEqual(['claude', 'codex']);
    expect(moveProvider(['claude', 'codex', 'antigravity'], 2, -1)).toEqual(['claude', 'antigravity', 'codex']);
    expect(moveProvider(['claude', 'codex'], 1, -1)).toEqual(['codex', 'claude']);
    expect(removeProvider(['claude', 'codex'], 'codex')).toEqual(['claude']);
    expect(removeProvider(['claude'], 'claude')).toEqual(['claude']);
  });

  it('parses `agy models` tab-separated output and ignores status noise', () => {
    const out = parseAgyModels([
      'Fetching available models...',
      'gemini-4-neon-high\tGemini 4 Neon (High)',
      'gemini-4-carbon-high\tGemini 4 Carbon (High)',
      'gemini-4-neon-high\tDuplicate',
      '--bad-flag\tBad',
      '',
    ].join('\n'));
    expect(out).toEqual([
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
      { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
    ]);
  });
});

describe('assignment provider switching and routine configuration', () => {
  it('switching an assignment CLI preserves prior sessions in alt and restores them when switching back', async () => {
    const { roster } = await fresh();
    const a = await roster.createAgent({ name: 'Murshid', provider: 'claude' });
    const { assignment } = await roster.reserveAssignment(a.id, 'taqwa:haitian-dawah', 'claude');
    await roster.attachRun(a.id, assignment.id, 'run-1', 'cc-session-1');

    // Switch Claude → Codex (no prior Codex session)
    const s1 = await roster.setAssignmentProvider(a.id, assignment.id, 'codex');
    expect(s1.provider).toBe('codex');
    expect(s1.sessionId).toBeUndefined();
    expect(s1.runId).toBeUndefined();
    expect(s1.alt).toEqual({ claude: 'cc-session-1' });

    // Next Codex run binds directly to s.sessionId via setAltSession
    await roster.setAltSession(a.id, assignment.id, 'codex', 'cx-session-1');
    const afterBind = (await roster.readRoster()).agents[0].assignments[0];
    expect(afterBind.sessionId).toBe('cx-session-1');
    expect(afterBind.alt).toEqual({ claude: 'cc-session-1' });

    // Switch back Codex → Claude: restores cc-session-1 and keeps cx-session-1 in alt
    const s2 = await roster.setAssignmentProvider(a.id, assignment.id, 'claude');
    expect(s2.provider).toBe('claude');
    expect(s2.sessionId).toBe('cc-session-1');
    expect(s2.alt).toEqual({ codex: 'cx-session-1' });

    // Both sessions remain owned by Murshid
    expect(roster.assignmentKeys(s2)).toEqual(['cc:cc-session-1', 'cx:cx-session-1']);
  });

  it('supports Antigravity default model on agents and resolves routine → agent → hub defaults', async () => {
    process.env.AGENT_HUB_AGY_MODEL = 'gemini-4-carbon-high';
    const { roster, pick } = await fresh();
    const a = await roster.createAgent({ name: 'Rahhal', provider: 'antigravity', models: { antigravity: 'gemini-4-neon-high' } });
    expect(a.models).toEqual({ antigravity: 'gemini-4-neon-high' });
    expect(await pick.modelFields('antigravity', 'gemini-4-hydrogen-high', a.models)).toEqual({ model: 'gemini-4-hydrogen-high', modelSource: 'run' });
    expect(await pick.modelFields('antigravity', undefined, a.models)).toEqual({ model: 'gemini-4-neon-high', modelSource: 'agent' });
    const cleared = await roster.updateAgent(a.id, { models: { antigravity: '' } });
    expect(cleared.models).toBeUndefined();
    expect(await pick.modelFields('antigravity', undefined, cleared.models)).toEqual({ model: 'gemini-4-carbon-high', modelSource: 'hub' });
  });

  it('reconfigures routine providers and model via API while enforcing inline constraints and keeping lastSuccessAt', async () => {
    const { roster, routines, rosterRoute, routinesRoute } = await fresh();
    const nura = await roster.createAgent({ name: 'Nura', provider: 'codex' });
    const nAsg = (await roster.reserveAssignment(nura.id, 'amanah:jobpilot', 'codex')).assignment;
    await routines.upsertRoutine({
      id: 'nura-jobpilot', name: 'Daily job search', kind: 'jobpilot-leads',
      agentId: nura.id, assignmentId: nAsg.id, buildingId: 'amanah:jobpilot',
      providers: ['codex', 'claude'], benchmarks: [], maxLeads: 10, lookbackDays: 7, overlapHours: 12, payTarget: 140000, source: 'Nura',
      brief: '# Brief',
    });
    await routines.withRoutines(r => { r.routines[0].lastSuccessAt = '2026-12-10T12:00:00.000Z'; });

    const murshid = await roster.createAgent({ name: 'Murshid', provider: 'claude' });
    const mAsg = (await roster.reserveAssignment(murshid.id, 'taqwa:haitian-dawah', 'claude')).assignment;
    await routines.upsertRoutine({
      id: 'murshid-strategy', name: 'Teaching arc', kind: 'dawah-strategy',
      agentId: murshid.id, assignmentId: mAsg.id, buildingId: 'taqwa:haitian-dawah',
      providers: ['claude'], brief: '# Strategy',
    });

    const headers = { host: 'localhost', 'x-agent-hub': '1', 'content-type': 'application/json' };

    // Non-inline routine (jobpilot-leads) refuses Antigravity
    const bad = await routinesRoute.POST(new Request('http://localhost/api/routines', {
      method: 'POST', headers,
      body: JSON.stringify({ op: 'configure', id: 'nura-jobpilot', providers: ['antigravity', 'codex'] }),
    }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/inline/i);

    // Non-inline routine accepts switching Codex → Claude with Codex fallback, preserving lastSuccessAt
    const okNura = await routinesRoute.POST(new Request('http://localhost/api/routines', {
      method: 'POST', headers,
      body: JSON.stringify({ op: 'configure', id: 'nura-jobpilot', providers: ['claude', 'codex'] }),
    }));
    expect(okNura.status).toBe(200);
    const nuraRt = (await okNura.json()).routine;
    expect(nuraRt.providers).toEqual(['claude', 'codex']);
    expect(nuraRt.lastSuccessAt).toBe('2026-12-10T12:00:00.000Z');

    // Inline routine (dawah-strategy) accepts Antigravity primary + Claude fallback + Antigravity model
    const okMurshid = await routinesRoute.POST(new Request('http://localhost/api/routines', {
      method: 'POST', headers,
      body: JSON.stringify({ op: 'configure', id: 'murshid-strategy', providers: ['antigravity', 'claude'], model: 'gemini-4-neon-high' }),
    }));
    expect(okMurshid.status).toBe(200);
    expect((await okMurshid.json()).routine).toMatchObject({ providers: ['antigravity', 'claude'], model: 'gemini-4-neon-high' });

    // Assignment provider switch via /api/roster POST { op: 'set-provider' }
    const sw = await rosterRoute.POST(new Request('http://localhost/api/roster', {
      method: 'POST', headers,
      body: JSON.stringify({ op: 'set-provider', agentId: murshid.id, assignmentId: mAsg.id, provider: 'antigravity' }),
    }));
    expect(sw.status).toBe(200);
    expect((await sw.json()).assignment.provider).toBe('antigravity');

    // Summaries expose inline flag and model
    const sums = await routines.routineSummaries();
    expect(sums.find(x => x.id === 'nura-jobpilot')).toMatchObject({ inline: false, model: null });
    expect(sums.find(x => x.id === 'murshid-strategy')).toMatchObject({ inline: true, model: 'gemini-4-neon-high' });
  });
});
