import { describe, expect, it } from 'vitest';
import { checkLetters, cleanLetter, letterProblem } from '@/lib/letters';

const body = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const ok = (extra = '') => `Dear Hiring Team,\n\nI am applying for the AI Enablement Lead role at Acme Corp. ${body(240)} ${extra}`;
const job = { company: 'Acme Corp', title: 'AI Enablement Lead' };

describe('letterProblem', () => {
  it('accepts a plain letter of the right length that names the company', () => expect(letterProblem(ok(), job)).toBeNull());
  it('refuses too short and too long', () => {
    expect(letterProblem(`Dear Hiring Team, Acme ${body(50)}`, job)).toMatch(/Only \d+ words/);
    expect(letterProblem(ok(body(200)), job)).toMatch(/words; Randy/);
  });
  it('refuses a missing greeting, a missing company name, clichés, bullets, long dashes and placeholders', () => {
    expect(letterProblem(ok().replace('Dear Hiring Team,', 'Hello'), job)).toMatch(/greeting/);
    expect(letterProblem(ok().replace(/Acme Corp/g, 'the firm'), job)).toMatch(/names the company/);
    expect(letterProblem(ok('I am so excited to join.'), job)).toMatch(/cliché/);
    expect(letterProblem(ok('\n- a bullet'), job)).toMatch(/bullet/);
    expect(letterProblem(ok('It works — well.'), job)).toMatch(/dash/);
    expect(letterProblem(ok('[Your Name]'), job)).toMatch(/placeholder/);
  });
});

describe('cleanLetter / checkLetters', () => {
  it('drops a sign-off the writer added anyway', () => expect(cleanLetter('Dear X,\n\nBody.\n\nSincerely,\nRandy Schutt')).toBe('Dear X,\n\nBody.'));
  it('keeps only listed jobs, one per job, within the limit', () => {
    const jobs = new Map([['a', job], ['b', job], ['c', job]]);
    const r = checkLetters({ letters: [{ applicationId: 'a', letter: ok() }, { applicationId: 'a', letter: ok() }, { applicationId: 'zz', letter: ok() }, { applicationId: 'b', letter: ok() }, { applicationId: 'c', letter: ok() }] }, { jobs, max: 2 });
    expect(r.ok.map(x => x.applicationId)).toEqual(['a', 'b']);
    expect(r.refused.map(x => x.reason)).toEqual(['Not a job on this run’s list.', 'Over the limit of 2 letters.']);
  });
  it('is safe on garbage', () => expect(checkLetters(null, { jobs: new Map(), max: 3 })).toEqual({ ok: [], refused: [] }));
});
