import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// A routine run end to end, with fake CLIs (tests/fake-codex.mjs, tests/fake-cli.mjs) and a fake
// JobPilot database (an in-memory PostgREST stand-in). Checks: read-only research flags reach each
// CLI; leads are saved create-only as "Saved" and read back; a second run creates no duplicates;
// a failed run never moves lastSuccessAt; a scheduled run out of Codex tokens falls back to Claude.

type Row = Record<string, unknown> & { id: string };
let home: string, server: http.Server, db: { applications: Row[]; companies: Row[]; timeline_entries: Row[] }, methods: string[];
const USER = '11111111-1111-1111-1111-111111111111';

function fakeJobPilot() {
  return http.createServer((req, res) => {
    methods.push(req.method!);
    const u = new URL(req.url!, 'http://x');
    const table = u.pathname.replace('/rest/v1/', '') as keyof typeof db;
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const send = (code: number, v: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      if (!db[table]) return send(404, { message: 'no table' });
      if (req.method === 'GET') {
        let rows = db[table];
        const id = u.searchParams.get('id');
        if (id?.startsWith('in.(')) { const ids = id.slice(4, -1).split(','); rows = rows.filter(r => ids.includes(r.id)); }
        else if (id?.startsWith('eq.')) rows = rows.filter(r => r.id === id.slice(3));
        return send(200, rows);
      }
      if (req.method === 'POST') {
        const row = { id: `${table}-${db[table].length + 1}`, ...JSON.parse(body) };
        db[table].push(row);
        return send(201, [row]);
      }
      send(405, { message: 'not allowed' });
    });
  });
}

const answer = (leads: object[], extra = '') => `## Nura report\n${extra}Found ${leads.length}.\n\n\`\`\`json\n${JSON.stringify({ leads, skipped: [], held: [], zaydPicks: [], toolsUsed: ['web_search'], checksNotCompleted: [] })}\n\`\`\`\n`;
const L = (i: number, p: object = {}) => ({ rank: i, employer: i === 1 ? 'Acme' : `Co${i}`, title: `AI Enablement Lead ${i}`, reqId: `R-${i}`, url: `https://job-boards.greenhouse.io/co${i}/jobs/${i}`,
  postedDate: new Date().toISOString().slice(0, 10), location: 'Remote (US)', workArrangement: 'remote', basePay: '$150,000–$190,000', baseMax: 190000,
  benchmark: 'Kong', reasons: ['AI Council of 20+', '20+ production AI solutions'], gap: 'none', matchStrength: 'strong', availabilityConfirmed: true, ...p });

async function mods() {
  vi.resetModules();
  const roster = await import('@/lib/server/roster');
  const routines = await import('@/lib/server/routines');
  const runs = await import('@/lib/server/runs');
  return { ...roster, ...routines, ...runs };
}
async function settle(m: Awaited<ReturnType<typeof mods>>, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    await m.finishRoutineRuns();
    const runs = await m.listRuns();
    if (runs.every(r => r.status !== 'running' && (!r.routine || r.routine.processed === 'done'))) return runs;
    if (Date.now() > end) throw new Error('routine runs did not settle: ' + JSON.stringify(runs.map(r => [r.id, r.status, r.routine?.processed])));
    await new Promise(r => setTimeout(r, 60));
  }
}

async function setup(m: Awaited<ReturnType<typeof mods>>) {
  const a = await m.createAgent({ name: 'Nura', provider: 'codex', persona: 'Job search analyst.' });
  const { assignment } = await m.reserveAssignment(a.id, 'amanah:jobpilot', 'codex');
  await m.attachRun(a.id, assignment.id, 'setup', 'codex-session-1');
  await m.upsertRoutine({ id: 'nura-jobpilot', name: 'Daily job search', kind: 'jobpilot-leads', agentId: a.id, assignmentId: assignment.id, buildingId: 'amanah:jobpilot',
    providers: ['codex', 'claude', 'gemini'], schedule: { time: '08:00', tz: 'America/New_York', enabled: true }, benchmarks: [{ label: 'Kong — Senior AI Enablement Specialist – FE', summary: 'Embed with teams.' }],
    maxLeads: 10, lookbackDays: 14, overlapHours: 24, payTarget: 140000, source: 'Nura', brief: '# Nura brief\nFind roles.' });
  return { agent: a, assignment };
}

