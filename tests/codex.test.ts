import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { modelLabel } from '@/lib/models';

// Codex runs: the Agent Hub model setting reaches the CLI, and a refused or empty Codex turn is Failed,
// never Done. Uses tests/fake-codex.mjs in a temp store, so nothing touches real sessions or ~/.codex.
const FAKE = path.resolve(__dirname, 'fake-codex.mjs');
let home: string, work: string, argsFile: string;

async function freshModule() { vi.resetModules(); return await import('@/lib/server/runs'); }
async function settle<T extends { status: string }>(listRuns: () => Promise<T[]>, ms = 15_000): Promise<T[]> {
  const end = Date.now() + ms;
  for (;;) {
    const runs = await listRuns();
    if (runs.every(r => r.status !== 'running')) return runs;
    if (Date.now() > end) throw new Error('runs did not settle: ' + JSON.stringify(runs));
    await new Promise(r => setTimeout(r, 50));
  }
}
const args = async () => JSON.parse(await fsp.readFile(argsFile, 'utf8')) as string[];
const summon = (text = 'audit') => ({ kind: 'summon' as const, agent: 'codex' as const, buildingId: 'amanah:jobpilot', cwd: work, text });

beforeEach(async () => {
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-test-'));
  work = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-work-'));
  argsFile = path.join(home, 'args.json');
  Object.assign(process.env, { AGENT_HUB_HOME: home, AGENT_HUB_CODEX_BIN: FAKE, FAKE_ARGS_FILE: argsFile });
  for (const k of ['FAKE_MODE', 'AGENT_HUB_CODEX_MODEL', 'AGENT_HUB_CODEX_SANDBOX']) delete process.env[k];
});
afterEach(async () => {
  await fsp.rm(home, { recursive: true, force: true });
  await fsp.rm(work, { recursive: true, force: true });
});

