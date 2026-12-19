import { describe, expect, it } from 'vitest';
import { baseTop, classify, hourlyTop, lastJsonBlock, leadNotes, normUrl, parseLeads, remoteType, type Existing, type Lead } from '@/lib/leads';

// The rules that decide what Agent Hub saves to JobPilot from a research agent's lead list.
const lead = (p: Partial<Lead>): Lead => ({
  rank: 1, employer: 'Acme', title: 'AI Enablement Lead', reqId: null, url: 'https://job-boards.greenhouse.io/acme/jobs/1',
  postedDate: '2026-12-05', location: 'Remote (US)', workArrangement: 'remote', basePay: '$150,000–$180,000', benchmark: 'Sample',
  reasons: ['Led a 20+ member AI Council', 'Delivered 20+ production AI solutions'], gap: 'No FE domain', matchStrength: 'good',
  availabilityConfirmed: true, ...p,
});
const rec = (p: Partial<Existing>): Existing => ({ id: 'r1', company: 'Acme', title: 'Other', url: null, status: 'Saved', notes: null, source: 'Autopilot', dateFound: '2026-11-01', ...p });
const O = { windowStart: '2026-11-26T05:00:00.000Z', max: 10, payTarget: 140000 };
const kinds = (out: ReturnType<typeof classify>) => out.map(o => o.kind);

describe('duplicate checks against JobPilot', () => {
  it('matches employer + requisition ID first, even when URL and title differ', () => {
    const out = classify([lead({ reqId: 'R-123', url: 'https://acme.wd1.myworkdayjobs.com/x/R-123', title: 'Lead, AI Enablement' })],
      [rec({ id: 'old', company: 'Acme, Inc.', notes: 'Req ID: r-123', title: 'Something else' })], O);
    expect(out[0]).toMatchObject({ kind: 'skip', recordId: 'old' });
    expect((out[0] as { reason: string }).reason).toMatch(/requisition ID/);
  });
  it('then the official URL (tracking params and trailing slash ignored)', () => {
    const out = classify([lead({ url: 'https://job-boards.greenhouse.io/acme/jobs/1/?utm_source=x' })], [rec({ url: 'https://job-boards.greenhouse.io/acme/jobs/1', company: 'Other Co' })], O);
    expect((out[0] as { reason: string }).reason).toMatch(/URL/);
  });
  it('then employer + title (Sr. = Senior)', () => {
    const out = classify([lead({ title: 'Sr. AI Enablement Lead', url: 'https://acme.com/careers/9' })], [rec({ title: 'Senior AI Enablement Lead' })], O);
    expect((out[0] as { reason: string }).reason).toMatch(/title/);
  });
  it('skips an opening already applied to', () => {
    const out = classify([lead({})], [rec({ url: 'https://job-boards.greenhouse.io/acme/jobs/1', status: 'Recruiter Screen' })], O);
    expect((out[0] as { reason: string }).reason).toMatch(/Already applied/);
  });
  it('flags a different role at an employer already applied to, and still adds it', () => {
    const out = classify([lead({})], [rec({ title: 'Data Analyst', status: 'Applied', url: 'https://acme.com/2' })], O);
    expect(out[0].kind).toBe('add');
    expect(out[0].flags.join()).toMatch(/You applied to “Data Analyst”/);
  });
  it('keeps an archived record and flags that the opening is listed again', () => {
    const out = classify([lead({ changeNote: 'pay range added' })], [rec({ url: 'https://job-boards.greenhouse.io/acme/jobs/1', status: 'Archived' })], O);
    expect(out[0].kind).toBe('skip');
    expect(out[0].flags.join()).toMatch(/listed again: pay range added/);
  });
  it('never saves the same opening twice in one run', () => {
    expect(kinds(classify([lead({ rank: 1 }), lead({ rank: 2, url: 'https://job-boards.greenhouse.io/acme/jobs/1?gh_src=abc' })], [], O))).toEqual(['add', 'skip']);
  });
});

