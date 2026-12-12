import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isModelId, modelLabel, modelMismatch, ranModelFrom, resolveModel } from '@/lib/models';

const FAKE = path.resolve(__dirname, 'fake-cli.mjs');
const CATALOG = path.resolve(__dirname, 'fake-codex-catalog.mjs');
const FAKE_AGY = path.resolve(__dirname, 'fake-agy.mjs');
const ENV = ['AGENT_HUB_HOME', 'AGENT_HUB_CLAUDE_BIN', 'AGENT_HUB_CODEX_BIN', 'AGENT_HUB_AGY_BIN', 'AGENT_HUB_CLAUDE_MODEL', 'AGENT_HUB_CODEX_MODEL', 'AGENT_HUB_GEMINI_MODEL', 'AGENT_HUB_AGY_MODEL', 'FAKE_MODE', 'FAKE_RAN_MODEL', 'FAKE_ARGS_FILE'];
let home: string, work: string;
beforeEach(async () => {
  for (const k of ENV) delete process.env[k];
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-models-'));
  work = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-models-w-'));
  Object.assign(process.env, { AGENT_HUB_HOME: home, AGENT_HUB_CLAUDE_BIN: FAKE, AGENT_HUB_CODEX_BIN: CATALOG, AGENT_HUB_AGY_BIN: FAKE_AGY, FAKE_ARGS_FILE: path.join(home, 'args.json') });
});
afterEach(async () => { for (const k of ENV) delete process.env[k]; await fsp.rm(home, { recursive: true, force: true }); await fsp.rm(work, { recursive: true, force: true }); });
async function fresh() { vi.resetModules(); return { runs: await import('@/lib/server/runs'), pick: await import('@/lib/server/modelpick'), roster: await import('@/lib/server/roster') }; }
async function settle(listRuns: () => Promise<{ id: string; status: string }[]>, id: string) {
  for (let i = 0; i < 200; i++) { const r = (await listRuns()).find(x => x.id === id); if (r && r.status !== 'running') return r; await new Promise(res => setTimeout(res, 25)); }
  throw new Error('run did not settle');
}
const argv = async () => JSON.parse(await fsp.readFile(path.join(home, 'args.json'), 'utf8')) as string[];

describe('which model a run asks for', () => {
  it('per-run choice, then agent default, then Agent Hub default, then the CLI default', () => {
    expect(resolveModel('run-m', 'agent-m', 'hub-m')).toEqual({ model: 'run-m', source: 'run' });
    expect(resolveModel('', 'agent-m', 'hub-m')).toEqual({ model: 'agent-m', source: 'agent' });
    expect(resolveModel(undefined, null, 'hub-m')).toEqual({ model: 'hub-m', source: 'hub' });
    expect(resolveModel(undefined, undefined, undefined)).toEqual({ source: 'cli' });
  });

  it('only safe model ids reach a command line', () => {
    for (const ok of ['claude-opus-5-5', 'opus', 'gpt-6.2-astra', 'gemini-2.5-pro', 'models/gemini-x', 'org/model@v1']) expect(isModelId(ok)).toBe(true);
    for (const bad of ['', '-x', '--dangerously-skip-permissions', 'a b', 'x;rm', 'a'.repeat(81)]) expect(isModelId(bad)).toBe(false);
  });
});

describe('which model actually ran', () => {
  it('reads the CLI report: the requested model if present, else the one with the most output', () => {
    expect(ranModelFrom({ 'claude-opus-5-5': { outputTokens: 5 }, helper: { outputTokens: 50 } }, 'claude-opus-5-5')).toBe('claude-opus-5-5');
    expect(ranModelFrom({ a: { outputTokens: 5 }, b: { outputTokens: 50 } }, 'x')).toBe('b');
    expect(ranModelFrom({ 'gemini-2.5-pro': { tokens: { candidates: 9 } } }, undefined)).toBe('gemini-2.5-pro');
    expect(ranModelFrom(undefined, 'x')).toBeUndefined();
  });

  it('an alias matches its full id; a different model is a mismatch, shown loudly', () => {
    expect(modelMismatch('opus', 'claude-opus-5-5')).toBe(false);
    expect(modelMismatch('gpt-6.2-sol', 'gpt-6.2-astra')).toBe(true);
    expect(modelLabel({ status: 'done', model: 'claude-opus-5-5', ranModel: 'claude-sonnet-5-5' }, null)).toBe('⚠ ran claude-sonnet-5-5, not requested claude-opus-5-5');
    expect(modelLabel({ status: 'running', model: 'claude-opus-5-5', modelSource: 'agent' }, null)).toBe('claude-opus-5-5 (requested, agent default)');
  });
});