describe('Codex model setting', () => {
  it('passes AGENT_HUB_CODEX_MODEL to a new run and records it as requested', async () => {
    process.env.AGENT_HUB_CODEX_MODEL = 'gpt-test-sol';
    const { startRun, listRuns } = await freshModule();
    const run = await startRun(summon('hello'));
    expect(run.model).toBe('gpt-test-sol');
    const [r] = await settle(listRuns);
    const a = await args();
    expect(a.slice(0, 2)).toEqual(['exec', '--json']);
    expect(a[a.indexOf('-m') + 1]).toBe('gpt-test-sol');
    expect(r.status).toBe('done');
    expect(r.result).toBe('ok:gpt-test-sol:hello');
    expect(r.newSessionId).toMatch(/^01a2-new-/); // taken from thread.started
  });

  it('passes the model and sandbox when resuming a session', async () => {
    Object.assign(process.env, { AGENT_HUB_CODEX_MODEL: 'gpt-test-sol', AGENT_HUB_CODEX_SANDBOX: 'read-only' });
    const { startRun, listRuns } = await freshModule();
    await startRun({ ...summon('again'), kind: 'message', sessionId: 'sess-1', agentId: 'cx:sess-1' });
    const [r] = await settle(listRuns);
    const a = await args();
    expect(a.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(a[a.indexOf('-m') + 1]).toBe('gpt-test-sol');
    expect(a[a.indexOf('-c') + 1]).toBe('sandbox_mode="read-only"');
    expect(a.slice(-2)).toEqual(['sess-1', 'again']);
    expect(r).toMatchObject({ status: 'done', newSessionId: 'sess-1', model: 'gpt-test-sol' });
  });

  it('without the setting, passes no -m (Codex uses its own config) and records no model', async () => {
    const { startRun, listRuns } = await freshModule();
    const run = await startRun(summon());
    await settle(listRuns);
    expect(await args()).not.toContain('-m');
    expect(run.model).toBeUndefined();
  });

  it('refuses an unknown sandbox value instead of starting', async () => {
    process.env.AGENT_HUB_CODEX_SANDBOX = 'wide-open';
    const { startRun, listRuns } = await freshModule();
    await expect(startRun(summon())).rejects.toThrow(/AGENT_HUB_CODEX_SANDBOX/);
    expect(await listRuns()).toHaveLength(0);
  });
});

describe('Codex failures are Failed, not Done', () => {
  it('model rejected by the account (error + turn.failed events) → Failed with the API message', async () => {
    Object.assign(process.env, { AGENT_HUB_CODEX_MODEL: 'gpt-6.2-astra', FAKE_MODE: 'model-rejected' });
    const { startRun, listRuns } = await freshModule();
    await startRun(summon());
    const [r] = await settle(listRuns);
    expect(r.status).toBe('failed');
    expect(r.result).toContain("The 'gpt-6.2-astra' model is not supported when using Codex with a ChatGPT account.");
    // v0.7.0: the rejected model is named and the fix is a per-run pick, not an .env edit; nothing switches silently
    expect(r.result).toMatch(/^Codex rejected model “gpt-6\.2-astra”: /);
    expect(r.result).toContain('nothing was switched automatically');
    expect(r.newSessionId).toMatch(/^01a2-new-/);
  });

  it('error written only to the log, no final answer → Failed with that error', async () => {
    Object.assign(process.env, { AGENT_HUB_CODEX_MODEL: 'gpt-6.2-astra', FAKE_MODE: 'log-error' });
    const { startRun, listRuns } = await freshModule();
    await startRun(summon());
    const [r] = await settle(listRuns);
    expect(r.status).toBe('failed');
    expect(r.result).toMatch(/^Codex rejected model “gpt-6\.2-astra”: The 'gpt-6\.2-astra' model is not supported/);
  });

  it('turn completes but there is no final answer → Failed', async () => {
    process.env.FAKE_MODE = 'no-answer';
    const { startRun, listRuns } = await freshModule();
    await startRun(summon());
    const [r] = await settle(listRuns);
    expect(r).toMatchObject({ status: 'failed', result: 'Codex finished without a final answer.' });
  });

  it('the exact log from the 2026-12-10 JobPilot run parses as Failed', async () => {
    const { parseCodexOutput } = await freshModule();
    const raw = [
      'Reading additional input from stdin...', 'OpenAI Codex v0.151.0', '--------', 'model: gpt-6.2-astra',
      'session id: 01a26179-ceac-7d90-a60e-b6833c56cf99', '--------', 'user', 'You are Salma, a named agent on my roster.',
      'warning: Model metadata for `gpt-6.2-astra` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.',
      '2026-12-10T19:41:42.909399Z ERROR rmcp::transport::worker: worker quit with fatal: Transport channel closed, when AuthRequired(AuthRequiredError { … })',
      'ERROR: {"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The \'gpt-6.2-astra\' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found","subreason":"model_not_in_accessible_catalog"}}',
    ].join('\n');
    const r = parseCodexOutput(raw, '');
    expect(r.status).toBe('failed');
    expect(r.result).toMatch(/^The 'gpt-6\.2-astra' model is not supported/);
  });

  it('a retried stream error followed by a completed turn is still Done', async () => {
    const { parseCodexOutput } = await freshModule();
    const ev = (e: object) => JSON.stringify(e);
    const raw = [ev({ type: 'thread.started', thread_id: 't1' }), ev({ type: 'turn.started' }), ev({ type: 'error', message: 'Reconnecting... 1/5' }),
      ev({ type: 'item.completed', item: { type: 'agent_message', text: 'report' } }), ev({ type: 'turn.completed', usage: {} })].join('\n');
    expect(parseCodexOutput(raw, 'report')).toEqual({ status: 'done', result: 'report', newSessionId: 't1' });
  });
});

describe('confirmed model', () => {
  it('a rejected turn does not confirm its model; a finished one does', async () => {
    vi.resetModules();
    const { codexTurns } = await import('@/lib/server/sessions');
    const ctx = (turn_id: string, model: string) => ({ type: 'turn_context', payload: { turn_id, model } });
    const done = (turn_id: string, error?: object) => ({ type: 'event_msg', payload: { type: 'task_complete', turn_id, ...(error ? { error } : {}) } });
    const rejected = { message: JSON.stringify({ type: 'error', error: { message: "The 'gpt-6.2-astra' model is not supported." } }) };
    expect(codexTurns([ctx('t1', 'gpt-6.2-astra'), done('t1', rejected)])).toEqual({ model: undefined, failure: "The 'gpt-6.2-astra' model is not supported.", unmatched: false });
    expect(codexTurns([ctx('t1', 'gpt-6.2-astra'), done('t1', rejected), ctx('t2', 'gpt-5.6-sol'), done('t2')])).toEqual({ model: 'gpt-5.6-sol', failure: undefined, unmatched: false });
  });

  it('a finished turn whose context is not in the slice read is flagged, so the whole log gets read', async () => {
    vi.resetModules();
    const { codexTurns } = await import('@/lib/server/sessions');
    const done = { type: 'event_msg', payload: { type: 'task_complete', turn_id: 't9' } };
    expect(codexTurns([done])).toEqual({ model: undefined, failure: undefined, unmatched: true });
  });

  it('Roster Book label: requested until the session confirms', () => {
    expect(modelLabel({ status: 'running', model: 'gpt-5.6-sol' }, 'gpt-6.2-astra')).toBe('gpt-5.6-sol (requested)');
    expect(modelLabel({ status: 'failed', model: 'gpt-6.2-astra' }, null)).toBe('gpt-6.2-astra (requested)');
    expect(modelLabel({ status: 'done', model: 'gpt-5.6-sol' }, null)).toBe('gpt-5.6-sol (requested)');
    expect(modelLabel({ status: 'done', model: 'gpt-5.6-sol' }, 'gpt-5.6-sol')).toBe('gpt-5.6-sol');
    // a different model is never shown quietly (v0.7.0: was 'b (requested a)')
    expect(modelLabel({ status: 'done', model: 'a' }, 'b')).toBe('⚠ ran b, not requested a');
    expect(modelLabel({ status: 'running' }, null)).toBe('CLI default (requested)');
    expect(modelLabel(null, 'claude-opus-5-5')).toBe('claude-opus-5-5');
  });
});

describe('records from before the fix', () => {
  it('a Codex run stored as Done from an error log is re-checked once and becomes Failed', async () => {
    const { listRuns } = await freshModule();
    const id = 'old00001';
    await fsp.mkdir(path.join(home, 'runs'), { recursive: true });
    await fsp.writeFile(path.join(home, 'runs', id + '.out'), 'OpenAI Codex v0.151.0\nERROR: {"type":"error","status":400,"error":{"message":"The \'gpt-6.2-astra\' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found"}}\n');
    await fsp.writeFile(path.join(home, 'runs.json'), JSON.stringify([{ ...summon(), id, startedAt: new Date().toISOString(), status: 'done', pid: 999999, result: 'der you are running in.' }]));
    const [r] = await listRuns();
    expect(r).toMatchObject({ status: 'failed', checked: true });
    expect(r.result).toMatch(/^The 'gpt-6\.2-astra' model is not supported/);
  });
});
