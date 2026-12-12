import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Every Antigravity run Agent Hub starts (a message, a summon, an assignment) is locked to plan mode in the
// sandbox: web search only, no shell and no file edits. Its default mode runs shell commands without asking.

let home: string;
beforeEach(async () => {
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-agy-'));
  await fsp.mkdir(path.join(home, 'answers'));
  Object.assign(process.env, { AGENT_HUB_HOME: home, AGENT_HUB_AGY_BIN: path.resolve(__dirname, 'fake-agy.mjs'), FAKE_ANSWER_DIR: path.join(home, 'answers'), FAKE_ARGS_FILE: path.join(home, 'args'),
    AGENT_HUB_AGY_MODE: 'auto' }); // the old setting must no longer loosen anything
});
afterEach(async () => { delete process.env.AGENT_HUB_AGY_MODE; await fsp.rm(home, { recursive: true, force: true }); });

describe('Antigravity runs', () => {
  it.each(['message', 'summon'] as const)('a %s runs in plan mode in the sandbox, nothing else', async kind => {
    vi.resetModules();
    const { startRun, listRuns } = await import('@/lib/server/runs');
    await startRun({ kind, agent: 'antigravity', buildingId: 'taqwa:haitian-dawah', cwd: home, text: 'Hello, who are you?', ...(kind === 'message' ? { sessionId: 'conv-1' } : {}) });
    for (let i = 0; i < 100 && (await listRuns()).some(r => r.status === 'running'); i++) await new Promise(r => setTimeout(r, 30));
    const args = JSON.parse(await fsp.readFile(path.join(home, 'args.none'), 'utf8')) as string[];
    expect(args.filter(a => a === '--mode')).toHaveLength(1);
    expect(args[args.indexOf('--mode') + 1]).toBe('plan');
    expect(args).toContain('--sandbox');
    expect(args).not.toContain('auto');
    if (kind === 'message') expect(args[args.indexOf('--conversation') + 1]).toBe('conv-1');
  });

  it('when it tries a shell command and answers nothing, the reply says what was refused', async () => {
    vi.resetModules();
    const { startRun, listRuns } = await import('@/lib/server/runs');
    await startRun({ kind: 'message', agent: 'antigravity', buildingId: 'taqwa:haitian-dawah', cwd: home, text: 'Please run the shell command date.', sessionId: 'conv-1' });
    for (let i = 0; i < 100 && (await listRuns()).some(r => r.status === 'running'); i++) await new Promise(r => setTimeout(r, 30));
    const [r] = await listRuns();
    expect(r).toMatchObject({ status: 'done', result: 'Agent Hub runs Antigravity search-only, so it wasn’t allowed to use Bash; nothing ran.' });
  });
});
