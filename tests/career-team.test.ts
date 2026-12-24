import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// The career team end to end, with the fake Claude CLI answering per agent (FAKE_ANSWER_DIR), a fake
// JobPilot database (PostgREST stand-in) and a fake JobPilot Autopilot route:
// Rashid plans → Nura finds → Basira shortlists → Zayd applies (Autopilot fills, submits what's ready)
// → Fahd drafts. Checks every write is GET/POST, only code-approved tasks start, and failures drop
// the tasks that wait on them.

type Row = Record<string, unknown> & { id: string };
type Db = Record<'applications' | 'companies' | 'timeline_entries' | 'contacts' | 'generated_artifacts', Row[]>;
let home: string, answers: string, db: Db, methods: string[], pg: http.Server, ap: http.Server;
let autopilotCalls: { op: string; ids?: string[]; header: string | undefined }[];
let applyStatus: Record<string, 'ready' | 'needs-you' | 'failed'>;
let confirmed: Set<string>, gmail: Record<string, string[]>;
const USER = '11111111-1111-1111-1111-111111111111';
const today = () => new Date().toISOString().slice(0, 10);

function fakeJobPilot() {
  return http.createServer((req, res) => {
    methods.push(req.method!);
    const u = new URL(req.url!, 'http://x');
    const table = u.pathname.replace('/rest/v1/', '') as keyof Db;
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const send = (code: number, v: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      if (!db[table]) return send(404, { message: 'no table' });
      if (req.method === 'GET') {
        let rows = db[table];
        for (const [k, v] of u.searchParams) {
          if (['select', 'order', 'user_id'].includes(k)) continue;
          if (v.startsWith('in.(')) { const ids = v.slice(4, -1).split(','); rows = rows.filter(r => ids.includes(String(r[k]))); }
          else if (v.startsWith('eq.')) rows = rows.filter(r => String(r[k]) === v.slice(3));
        }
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

function fakeAutopilot() {
  return http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const send = (code: number, v: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      if (req.method === 'GET' && req.url!.startsWith('/api/autopilot/inbox')) {
        const q = new URL(req.url!, 'http://x').searchParams.get('q') || '';
        const co = Object.keys(gmail).find(k => q.includes(k));
        return send(200, { signedIn: true, rows: co ? gmail[co] : [] });
      }
      if (req.method === 'GET') return send(200, { ok: true });
      const b = JSON.parse(body || '{}');
      autopilotCalls.push({ op: b.op, ids: b.ids, header: req.headers['x-agent-hub'] as string | undefined });
      if (req.headers['x-agent-hub'] !== '1') return send(403, { ok: false, error: 'header' });
      if (b.op === 'apply') return send(200, { ok: true, data: { warnings: [], reports: b.ids.map((id: string) => ({ applicationId: id, title: 't', company: 'c', url: 'u', status: applyStatus[id] ?? 'ready', filled: 9, filledByAi: 1, needsYou: applyStatus[id] === 'needs-you' ? ['Upload a writing sample'] : [], unanswered: [] })) } });
      if (b.op === 'confirm') return send(200, { ok: true, data: { results: b.ids.map((id: string) => ({ applicationId: id, outcome: confirmed.has(id) ? 'submitted' : 'open', detail: confirmed.has(id) ? 'Application received' : 'No confirmation' })) } });
      if (b.op === 'outcome') return send(200, { ok: true, data: { results: b.outcomes.map((x: { id: string; status: string }) => { const row = db.applications.find(a => a.id === x.id)!; const from = row.status; row.status = x.status; return { id: x.id, from, to: x.status, changed: true }; }) } });
      if (b.op === 'submit') return send(200, { ok: true, data: { results: b.ids.map((id: string) => ({ applicationId: id, outcome: 'submitted', detail: 'Thank you for applying' })) } });
      send(400, { ok: false, error: 'op' });
    });
  });
}

const L = (i: number) => ({ rank: i, employer: `Co${i}`, title: `AI Enablement Lead ${i}`, reqId: `R-${i}`, url: `https://job-boards.greenhouse.io/co${i}/jobs/${i}`,
  postedDate: today(), location: 'Remote (US)', workArrangement: 'remote', basePay: '$150,000–$190,000', baseMax: 190000,
  benchmark: 'Sample', reasons: ['a', 'b'], gap: 'none', matchStrength: 'strong', availabilityConfirmed: true });
const json = (v: unknown, report = 'Report.') => `${report}\n\n\`\`\`json\n${JSON.stringify(v)}\n\`\`\`\n`;
const say = (who: string, text: string) => fsp.writeFile(path.join(answers, `${who}.md`), text);

async function mods() {
  vi.resetModules();
  return { ...await import('@/lib/server/roster'), ...await import('@/lib/server/routines'), ...await import('@/lib/server/runs'), ...await import('@/lib/server/team'), ...await import('@/lib/server/shortlist'), ...await import('@/lib/server/applied') };
}
type M = Awaited<ReturnType<typeof mods>>;
async function settle(m: M, ms = 25_000) {
  for (const end = Date.now() + ms; ;) {
    await m.finishRoutineRuns();
    await m.tickTeam();
    const runs = await m.listRuns();
    if (runs.every(r => r.status !== 'running' && (!r.routine || r.routine.processed === 'done')) && !await m.teamBusy()) return runs;
    if (Date.now() > end) throw new Error('did not settle: ' + JSON.stringify(runs.map(r => [r.id, r.status, r.routine?.id, r.routine?.processed])));
    await new Promise(r => setTimeout(r, 60));
  }
}

async function team(m: M, o: { submit?: boolean } = {}) {
  const mk = async (name: string, role: string, reportsTo?: string) => {
    const a = await m.createAgent({ name, provider: 'claude', persona: `${name}.`, role, reportsTo });
    const { assignment } = await m.reserveAssignment(a.id, 'amanah:jobpilot', 'claude');
    await m.attachRun(a.id, assignment.id, 'setup', `session-${name}`);
    return { a, asg: assignment };
  };
  const rashid = await mk('Rashid', 'Career orchestrator');
  const fahd = await mk('Fahd', 'Hunter lead', rashid.a.id);
  const nura = await mk('Nura', 'Job scout', fahd.a.id);
  const basira = await mk('Basira', 'Job curator', fahd.a.id);
  const zayd = await mk('Zayd', 'Application specialist', fahd.a.id);
  const base = (x: typeof rashid, id: string, name: string) => ({ id, name, agentId: x.a.id, assignmentId: x.asg.id, buildingId: 'amanah:jobpilot', providers: ['claude' as const], brief: `# ${name} brief` });
  await m.upsertRoutine({ ...base(rashid, 'rashid-plan', 'Daily plan'), kind: 'orchestrator-plan', maxTasks: 6 });
  await m.upsertRoutine({ ...base(nura, 'nura-jobpilot', 'Daily job search'), kind: 'jobpilot-leads', benchmarks: [], maxLeads: 10, lookbackDays: 14, overlapHours: 24, payTarget: 140000, source: 'Nura' });
  await m.upsertRoutine({ ...base(basira, 'basira-curate', 'Shortlist'), kind: 'jobpilot-curate', maxPicks: 5 });
  await m.upsertRoutine({ ...base(zayd, 'zayd-apply', 'Apply'), kind: 'jobpilot-apply', maxApply: 5, dailySubmitCap: 5, submit: o.submit ?? true });
  await m.upsertRoutine({ ...base(fahd, 'fahd-outreach', 'Outreach drafts'), kind: 'outreach-drafts', maxDrafts: 5, lookbackDays: 7 });
  const kitab = await mk('Kitab', 'Cover-letter writer', fahd.a.id);
  await m.upsertRoutine({ ...base(kitab, 'kitab-letters', 'Cover letters'), kind: 'cover-letters', maxLetters: 5 });
  const nasih = await mk('Nasih', 'Follow-up agent', rashid.a.id);
  await m.upsertRoutine({ ...base(nasih, 'nasih-followup', 'Follow-ups'), kind: 'application-followup', firstFollowUpDays: 7, maxDrafts: 5, maxChecks: 10 });
  return { rashid, fahd, nura, basira, zayd, nasih };
}
const PLAN = { brief: 'Find, pick, apply, reach out.', tasks: [
  { agent: 'Nura', routine: 'nura-jobpilot' }, { agent: 'Basira', routine: 'basira-curate', after: 0 },
  { agent: 'Zayd', routine: 'zayd-apply', after: 1 }, { agent: 'Fahd', routine: 'fahd-outreach', after: 2 },
  { agent: 'Salma', routine: 'salma-x' },
] };

beforeEach(async () => {
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-hub-team-'));
  answers = path.join(home, 'answers'); await fsp.mkdir(answers);
  db = { applications: [{ id: 'old-1', user_id: USER, company_id: 'c-acme', job_title: 'Data Analyst', job_url: 'https://acme.com/1', status: 'Applied', notes: null, source: 'Autopilot', date_found: '2026-11-01' }],
    companies: [{ id: 'c-acme', user_id: USER, name: 'Acme, Inc.' }], timeline_entries: [],
    contacts: [{ id: 'ct-1', user_id: USER, company_id: 'c-acme', name: 'Ann Lee', role: 'Recruiter', relationship_status: 'Follow-up Due', next_follow_up_at: '2026-12-01T00:00:00Z' }], generated_artifacts: [] };
  methods = []; autopilotCalls = []; applyStatus = {}; confirmed = new Set(); gmail = {};
  pg = fakeJobPilot(); ap = fakeAutopilot();
  await new Promise<void>(r => pg.listen(0, '127.0.0.1', r));
  await new Promise<void>(r => ap.listen(0, '127.0.0.1', r));
  Object.assign(process.env, {
    AGENT_HUB_HOME: home, AGENT_HUB_CLAUDE_BIN: path.resolve(__dirname, 'fake-cli.mjs'), FAKE_ANSWER_DIR: answers,
    AGENT_HUB_JOBPILOT_SUPABASE_URL: `http://127.0.0.1:${(pg.address() as AddressInfo).port}`, AGENT_HUB_JOBPILOT_SUPABASE_KEY: 'test-key',
    AGENT_HUB_LETTERS_DIR: path.join(home, 'letters'), AGENT_HUB_PREPARED_LETTERS_DIR: path.join(home, 'prepared'),
    AGENT_HUB_JOBPILOT_LOCAL: `http://127.0.0.1:${(ap.address() as AddressInfo).port}`,
  });
  for (const k of ['FAKE_MODE', 'FAKE_ANSWER_FILE', 'AGENT_HUB_CLAUDE_MODEL', 'AGENT_HUB_NETWORK_RETRY_MS']) delete process.env[k];
});
afterEach(async () => {
  await new Promise(r => pg.close(r)); await new Promise(r => ap.close(r));
  const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval> };
  if (g.__agentHubRoutineWatch) { clearInterval(g.__agentHubRoutineWatch); g.__agentHubRoutineWatch = undefined; }
  await fsp.rm(home, { recursive: true, force: true });
});

describe('career team', () => {
  it('Rashid’s plan runs the chain: Nura finds → Basira picks → Zayd applies and submits what’s ready → Fahd drafts', async () => {
    await say('Rashid', json(PLAN, 'Plan for today.'));
    await say('Nura', json({ leads: [L(1), L(2)], skipped: [], held: [] }));
    // Nura's two finds become applications-2 and applications-3 in the fake database
    await say('Basira', json({ picks: [{ applicationId: 'applications-2', rank: 1, reason: 'Strong match' }, { applicationId: 'applications-3', rank: 2, reason: 'Good match' }, { applicationId: 'old-1', rank: 3, reason: 'x' }], passed: [] }));
    await say('Zayd', json({ apply: ['applications-2', 'applications-3'], drop: [] }));
    await say('Fahd', json({ drafts: [{ kind: 'follow_up_email', title: 'To Ann Lee, Acme: follow up', body: 'Hi Ann', contactId: 'ct-1' }, { kind: 'linkedin_message', title: 'To nobody', body: 'x', contactId: 'ct-404' }] }));
    applyStatus = { 'applications-3': 'needs-you' };
    const m = await mods();
    await team(m);
    await m.runRoutine('rashid-plan');
    const runs = await settle(m);

    const plan = (await m.readPlans()).plans[0];
    expect(plan.tasks.map(t => [t.agentName ?? t.agent, t.state])).toEqual([['Nura', 'done'], ['Basira', 'done'], ['Zayd', 'done'], ['Fahd', 'done'], ['Salma', 'refused']]);
    expect(runs.filter(r => r.routine).map(r => [r.routine!.id, r.routine!.trigger, r.routine!.outcome])).toEqual([
      ['rashid-plan', 'manual', 'success'], ['nura-jobpilot', 'dispatch', 'success'], ['basira-curate', 'dispatch', 'success'], ['zayd-apply', 'dispatch', 'success'], ['fahd-outreach', 'dispatch', 'success']]);

    expect(db.applications.filter(a => a.source === 'Nura').map(a => a.id)).toEqual(['applications-2', 'applications-3']);
    const sl = (await m.readShortlist()).items;
    expect(sl.map(i => [i.applicationId, i.state])).toEqual([['applications-2', 'submitted'], ['applications-3', 'needs-you']]);
    expect(sl[1].note).toMatch(/writing sample/);
    // what went out is handed to Basira (backlog evaluator) and Nasih (follow-up)
    expect((await m.readApplied()).items.map(i => [i.applicationId, i.by, i.basira, i.jobpilotStatus])).toEqual([['applications-2', 'autopilot', 'new', 'Saved']]);
    expect(await fsp.readFile(runs.find(r => r.routine?.id === 'zayd-apply')!.routine!.reportFile!, 'utf8')).toMatch(/Handed to Basira and Nasih[\s\S]*JobPilot status: Saved ⚠ not Applied yet/);
    expect(db.timeline_entries.filter(t => t.kind === 'note').map(t => t.title)).toEqual(['Shortlisted for applying by Basira', 'Shortlisted for applying by Basira']);
    expect(autopilotCalls).toEqual([{ op: 'apply', ids: ['applications-2', 'applications-3'], header: '1' }, { op: 'submit', ids: ['applications-2'], header: '1' }]);
    expect(db.generated_artifacts.map(a => [a.kind, a.title, a.prompt_version])).toEqual([['follow_up_email', 'To Ann Lee, Acme: follow up', 'agent-hub:Fahd']]);
    expect(new Set(methods)).toEqual(new Set(['GET', 'POST']));

    const zr = runs.find(r => r.routine?.id === 'zayd-apply')!;
    expect(zr.routine!.summary).toBe('1 submitted · 1 need you');
    expect(await fsp.readFile(zr.routine!.reportFile!, 'utf8')).toMatch(/1 submitted\*\*, 0 filled and waiting, 1 need you/);
    const inbox = await m.readInbox();
    expect(inbox.map(e => e.agentName)).toEqual(['Rashid', 'Nura', 'Basira', 'Zayd', 'Fahd']);
    const digest = await fsp.readFile(path.join(home, 'team', 'digests', `${new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })}.md`), 'utf8');
    expect(digest).toMatch(/Rashid’s plan/);
    expect(digest).toMatch(/- 3\. Fahd: Outreach drafts — \*\*done\*\*/);
    expect(digest).toMatch(/\*\*Zayd\*\* · Apply · done: 1 submitted · 1 need you/);

    // the next day's Basira can't pick the same jobs again
    const again = await import('@/lib/career');
    expect(again.checkPicks({ picks: [{ applicationId: 'applications-2', rank: 1, reason: 'x' }] }, { backlog: new Set(['applications-2']), taken: new Set(sl.map(i => i.applicationId)), max: 5 }).picks).toEqual([]);
  });

  it('a failed step drops what waits on it; submitting off leaves filled jobs ready, and they come back next run', async () => {
    await say('Rashid', json(PLAN));
    await say('Nura', 'No JSON today.');
    const m = await mods();
    await team(m, { submit: false });
    await m.runRoutine('rashid-plan');
    await settle(m);
    let plan = (await m.readPlans()).plans[0];
    expect(plan.tasks.map(t => t.state)).toEqual(['failed', 'dropped', 'dropped', 'dropped', 'refused']);
    expect(autopilotCalls).toEqual([]);

    // a shortlist made by hand: submit off → filled, kept "ready", nothing submitted
    await m.withShortlist(s => { s.items.push({ applicationId: 'old-1', companyId: 'c-acme', company: 'Acme', title: 'T', url: null, rank: 1, reason: 'r', pickedBy: 'Basira', pickedRunId: 'x', pickedAt: new Date().toISOString(), state: 'open', updatedAt: new Date().toISOString() }); });
    await say('Zayd', json({ apply: ['old-1'], drop: [] }));
    await m.runRoutine('zayd-apply');
    await settle(m);
    expect(autopilotCalls.map(c => c.op)).toEqual(['apply']);
    expect((await m.readShortlist()).items[0].state).toBe('ready');
    expect((await m.openItems()).map(i => i.applicationId)).toEqual(['old-1']);
    plan = (await m.readPlans()).plans[0];
    expect(plan.tasks[0].reason).toMatch(/without a usable lead list/);
  });

  it('a job finished by hand is confirmed and handed on; Basira is told; Nasih reads replies and drafts due follow-ups', async () => {
    const m = await mods();
    await team(m);
    const old = new Date(Date.now() - 10 * 864e5).toISOString();
    db.applications.push({ id: 'app-acme', user_id: USER, company_id: 'c-acme', job_title: 'AI Enablement Lead', job_url: 'https://x/acme', status: 'Applied', notes: null, source: 'Nura', date_found: today() });
    db.companies.push({ id: 'c-acme', user_id: USER, name: 'Acme' });
    await m.withShortlist(s => { s.items.push({ applicationId: 'app-acme', companyId: 'c-acme', company: 'Acme', title: 'AI Enablement Lead', url: null, rank: 1, reason: 'r', pickedBy: 'Basira', pickedRunId: 'x', pickedAt: old, state: 'needs-you', note: 'Upload a writing sample', updatedAt: old }); });
    confirmed.add('app-acme');
    // Zayd's run: nothing new to apply to, but the hand-finished job is confirmed from its tab
    await say('Zayd', json({ apply: [], drop: [] }));
    await m.runRoutine('zayd-apply');
    await settle(m);
    expect(autopilotCalls.map(c => c.op)).toEqual(['confirm']);
    expect((await m.readShortlist()).items[0]).toMatchObject({ state: 'submitted', note: 'Finished by Randy: Application received' });
    expect((await m.readApplied()).items.map(i => [i.applicationId, i.by, i.basira, i.jobpilotStatus])).toEqual([['app-acme', 'randy', 'new', 'Applied']]);

    // Basira, as backlog evaluator, gets it on her next run and it is marked seen; she can't pick it
    await say('Basira', json({ picks: [{ applicationId: 'app-acme', rank: 1, reason: 'x' }], passed: [] }));
    await m.runRoutine('basira-curate');
    const runs = await settle(m);
    const br = runs.find(r => r.routine?.id === 'basira-curate')!;
    expect(br.routine!.counts).toMatchObject({ picked: 0, applied: 1 });
    expect(await fsp.readFile(br.routine!.reportFile!, 'utf8')).toMatch(/Applied since the last run[\s\S]*AI Enablement Lead\*\*, Acme[\s\S]*by Randy; JobPilot: Applied/);
    expect((await m.readApplied()).items[0].basira).toBe('seen');

    // Nasih: Gmail shows an interview request for one; another, applied 10 days ago with no reply, gets a follow-up draft
    await m.withApplied(a => { a.items[0].appliedAt = old; });
    // sent by hand and never handed on: JobPilot is where Nasih finds it
    db.applications.push({ id: 'quiet-1', user_id: USER, company_id: 'c-acme', job_title: 'Data Analyst', job_url: null, status: 'Applied', notes: null, source: null, date_found: null, applied_date: old });
    db.applications.push({ id: 'saved-1', user_id: USER, company_id: 'c-acme', job_title: 'Not sent', job_url: null, status: 'Saved', notes: null, source: null, date_found: null, applied_date: old });
    await say('Nasih', json({ updates: [{ applicationId: 'app-acme', signal: 'interview', stage: 'panel', evidence: 'Recruiter asked for times for a call' }, { applicationId: 'quiet-1', signal: 'no-reply' }],
      drafts: [{ applicationId: 'quiet-1', title: 'To the hiring team, Acme: follow-up', body: 'Hello' }, { applicationId: 'app-acme', title: 'x', body: 'y' }] }));
    await m.runRoutine('nasih-followup');
    const nr = (await settle(m)).find(r => r.routine?.id === 'nasih-followup')!;
    expect(nr.routine!.summary).toBe('1 new reply · 1 follow-up draft');
    expect(db.generated_artifacts.map(a => [a.kind, a.application_id, a.prompt_version])).toEqual([['follow_up_email', 'quiet-1', 'agent-hub:Nasih']]);
    expect(db.applications.find(a => a.id === 'app-acme')!.status).toBe('Panel Interview');
    const ctx = JSON.parse(await fsp.readFile(path.join(nr.routine!.contextDir, 'applications.json'), 'utf8'));
    expect(ctx.map((x: { applicationId: string }) => x.applicationId).sort()).toEqual(['app-acme', 'old-1', 'quiet-1']);
    const items = (await m.readApplied()).items;
    expect(items.find(i => i.applicationId === 'app-acme')!.followUp).toMatchObject({ signal: 'interview', needsYou: 'Reply or confirm the time.', recorded: 'Panel Interview' });
    expect(items.find(i => i.applicationId === 'quiet-1')!.followUp.draftedAt).toBeTruthy();
    expect(new Set(methods)).toEqual(new Set(['GET', 'POST']));
  });

  it('Kitab writes a checked letter for each shortlisted job and saves it where Autopilot looks; a bad letter is refused', async () => {
    const m = await mods();
    await team(m);
    db.applications.push({ id: 'app-ok', user_id: USER, company_id: 'c-acme', job_title: 'AI Enablement Lead', job_url: 'https://acme.com/ok', status: 'Saved', notes: null, source: 'Nura', date_found: today(), job_description: 'Lead AI adoption.' });
    db.applications.push({ id: 'app-bad', user_id: USER, company_id: 'c-acme', job_title: 'AI Program Manager', job_url: 'https://acme.com/bad', status: 'Saved', notes: null, source: 'Nura', date_found: today(), job_description: 'Run AI programs.' });
    const at = new Date().toISOString();
    await m.withShortlist(s => { for (const [i, id] of ['app-ok', 'app-bad'].entries()) s.items.push({ applicationId: id, companyId: 'c-acme', company: 'Acme', title: id === 'app-ok' ? 'AI Enablement Lead' : 'AI Program Manager', url: 'u', rank: i + 1, reason: 'fit', pickedBy: 'Basira', pickedRunId: 'r', pickedAt: at, state: 'open', updatedAt: at }); });
    const body = 'At Acme I would bring the same work I do every day. I lead a 20+ member AI Council that sets priorities and adoption roadmaps, and I partner with cybersecurity and compliance on responsible AI governance. '.repeat(7);
    const good = `Dear Hiring Team,\n\nI am applying for the AI Enablement Lead role at Acme. ${body}\n\nI would welcome the chance to talk.\n\nSincerely,\nRandy Schutt`;
    await say('Kitab', json({ letters: [{ applicationId: 'app-ok', letter: good }, { applicationId: 'app-bad', letter: 'Dear Hiring Team,\n\nI am so excited to apply. Short.' }, { applicationId: 'not-on-list', letter: good }] }, 'Wrote one.'));
    await m.runRoutine('kitab-letters');
    const r = (await settle(m)).find(x => x.routine?.id === 'kitab-letters')!;
    expect(r.routine!.counts).toMatchObject({ written: 1, refused: 2, waiting: 1 });
    const saved = await fsp.readFile(path.join(home, 'prepared', 'app-ok.txt'), 'utf8');
    expect(saved).toMatch(/^Dear Hiring Team,/);
    expect(saved).not.toMatch(/Sincerely/);
    await expect(fsp.stat(path.join(home, 'prepared', 'app-bad.txt'))).rejects.toThrow();
    const sl = (await m.readShortlist()).items;
    expect(sl.find(i => i.applicationId === 'app-ok')!.letter).toMatchObject({ words: expect.any(Number) });
    expect(sl.find(i => i.applicationId === 'app-bad')!.letter).toBeUndefined();
    expect(db.timeline_entries.filter(t => /Cover letter written/.test(String(t.title))).map(t => t.application_id)).toEqual(['app-ok']);
    expect(await fsp.readFile(r.routine!.reportFile!, 'utf8')).toMatch(/Refused by Agent Hub[\s\S]*Short|Refused by Agent Hub[\s\S]*words/);
    expect(new Set(methods)).toEqual(new Set(['GET', 'POST']));
  });

  it('a dispatched run that hits a network error is retried once, then the plan carries on', async () => {
    process.env.FAKE_MODE = 'network-once';
    process.env.FAKE_ONCE_FILE = path.join(home, 'once');
    process.env.AGENT_HUB_NETWORK_RETRY_MS = '300';
    await say('Rashid', json({ brief: 'x', tasks: [{ agent: 'Basira', routine: 'basira-curate' }] }));
    await say('Basira', json({ picks: [], passed: [] }));
    const m = await mods();
    await team(m);
    await m.runRoutine('rashid-plan', { trigger: 'schedule' }); // its first call fails (no network), then it is retried
    await settle(m);
    await new Promise(r => setTimeout(r, 600)); // the retry waits AGENT_HUB_NETWORK_RETRY_MS
    const runs = await settle(m);
    const plans = runs.filter(r => r.routine?.id === 'rashid-plan');
    expect(plans.map(r => r.routine!.outcome)).toEqual(['failed', 'success']);
    expect(plans[0].routine!.note).toMatch(/ENOTFOUND\) — retrying at/);
    expect(plans[0].routine!.fallbackRunId).toBe(plans[1].id);
    expect((await m.readPlans()).plans[0].tasks.map(t => t.state)).toEqual(['done']);
  });

  it('a paused routine never starts; a lead’s reply to a message hands out work', async () => {
    const m = await mods();
    const t = await team(m);
    await m.setPaused('zayd-apply', true);
    await expect(m.runRoutine('zayd-apply')).rejects.toThrow(/paused/);

    // Randy messages Rashid; his reply ends with a dispatch block
    await fsp.writeFile(path.join(home, 'reply.md'), json({ brief: 'On it', tasks: [{ agent: 'Basira', message: 'Florida roles only today' }, { agent: 'Zayd', routine: 'zayd-apply' }] }));
    process.env.FAKE_ANSWER_FILE = path.join(home, 'reply.md');
    const extras = await m.leadMessageExtras((await m.readRoster()).agents.find(a => a.id === t.rashid.a.id));
    expect(extras.expectsDispatch).toBe(true);
    expect(extras.footer).toMatch(/"zayd-apply" \(Apply, paused\)/);
    await m.startRun({ kind: 'message', agent: 'claude', buildingId: 'amanah:jobpilot', cwd: home, sessionId: 'session-Rashid', text: 'Have Basira look at Florida' + extras.footer, expectsDispatch: true, rosterAgentId: t.rashid.a.id });
    await say('message', 'Will do: Florida only.');
    await settle(m);
    const plan = (await m.readPlans()).plans[0];
    expect(plan.source).toBe('message');
    expect(plan.tasks.map(x => [x.agentName ?? x.agent, x.state, x.reason ?? ''])).toEqual([['Basira', 'done', ''], ['Zayd', 'refused', 'Zayd’s “Apply” is paused.']]);
    const sent = (await m.listRuns()).find(r => r.id === plan.tasks[0].runId)!;
    expect(sent.text).toMatch(/^Message from Rashid \(your lead\), via Agent Hub:\n\nFlorida roles only today$/);
    expect(sent.sessionId).toBe('session-Basira');
  });
});