describe('runs', () => {
  it('a per-run model becomes the --model flag and is recorded, with what ran', async () => {
    const { runs } = await fresh();
    const r = await runs.startRun({ kind: 'summon', agent: 'claude', buildingId: 'b', cwd: work, text: 'hi', model: 'claude-opus-5-5', modelSource: 'run' });
    const done = await settle(runs.listRuns, r.id) as Awaited<ReturnType<typeof runs.listRuns>>[number];
    expect(await argv()).toEqual(expect.arrayContaining(['--model', 'claude-opus-5-5']));
    expect(done).toMatchObject({ status: 'done', model: 'claude-opus-5-5', modelSource: 'run', ranModel: 'claude-opus-5-5' });
  });

  it('with no choice anywhere there is no flag: the CLI uses its own default', async () => {
    const { runs } = await fresh();
    const r = await runs.startRun({ kind: 'summon', agent: 'claude', buildingId: 'b', cwd: work, text: 'hi' });
    await settle(runs.listRuns, r.id);
    expect(await argv()).not.toContain('--model');
    expect(r).toMatchObject({ modelSource: 'cli' });
  });

  it('Agent Hub’s default applies when the run and agent don’t choose', async () => {
    process.env.AGENT_HUB_CLAUDE_MODEL = 'claude-sonnet-5-5';
    const { runs } = await fresh();
    const r = await runs.startRun({ kind: 'summon', agent: 'claude', buildingId: 'b', cwd: work, text: 'hi' });
    await settle(runs.listRuns, r.id);
    expect(await argv()).toEqual(expect.arrayContaining(['--model', 'claude-sonnet-5-5']));
    expect(r).toMatchObject({ model: 'claude-sonnet-5-5', modelSource: 'hub' });
  });

  it('a silent switch by the CLI is recorded as what ran, never hidden', async () => {
    process.env.FAKE_RAN_MODEL = 'claude-sonnet-5-5';
    const { runs } = await fresh();
    const r = await runs.startRun({ kind: 'summon', agent: 'claude', buildingId: 'b', cwd: work, text: 'hi', model: 'claude-opus-5-5', modelSource: 'run' });
    const done = await settle(runs.listRuns, r.id) as Awaited<ReturnType<typeof runs.listRuns>>[number];
    expect(done.ranModel).toBe('claude-sonnet-5-5');
    expect(modelLabel(done, null)).toBe('⚠ ran claude-sonnet-5-5, not requested claude-opus-5-5');
  });

  it('a model the CLI rejects fails the run with its error, naming the model', async () => {
    process.env.FAKE_MODE = 'model-rejected';
    const { runs } = await fresh();
    const r = await runs.startRun({ kind: 'summon', agent: 'claude', buildingId: 'b', cwd: work, text: 'hi', model: 'claude-nope-9', modelSource: 'run' });
    const done = await settle(runs.listRuns, r.id) as Awaited<ReturnType<typeof runs.listRuns>>[number];
    expect(done.status).toBe('failed');
    expect(done.result).toMatch(/^Claude rejected model “claude-nope-9”: There's an issue with the selected model/);
    expect(done.result).toContain('nothing was switched automatically');
    expect(done.ranModel).toBeUndefined(); // the helper model in the error report is not "what ran"
    expect(modelLabel(done, null)).toBe('claude-nope-9 (requested)');
  });
});

describe('choices stay per run', () => {
  it('a per-run pick does not change the agent’s default', async () => {
    const { pick, roster } = await fresh();
    const a = await roster.createAgent({ name: 'Quinn', models: { claude: 'claude-sonnet-5-5' } });
    const before = await fsp.readFile(path.join(home, 'roster.json'), 'utf8');
    expect(await pick.modelFields('claude', 'claude-opus-5-5', a.models)).toEqual({ model: 'claude-opus-5-5', modelSource: 'run' });
    expect(await pick.modelFields('claude', undefined, a.models)).toEqual({ model: 'claude-sonnet-5-5', modelSource: 'agent' });
    expect(await fsp.readFile(path.join(home, 'roster.json'), 'utf8')).toBe(before);
  });

  it('agent defaults are edited per CLI; an empty value clears one; bad ids are refused', async () => {
    const { roster } = await fresh();
    const a = await roster.createAgent({ name: 'Quinn', models: { claude: 'claude-sonnet-5-5', codex: 'gpt-listed-a' } });
    expect((await roster.updateAgent(a.id, { models: { claude: '' } })).models).toEqual({ codex: 'gpt-listed-a' });
    await expect(roster.updateAgent(a.id, { models: { gemini: '--yolo' } })).rejects.toThrow(/valid model id/);
  });

  it('retry runs again with the chosen model; the failed run stays as it was', async () => {
    process.env.FAKE_MODE = 'model-rejected';
    const { runs } = await fresh();
    const bad = await runs.startRun({ kind: 'message', agent: 'claude', buildingId: 'b', cwd: work, sessionId: 's1', agentId: 'cc:s1', text: 'do it', model: 'claude-nope-9', modelSource: 'run' });
    await settle(runs.listRuns, bad.id);
    delete process.env.FAKE_MODE;
    const { POST } = await import('@/app/api/retry/route');
    const res = await POST(new Request('http://localhost/api/retry', { method: 'POST', headers: { host: 'localhost', 'x-agent-hub': '1' }, body: JSON.stringify({ runId: bad.id, model: 'claude-haiku-5-5' }) }));
    const { run } = await res.json();
    expect(run).toMatchObject({ kind: 'message', text: 'do it', sessionId: 's1', agentId: 'cc:s1', model: 'claude-haiku-5-5', modelSource: 'run' });
    const done = await settle(runs.listRuns, run.id);
    expect(done.status).toBe('done');
    expect((await runs.listRuns()).find(r => r.id === bad.id)).toMatchObject({ status: 'failed', model: 'claude-nope-9' });
  });
});

describe('what the pickers offer', () => {
  it('Codex: only the account catalog’s selectable models; anything else is refused', async () => {
    const { pick } = await fresh();
    const rep = await pick.listModels(true);
    expect(rep.codex.verified).toBe(true);
    expect(rep.codex.models.map(m => m.id)).toEqual(['gpt-listed-a', 'gpt-listed-b']);
    await expect(pick.pickModel('codex', 'gpt-hidden')).rejects.toThrow(/isn’t on your Codex account’s model list/);
    await expect(pick.pickModel('codex', 'gpt-listed-b')).resolves.toEqual({ model: 'gpt-listed-b', source: 'run' });
  });

  it('Codex: when the list can’t be read, a custom id is allowed (the CLI decides)', async () => {
    process.env.AGENT_HUB_CODEX_BIN = path.join(work, 'no-codex');
    const { pick } = await fresh();
    const rep = await pick.listModels(true);
    expect(rep.codex.verified).toBe(false);
    await expect(pick.pickModel('codex', 'gpt-anything')).resolves.toEqual({ model: 'gpt-anything', source: 'run' });
  });

  it('Claude, Gemini and Antigravity are never marked verified; unsafe ids are refused', async () => {
    const { pick } = await fresh();
    const rep = await pick.listModels(true);
    expect(rep.claude.verified).toBe(false);
    expect(rep.gemini.verified).toBe(false);
    expect(rep.antigravity.verified).toBe(false);
    expect(rep.antigravity.models.map(m => m.id)).toEqual(['gemini-4-neon-high', 'gemini-4-carbon-high']);
    await expect(pick.pickModel('claude', '-p')).rejects.toThrow(/model name/);
  });
});
