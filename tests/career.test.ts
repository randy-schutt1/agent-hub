import { describe, expect, it } from 'vitest';
import { checkApplyPlan, checkDrafts, checkPicks, submitBatch } from '@/lib/career';

describe('curator picks', () => {
  it('keeps backlog jobs never shortlisted, best rank first, within the limit', () => {
    const r = checkPicks({ picks: [
      { applicationId: 'a3', rank: 3, reason: 'ok' }, { applicationId: 'a1', rank: 1, reason: 'best' }, { applicationId: 'gone', rank: 2, reason: 'x' },
      { applicationId: 'old', rank: 4, reason: 'x' }, { applicationId: 'a2', rank: 5, reason: '' }, { applicationId: 'a4', rank: 6, reason: 'late' },
    ], passed: [{ applicationId: 'a9', reason: 'pay' }] }, { backlog: new Set(['a1', 'a2', 'a3', 'a4', 'old', 'a9']), taken: new Set(['old']), max: 2 });
    expect(r.picks.map(p => p.applicationId)).toEqual(['a1', 'a3']);
    expect(r.refused).toEqual([
      { applicationId: 'gone', reason: 'Not in JobPilot’s Saved backlog now.' }, { applicationId: 'old', reason: 'Already shortlisted before.' },
      { applicationId: 'a2', reason: 'No reason given.' }, { applicationId: 'a4', reason: 'Over the limit of 2 picks.' }]);
    expect(r.passed).toEqual([{ applicationId: 'a9', reason: 'pay' }]);
  });
});

describe('applier', () => {
  it('applies only to open shortlist items, within the per-run limit; drops need a reason', () => {
    const r = checkApplyPlan({ apply: ['s1', { applicationId: 's2' }, 'x9', 's3'], drop: [{ applicationId: 's4', reason: 'closed' }, { applicationId: 's5' }, { applicationId: 's1', reason: 'dup' }] },
      { open: new Set(['s1', 's2', 's3', 's4', 's5']), max: 2 });
    expect(r.apply).toEqual(['s1', 's2']);
    expect(r.refused.map(x => x.applicationId)).toEqual(['x9', 's3']);
    expect(r.drop).toEqual([{ applicationId: 's4', reason: 'closed' }]);
  });
  it('submits only ready jobs, only when on, within the day’s cap', () => {
    expect(submitBatch(['a', 'b', 'c'], { submitOn: true, cap: 5, submittedToday: 3 })).toEqual({ submit: ['a', 'b'], held: ['c'], why: 'Today’s limit is 5 submissions.' });
    expect(submitBatch(['a'], { submitOn: false, cap: 5, submittedToday: 0 }).submit).toEqual([]);
    expect(submitBatch(['a'], { submitOn: true, cap: 2, submittedToday: 2 }).submit).toEqual([]);
  });
});

describe('outreach drafts', () => {
  it('known kinds and ids only, one draft per contact, none for a contact drafted recently', () => {
    const r = checkDrafts({ drafts: [
      { kind: 'linkedin_message', title: 'To Ann', body: 'Hi', contactId: 'c1' },
      { kind: 'linkedin_message', title: 'To Ann again', body: 'Hi', contactId: 'c1' },
      { kind: 'email_blast', title: 'Spam', body: 'x' },
      { kind: 'follow_up_email', title: 'To Bo', body: 'Hi', contactId: 'c2' },
      { kind: 'networking_message', title: 'To ?', body: 'Hi', contactId: 'nobody' },
      { kind: 'networking_message', title: 'Co', body: 'Hi', companyId: 'co1' },
    ] }, { contacts: new Set(['c1', 'c2']), companies: new Set(['co1']), applications: new Set(), recentContacts: new Set(['c2']), max: 5 });
    expect(r.drafts.map(d => d.title)).toEqual(['To Ann', 'Co']);
    expect(r.refused.map(x => x.reason)).toEqual(['That contact already has a recent draft.', 'Unknown kind “email_blast”.', 'That contact already has a recent draft.', 'Unknown contact.']);
  });
});

describe('follow-ups', () => {
  it('reply signals need evidence; follow-ups only for due applications with no reply, one each', async () => {
    const { checkFollowUps } = await import('@/lib/career');
    const r = checkFollowUps({
      updates: [{ applicationId: 'a1', signal: 'no-reply' }, { applicationId: 'a2', signal: 'interview', evidence: 'Recruiter asked for times' }, { applicationId: 'a3', signal: 'rejected' }, { applicationId: 'x', signal: 'no-reply' }, { applicationId: 'a4', signal: 'ghosted', evidence: 'x' }],
      drafts: [{ applicationId: 'a1', title: 'Follow up', body: 'Hi' }, { applicationId: 'a1', title: 'Again', body: 'Hi' }, { applicationId: 'a2', title: 'F', body: 'Hi' }, { applicationId: 'a5', title: 'F', body: 'Hi' }],
    }, { applied: new Set(['a1', 'a2', 'a3', 'a4', 'a5']), due: new Set(['a1', 'a2']), contacts: new Set(), max: 3 });
    expect(r.updates.map(u => [u.applicationId, u.signal])).toEqual([['a1', 'no-reply'], ['a2', 'interview']]);
    expect(r.drafts.map(d => d.title)).toEqual(['Follow up']);
    expect(r.refused.map(x => x.reason)).toEqual([
      'A reply needs evidence (what the email said).', 'Not an application that went out.', 'Unknown signal “ghosted”.',
      'One follow-up per application per run.', 'Only applications with no reply get a follow-up.', 'Not due for a follow-up yet.']);
  });
});