describe('verification and scope rules', () => {
  it('holds LinkedIn and job-board links', () => {
    const out = classify([lead({ url: 'https://www.linkedin.com/jobs/view/1' }), lead({ rank: 2, url: 'https://himalayas.app/companies/acme/jobs/x' })], [], O);
    expect(kinds(out)).toEqual(['hold', 'hold']);
  });
  it('keeps official ATS portals (Greenhouse, Workday, Ashby)', () => {
    const urls = ['https://job-boards.greenhouse.io/a/jobs/1', 'https://acme.wd5.myworkdayjobs.com/en-US/x/job/1', 'https://jobs.ashbyhq.com/acme/1'];
    expect(kinds(classify(urls.map((url, i) => lead({ rank: i + 1, url, title: `T${i}` })), [], O))).toEqual(['add', 'add', 'add']);
  });
  it('holds an opening not confirmed on the employer site, or with fewer than two reasons', () => {
    expect(kinds(classify([lead({ availabilityConfirmed: false }), lead({ rank: 2, title: 'B', url: 'https://acme.com/b', reasons: ['one'] })], [], O))).toEqual(['hold', 'hold']);
  });
  it('undated postings: only strong matches, and the date stays Undisclosed', () => {
    const out = classify([lead({ postedDate: 'Undisclosed', matchStrength: 'good' }), lead({ rank: 2, title: 'B', url: 'https://acme.com/b', postedDate: 'Undisclosed', matchStrength: 'strong' })], [], O);
    expect(kinds(out)).toEqual(['skip', 'add']);
    expect(leadNotes(out[1].lead, [], { agent: 'Nura', runId: 'r', dateFound: '2026-12-10' })).toMatch(/Posted: Undisclosed\nFound: 2026-12-10/);
  });
  it('skips postings dated before the search window', () => {
    expect(classify([lead({ postedDate: '2026-11-20' })], [], O)[0]).toMatchObject({ kind: 'skip' });
  });
  it('caps a run at the limit and holds the rest', () => {
    const many = Array.from({ length: 12 }, (_, i) => lead({ rank: i + 1, title: `Role ${i}`, url: `https://acme.com/jobs/${i}` }));
    const out = classify(many, [], O);
    expect(out.filter(o => o.kind === 'add')).toHaveLength(10);
    expect(out.slice(10).every(o => o.kind === 'hold')).toBe(true);
  });
});

describe('pay, notes and parsing', () => {
  it('skips postings whose range tops out below the configured minimum (annual or hourly); missing pay stays Undisclosed', () => {
    expect(baseTop({ basePay: '$110K – $135K' })).toBe(135000);
    expect(baseTop({ basePay: 'Undisclosed' })).toBeNull();
    expect(hourlyTop({ basePay: '$60.50–$75/hr' })).toBe(75);
    expect(baseTop({ basePay: '$60–$75 per hour' })).toBeNull();
    const P = { ...O, payTargetHourly: 70 };
    const out = classify([
      lead({ rank: 1, basePay: '$110,000 - $135,000', url: 'https://acme.com/1' }),
      lead({ rank: 2, basePay: '$55–$65/hr', title: 'B', url: 'https://acme.com/2', employmentType: 'contract, 12 months' }),
      lead({ rank: 3, basePay: '$70–$85/hr', title: 'C', url: 'https://acme.com/3', employmentType: 'contract-to-hire, 6 months' }),
      lead({ rank: 4, basePay: 'Undisclosed', title: 'D', url: 'https://acme.com/4' }),
      lead({ rank: 5, basePay: '$120,000–$140,000', title: 'E', url: 'https://acme.com/5' }),
    ], [], P);
    expect(kinds(out)).toEqual(['skip', 'skip', 'add', 'add', 'add']);
    expect((out[0] as { reason: string }).reason).toMatch(/tops out at \$135,000, below the \$140,000 minimum/);
    expect((out[1] as { reason: string }).reason).toMatch(/\$65\/hr, below the \$70\/hr minimum/);
    expect(leadNotes(out[2].lead, [], { agent: 'Nura', runId: 'r', dateFound: '2026-12-10' })).toContain('Employment: contract-to-hire, 6 months');
  });
  it('writes every brief field into the notes, base and total comp apart', () => {
    const n = leadNotes(lead({ reqId: 'R-9', totalComp: '$200k OTE' }), ['x'], { agent: 'Nura', runId: 'abc', dateFound: '2026-12-10' });
    for (const s of ['Req ID: R-9', 'Posted: 2026-12-05', 'Base pay: $150,000–$180,000 · Total comp (separate): $200k OTE', 'Closest benchmark: Sample', '1. Led', '2. Delivered', 'Biggest gap', 'Flag: x']) expect(n).toContain(s);
  });
  it('maps work arrangement to JobPilot’s remote_type', () => {
    expect([remoteType('Hybrid (Miami)'), remoteType('Remote, US'), remoteType('On-site'), remoteType('')]).toEqual(['hybrid', 'remote', 'on-site', null]);
  });
  it('normalizes URLs but keeps job-id parameters', () => {
    expect(normUrl('https://www.acme.com/careers/?gh_jid=55&utm_source=x')).toBe('acme.com/careers?gh_jid=55');
  });
  it('takes the last ```json block and reports bad JSON instead of guessing', () => {
    const t = 'Report here\n```json\n{"leads":[]}\n```\nmore\n```json\n{"leads":[{"employer":"A","title":"B","url":"https://a.com","reasons":["x","y"]}]}\n```';
    const p = lastJsonBlock(t);
    expect('json' in p && parseLeads(p.json).leads[0].employer).toBe('A');
    expect(lastJsonBlock('no block')).toHaveProperty('error');
    expect(lastJsonBlock('```json\n{bad\n```')).toHaveProperty('error');
    expect(parseLeads({ nope: 1 }).problems[0]).toMatch(/No "leads"/);
  });
});