beforeEach(async () => {
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-routine-'));
  db = { applications: [{ id: 'old-1', user_id: USER, company_id: 'c-acme', job_title: 'Data Analyst', job_url: 'https://acme.com/1', status: 'Applied', notes: null, source: 'Autopilot', date_found: '2026-11-01' }], companies: [{ id: 'c-acme', user_id: USER, name: 'Acme, Inc.' }], timeline_entries: [] };
  methods = [];
  server = fakeJobPilot();
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  Object.assign(process.env, {
    AGENT_HUB_HOME: home, AGENT_HUB_CODEX_BIN: path.resolve(__dirname, 'fake-codex.mjs'), AGENT_HUB_CLAUDE_BIN: path.resolve(__dirname, 'fake-cli.mjs'),
    AGENT_HUB_JOBPILOT_SUPABASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, AGENT_HUB_JOBPILOT_SUPABASE_KEY: 'test-key',
    FAKE_ARGS_FILE: path.join(home, 'args.json'), FAKE_ANSWER_FILE: path.join(home, 'answer.md'),
  });
  for (const k of ['FAKE_MODE', 'AGENT_HUB_CODEX_MODEL', 'AGENT_HUB_CODEX_SANDBOX', 'AGENT_HUB_CLAUDE_MODEL']) delete process.env[k];
});
afterEach(async () => {
  await new Promise(r => server.close(r));
  const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval> };
  if (g.__agentHubRoutineWatch) { clearInterval(g.__agentHubRoutineWatch); g.__agentHubRoutineWatch = undefined; }
  await fsp.rm(home, { recursive: true, force: true });
});

