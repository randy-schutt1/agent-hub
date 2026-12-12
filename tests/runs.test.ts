import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// Every test gets its own store (AGENT_HUB_HOME) and a fake claude CLI, so nothing touches real sessions.
const FAKE = path.resolve(__dirname, 'fake-cli.mjs');
let home: string, work: string;

async function freshModule() {
  vi.resetModules();
  return await import('@/lib/server/runs');
}
async function settle<T extends { status: string }>(listRuns: () => Promise<T[]>, ms = 15_000): Promise<T[]> {
  const end = Date.now() + ms;
  for (;;) {
    const runs = await listRuns();
    if (runs.every(r => r.status !== 'running')) return runs;
    if (Date.now() > end) throw new Error('runs did not settle: ' + JSON.stringify(runs));
    await new Promise(r => setTimeout(r, 50));
  }
}

beforeEach(async () => {
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-test-'));
  work = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-work-'));
  process.env.AGENT_HUB_HOME = home;
  process.env.AGENT_HUB_CLAUDE_BIN = FAKE;
  delete process.env.FAKE_MODE;
});
afterEach(async () => {
  await fsp.rm(home, { recursive: true, force: true });
  await fsp.rm(work, { recursive: true, force: true });
});

describe('run store', () => {
  it('overlapping starts and completion checks keep every record and its own result', async () => {
    const { startRun, listRuns } = await freshModule();
    const N = 25;
    const starts = Array.from({ length: N }, (_, i) =>
      startRun({ kind: 'message', agent: 'claude', buildingId: 'forge:agent-hub', cwd: work, sessionId: `s${i}`, agentId: `cc:s${i}`, text: `m${i}` }));
    const polls = Array.from({ length: 10 }, () => listRuns());
    const started = await Promise.all(starts);
    await Promise.all(polls);
    const runs = await settle(listRuns);
    expect(runs).toHaveLength(N);
    for (const s of started) {
      const r = runs.find(x => x.id === s.id)!;
      expect(r.status).toBe('done');
      expect(r.result).toBe(`ok:${s.text}`);           // each run kept its own output
      expect(r.newSessionId).toBe(r.sessionId);        // resumed its own session
      expect(r.agentId).toBe(`cc:${r.sessionId}`);     // attributed to the exact agent
    }
  });

  it('two module instances in one process (separate Next route bundles) share the queue', async () => {
    const a = await freshModule();
    const b = await freshModule();
    expect(a).not.toBe(b);
    await Promise.all(Array.from({ length: 10 }, (_, i) =>
      (i % 2 ? a : b).startRun({ kind: 'summon', agent: 'claude', buildingId: 'forge:agent-hub', cwd: work, text: `t${i}` })));
    const runs = await settle(a.listRuns);
    expect(runs).toHaveLength(10);
    expect(runs.every(r => r.status === 'done')).toBe(true);
  });

  it('an immediate spawn failure is recorded against the right run', async () => {
    const { startRun, listRuns } = await freshModule();
    const ok = await startRun({ kind: 'summon', agent: 'claude', buildingId: 'forge:agent-hub', cwd: work, text: 'fine' });
    process.env.AGENT_HUB_CLAUDE_BIN = path.join(work, 'no-such-cli');
    const bad = await startRun({ kind: 'summon', agent: 'claude', buildingId: 'forge:agent-hub', cwd: work, text: 'broken' });
    process.env.AGENT_HUB_CLAUDE_BIN = FAKE;
    const runs = await settle(listRuns);
    const b = runs.find(r => r.id === bad.id)!, o = runs.find(r => r.id === ok.id)!;
    expect(b.status).toBe('failed');
    expect(b.result).toMatch(/ENOENT/);
    expect(o.status).toBe('done');
  });

  it('a CLI that exits with garbage fails only its own run', async () => {
    const { startRun, listRuns } = await freshModule();
    process.env.FAKE_MODE = 'fail';
    const bad = await startRun({ kind: 'summon', agent: 'claude', buildingId: 'b', cwd: work, text: 'x' });
    delete process.env.FAKE_MODE;
    const runs = await settle(listRuns);
    expect(runs.find(r => r.id === bad.id)!.status).toBe('failed');
  });

  it('loads existing history written by v0.1/v0.2 (no agentId) and reconciles it', async () => {
    const old = [
      { id: 'old1', kind: 'summon', agent: 'claude', buildingId: 'forge:agent-hub', cwd: work, text: 'hello', startedAt: '2026-12-10T14:24:11.855Z', status: 'done', pid: 1, result: 'hello', newSessionId: 'abc' },
      { id: 'old2', kind: 'message', agent: 'claude', buildingId: 'forge:agent-hub', cwd: work, sessionId: 'abc', text: 'bye', startedAt: '2026-12-10T14:25:00.000Z', status: 'running', pid: 999999 },
    ];
    await fsp.mkdir(path.join(home, 'runs'), { recursive: true });
    await fsp.writeFile(path.join(home, 'runs.json'), JSON.stringify(old));
    await fsp.writeFile(path.join(home, 'runs', 'old2.out'), JSON.stringify({ is_error: false, result: 'bye', session_id: 'abc' }) + '\nSessionEnd hook failed: Hook cancelled\n');
    const { listRuns } = await freshModule();
    const runs = await listRuns();
    expect(runs.map(r => r.id)).toEqual(['old1', 'old2']);
    expect(runs[1]).toMatchObject({ status: 'done', result: 'bye' }); // dead pid → output parsed even with trailing hook log lines
  });

  it('an unreadable runs.json is set aside, not overwritten', async () => {
    await fsp.writeFile(path.join(home, 'runs.json'), '{ this is not json');
    const { listRuns } = await freshModule();
    expect(await listRuns()).toEqual([]);
    const aside = (await fsp.readdir(home)).filter(f => f.startsWith('runs.json.corrupt-'));
    expect(aside).toHaveLength(1);
    expect(await fsp.readFile(path.join(home, aside[0]), 'utf8')).toBe('{ this is not json');
  });

  it('waits for a lock held by another live process, and breaks one left by a dead process', async () => {
    const { listRuns, startRun } = await freshModule();
    const lock = path.join(home, 'runs.lock');
    // a live "other process" holds the lock for ~400 ms
    const other = spawn(process.execPath, ['-e', 'setTimeout(()=>{},600)']);
    await fsp.writeFile(lock, JSON.stringify({ pid: other.pid, at: Date.now() }));
    setTimeout(() => fs.rmSync(lock, { force: true }), 400);
    const t0 = Date.now();
    await startRun({ kind: 'summon', agent: 'claude', buildingId: 'b', cwd: work, text: 'after-wait' });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(350);
    other.kill();
    // a lock left behind by a process that no longer exists is broken immediately
    await fsp.writeFile(lock, JSON.stringify({ pid: 999999, at: Date.now() }));
    await startRun({ kind: 'summon', agent: 'claude', buildingId: 'b', cwd: work, text: 'after-stale' });
    const runs = await settle(listRuns);
    expect(runs.map(r => r.text).sort()).toEqual(['after-stale', 'after-wait']);
    expect(fs.existsSync(lock)).toBe(false);
  });
});
