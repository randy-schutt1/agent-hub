import { describe, expect, it } from 'vitest';
import { isQuotaError, nextRunAt, routinePrompt, searchWindow } from '@/lib/routine';

const TZ = 'America/New_York';
const W = { tz: TZ, lookbackDays: 14, overlapHours: 24 };

describe('search window', () => {
  it('first run: midnight Eastern, 14 calendar days back', () => {
    const w = searchWindow(undefined, new Date('2026-12-10T15:30:00Z'), W);
    expect(w).toMatchObject({ basis: 'first', from: '2026-11-26T05:00:00.000Z' }); // Nov 26 00:00 EST
  });
  it('first run across a DST change uses that day’s offset', () => {
    expect(searchWindow(undefined, new Date('2026-11-10T15:00:00Z'), W).from).toBe('2026-10-27T04:00:00.000Z'); // Oct 27 00:00 EDT
  });
  it('later runs: last successful search minus 24 hours', () => {
    const w = searchWindow('2026-12-10T13:00:00.000Z', new Date('2026-12-11T13:00:00Z'), W);
    expect(w).toEqual({ basis: 'since-last-success', from: '2026-12-09T13:00:00.000Z', to: '2026-12-11T13:00:00.000Z' });
  });
});

describe('daily schedule', () => {
  it('next 8:00 Eastern, today or tomorrow', () => {
    expect(nextRunAt('08:00', TZ, new Date('2026-12-10T12:59:00Z')).toISOString()).toBe('2026-12-10T13:00:00.000Z');
    expect(nextRunAt('08:00', TZ, new Date('2026-12-10T13:00:00Z')).toISOString()).toBe('2026-12-11T13:00:00.000Z');
    expect(nextRunAt('08:00', TZ, new Date('2026-07-01T20:00:00Z')).toISOString()).toBe('2026-07-02T12:00:00.000Z'); // EDT
  });
});

describe('quota errors and the prompt', () => {
  it('recognizes out-of-tokens errors, not other failures', () => {
    expect(isQuotaError("You've hit your usage limit. Try again in 3 days.")).toBe(true);
    expect(isQuotaError('429 Too Many Requests')).toBe(true);
    expect(isQuotaError('Codex rejected model “x”: not supported')).toBe(false);
  });
  it('carries the whole brief, the window, the inputs and the JSON contract', () => {
    const p = routinePrompt({ agentName: 'Nura', brief: 'BRIEF-TEXT', runLabel: 'x', trigger: 'schedule', tz: TZ, today: '2026-12-10',
      window: { from: '2026-11-26T05:00:00.000Z', to: '2026-12-10T13:00:00.000Z', basis: 'first' }, contextDir: '/ctx',
      files: [{ name: 'jobpilot-records.tsv', about: 'records' }], maxLeads: 10, payTarget: 140000 });
    for (const s of ['You are Nura', 'BRIEF-TEXT', 'Nov 26', '/ctx', 'jobpilot-records.tsv', '```json', 'Never use LinkedIn', '$140,000', 'at most 10 leads']) expect(p).toContain(s);
  });
});
