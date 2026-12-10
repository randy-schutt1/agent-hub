import { describe, expect, it } from 'vitest';
import { activeMessageFor, agentKey, pendingSummons, runTarget, type RunLike } from '@/lib/attribution';

const B = 'forge:agent-hub';
const A_ID = agentKey('claude', 'sess-a'), B_ID = agentKey('claude', 'sess-b');
const msg = (id: string, to: string, sessionId: string, status: RunLike['status'] = 'running'): RunLike =>
  ({ id, kind: 'message', agent: 'claude', buildingId: B, sessionId, agentId: to, status });

describe('message attribution', () => {
  it('a message to A shows only on A, even with two sessions in one building', () => {
    const runs = [msg('r1', A_ID, 'sess-a')];
    expect(activeMessageFor(runs, A_ID)?.id).toBe('r1');
    expect(activeMessageFor(runs, B_ID)).toBeUndefined();
  });

  it('simultaneous messages to A and B stay with their own avatar (either order)', () => {
    for (const runs of [[msg('ra', A_ID, 'sess-a'), msg('rb', B_ID, 'sess-b')], [msg('rb', B_ID, 'sess-b'), msg('ra', A_ID, 'sess-a')]]) {
      expect(activeMessageFor(runs, A_ID)?.id).toBe('ra');
      expect(activeMessageFor(runs, B_ID)?.id).toBe('rb');
    }
  });

  it('finished runs are not shown as active work', () => {
    expect(activeMessageFor([msg('r1', A_ID, 'sess-a', 'done')], A_ID)).toBeUndefined();
  });

  it('records written before agentId existed attribute by provider + session', () => {
    const old: RunLike = { id: 'old', kind: 'message', agent: 'codex', buildingId: B, sessionId: 'x1', status: 'running' };
    expect(runTarget(old)).toBe('cx:x1');
    expect(activeMessageFor([old], 'cx:x1')?.id).toBe('old');
    expect(activeMessageFor([old], 'cc:x1')).toBeUndefined(); // same session id, different provider
  });
});

describe('summons', () => {
  const summon: RunLike = { id: 's1', kind: 'summon', agent: 'antigravity', buildingId: B, status: 'running' };

  it('a pending summon never appears as work on an existing avatar', () => {
    expect(runTarget(summon)).toBeNull();
    expect(activeMessageFor([summon], A_ID)).toBeUndefined();
    expect(activeMessageFor([summon], B_ID)).toBeUndefined();
  });

  it('is pending at its building until its new session is on screen', () => {
    expect(pendingSummons([summon], B).map(r => r.id)).toEqual(['s1']);
    expect(pendingSummons([summon], 'taqwa:hifdh-platform')).toEqual([]);
    const known = { ...summon, newSessionId: 'conv-9' };
    expect(pendingSummons([known], B, new Set())).toHaveLength(1);
    expect(pendingSummons([known], B, new Set([agentKey('antigravity', 'conv-9')]))).toHaveLength(0);
  });
});