describe('routine runs', () => {
  it('Codex research run: search flag + read-only sandbox, leads saved create-only, read back, report + ledger', async () => {
    process.env.AGENT_HUB_CODEX_SANDBOX = 'danger-full-access'; // the routine must override it
    await fsp.writeFile(process.env.FAKE_ANSWER_FILE!, answer([L(1), L(2), L(3, { url: 'https://www.linkedin.com/jobs/view/3' })]));
    const m = await mods();
    await setup(m);
    const run = await m.runRoutine('nura-jobpilot', { model: 'gpt-test-astra' });
    const [r] = await settle(m);
    const args = JSON.parse(await fsp.readFile(process.env.FAKE_ARGS_FILE!, 'utf8')) as string[]; // the run was the last CLI call
    expect(args.slice(0, 3)).toEqual(['--search', 'exec', 'resume']);
    expect(args).toContain('sandbox_mode="read-only"');
    expect(args).toContain('codex-session-1');
    expect(args[args.indexOf('-m') + 1]).toBe('gpt-test-astra');
    expect(args[args.length - 1]).toContain('# Nura brief'); // the brief, loaded for this run
    expect(r.id).toBe(run.id);
    expect(r.routine).toMatchObject({ outcome: 'success', counts: { added: 2, held: 1 } });
    expect(new Set(methods)).toEqual(new Set(['GET', 'POST'])); // never PATCH/PUT/DELETE
    expect(db.applications.filter(a => a.source === 'Nura').map(a => [a.job_title, a.status, a.remote_type])).toEqual([
      ['AI Enablement Lead 1', 'Saved', 'remote'], ['AI Enablement Lead 2', 'Saved', 'remote']]);
    expect(db.applications.find(a => a.job_title === 'AI Enablement Lead 1')!.company_id).toBe('c-acme'); // existing company reused
    expect(String(db.applications.find(a => a.job_title === 'AI Enablement Lead 1')!.notes)).toMatch(/Flag: You applied to “Data Analyst”/);
    expect(db.timeline_entries).toHaveLength(2);
    const report = await fsp.readFile(r.routine!.reportFile!, 'utf8');
    expect(report).toMatch(/2 added\*\*, 0 skipped, 1 held/);
    expect(report).toMatch(/read back: 2\/2 confirmed/);
    expect(report).toMatch(/LinkedIn/);
    const rt = (await m.readRoutines()).routines[0];
    expect(rt.lastSuccessAt).toBe(r.routine!.window.to);

    // a second run (e.g. a retry) finds the same openings: nothing new is created
    const before = db.applications.length;
    await m.runRoutine('nura-jobpilot');
    const runs = await settle(m);
    expect(db.applications.length).toBe(before);
    expect(runs[1].routine).toMatchObject({ outcome: 'success', counts: { added: 0 } });
    expect(runs[1].routine!.window.from).toBe(new Date(Date.parse(rt.lastSuccessAt!) - 24 * 3600e3).toISOString());
  });

  it('gives the run tracked companies, reference notes and a benchmark read from a file', async () => {
    await fsp.writeFile(process.env.FAKE_ANSWER_FILE!, answer([]));
    db.companies[0] = { ...db.companies[0], career_url: 'https://boards.greenhouse.io/acme', industry: 'Software' };
    const m = await mods();
    const { agent, assignment } = await setup(m);
    const jd = path.join(home, 'metro.txt');
    await fsp.writeFile(jd, 'FULL METRO JD');
    await m.upsertRoutine({ ...(await m.readRoutines()).routines[0], agentId: agent.id, assignmentId: assignment.id,
      benchmarks: [{ label: 'Metro Elevator — AI Business Solutions Lead', file: jd, summary: 'short' }] } as Parameters<typeof m.upsertRoutine>[0]);
    await fsp.mkdir(path.join(m.routineDir('nura-jobpilot'), 'reference'), { recursive: true });
    await fsp.writeFile(path.join(m.routineDir('nura-jobpilot'), 'reference', 'search-notes.md'), 'Avoid banking.');
    const run = await m.runRoutine('nura-jobpilot');
    const ctx = run.routine!.contextDir;
    expect(await fsp.readFile(path.join(ctx, 'jobpilot-companies.tsv'), 'utf8')).toMatch(/Acme, Inc\.\thttps:\/\/boards\.greenhouse\.io\/acme\tSoftware/);
    expect(await fsp.readFile(path.join(ctx, 'reference-search-notes.md'), 'utf8')).toBe('Avoid banking.');
    expect(await fsp.readFile(path.join(ctx, 'benchmark-metro.txt'), 'utf8')).toContain('FULL METRO JD');
    expect(run.text).toContain('jobpilot-companies.tsv');
    expect(run.text).toContain('reference-search-notes.md');
    await settle(m);
  });

  it('an answer without a lead list fails the run and keeps lastSuccessAt', async () => {
    await fsp.writeFile(process.env.FAKE_ANSWER_FILE!, 'I looked around but here is no JSON.');
    const m = await mods();
    await setup(m);
    await m.runRoutine('nura-jobpilot');
    const [r] = await settle(m);
    expect(r.status).toBe('failed');
    expect(r.result).toMatch(/without a usable lead list/);
    expect((await m.readRoutines()).routines[0].lastSuccessAt).toBeUndefined();
    expect(db.applications).toHaveLength(1);
  });

  it('JobPilot unreachable: every lead held, nothing saved, date not moved; held leads saved next time', async () => {
    await fsp.writeFile(process.env.FAKE_ANSWER_FILE!, answer([L(2)]));
    const m = await mods();
    await setup(m);
    const url = process.env.AGENT_HUB_JOBPILOT_SUPABASE_URL!;
    process.env.AGENT_HUB_JOBPILOT_SUPABASE_URL = 'http://127.0.0.1:9'; // nothing listens there
    await m.runRoutine('nura-jobpilot');
    const [r] = await settle(m);
    expect(r.routine).toMatchObject({ outcome: 'held', counts: { added: 0, held: 1 } });
    expect((await m.readRoutines()).routines[0].lastSuccessAt).toBeUndefined();
    process.env.AGENT_HUB_JOBPILOT_SUPABASE_URL = url;
    await fsp.writeFile(process.env.FAKE_ANSWER_FILE!, answer([]));
    await m.runRoutine('nura-jobpilot');
    const runs = await settle(m);
    expect(runs[1].routine).toMatchObject({ outcome: 'success', counts: { added: 1 } });
    expect(db.applications.filter(a => a.source === 'Nura')).toHaveLength(1);
  });

  it('a scheduled run out of Codex tokens falls back to Claude, read-only, in a session kept on the assignment', async () => {
    process.env.FAKE_MODE = 'quota';
    await fsp.writeFile(process.env.FAKE_ANSWER_FILE!, answer([L(2)]));
    const m = await mods();
    const { agent } = await setup(m);
    await m.runRoutine('nura-jobpilot', { trigger: 'schedule' });
    delete process.env.FAKE_MODE; // the fake Claude answers normally
    const runs = await settle(m);
    expect(runs.map(r => [r.agent, r.status, r.routine!.trigger, r.routine!.outcome])).toEqual([
      ['codex', 'failed', 'schedule', 'failed'], ['claude', 'done', 'fallback', 'success']]);
    expect(runs[0].routine!.fallbackRunId).toBe(runs[1].id);
    const args = JSON.parse(await fsp.readFile(process.env.FAKE_ARGS_FILE!, 'utf8')) as string[];
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('WebSearch,WebFetch,Read,Glob,Grep');
    expect(args[args.indexOf('--disallowedTools') + 1]).toContain('Bash');
    const asg = (await m.readRoster()).agents.find(a => a.id === agent.id)!.assignments[0];
    expect(asg.alt?.claude).toBeTruthy();
    expect(db.applications.filter(a => a.source === 'Nura')).toHaveLength(1);
  });

  it('a manual run out of tokens does not switch CLIs by itself', async () => {
    process.env.FAKE_MODE = 'quota';
    await fsp.writeFile(process.env.FAKE_ANSWER_FILE!, answer([]));
    const m = await mods();
    await setup(m);
    await m.runRoutine('nura-jobpilot');
    const runs = await settle(m);
    expect(runs).toHaveLength(1);
    expect(runs[0].result).toMatch(/usage limit/);
  });

  it('refuses a second run while one is in flight, and Antigravity (no read-only mode)', async () => {
    await fsp.writeFile(process.env.FAKE_ANSWER_FILE!, answer([]));
    const m = await mods();
    await setup(m);
    await m.runRoutine('nura-jobpilot');
    await expect(m.runRoutine('nura-jobpilot')).rejects.toThrow(/already running/);
    await settle(m);
    await expect(m.runRoutine('nura-jobpilot', { provider: 'antigravity' })).rejects.toThrow(/read-only/);
  });
});
