import { describe, expect, it } from 'vitest';
import { capPerSpeaker, checkExcerpts, locate, norm, parseCandidates, parseJson3, pickCaptions, tokenize, type BatchSource, type Segment } from '@/lib/scout';

// The Scout's pure parts: reading the search stage's candidates, choosing captions, and keeping an
// excerpt only when its words are in the transcript.

const segs: Segment[] = [
  { start: 0, end: 6, text: 'Frè m yo, Bondye se yon sèl Bondye.' },
  { start: 6, end: 14, text: 'Men nou konnen Papa a, Pitit la ak Sentespri a se twa moun nan yon sèl Bondye.' },
  { start: 14, end: 22, text: 'Pa san Jezi, tout lwa ak tout demon dwe soti!' },
  { start: 125, end: 131, text: 'Lanfè a se yon kote dife ki pa janm etenn.' },
];
const src = (p: Partial<BatchSource> = {}): BatchSource => ({ sid: 'S1', key: 'youtube:a', url: 'https://www.youtube.com/watch?v=a', title: 'Page title', channel: 'Legliz X', published: '2025-03-01',
  durationMin: 41, platform: 'youtube', transcript: 'machine-transcript', lang: 'ht', candidate: { url: 'u', speaker: 'Pastè A', why: 'Trinity sermon' }, segments: segs, ...p });

describe('search candidates', () => {
  it('keeps one per link, needs a link, cuts at the limit, keeps only listed values', () => {
    const { candidates, dropped } = parseCandidates({ candidates: [
      { url: 'https://youtu.be/1', title: 'A', languages: ['ht', 'xx'], topics: ['trinity', 'made-up'], audience: 'Diaspora', tradition: 'pentecostal' },
      { url: 'https://youtu.be/1', title: 'A again' },
      { url: 'not a link', title: 'B' },
      { url: 'https://youtu.be/3', title: 'C' },
      { url: 'https://youtu.be/4', title: 'D' },
    ] }, 2);
    expect(candidates.map(c => c.url)).toEqual(['https://youtu.be/1', 'https://youtu.be/3']);
    expect(candidates[0]).toMatchObject({ languages: ['ht'], topics: ['trinity'], audience: 'diaspora', tradition: 'pentecostal' });
    expect(dropped).toEqual(['B: no usable link', 'D: over the limit of 2']);
    expect(parseCandidates({}, 5).candidates).toEqual([]);
  });

  it('caps sources per speaker', () => {
    const r = capPerSpeaker([{ key: 'a', who: 'Pastè Jan' }, { key: 'b', who: 'pastè jan' }, { key: 'c', who: 'Pastè Pyè' }], 1);
    expect(r.keep.map(x => x.key)).toEqual(['a', 'c']);
    expect(r.dropped.map(x => x.key)).toEqual(['b']);
  });
});

describe('captions', () => {
  it('real captions in the spoken language win; YouTube’s own recognition only for French or English, never for Kreyòl', () => {
    expect(pickCaptions('ht', { ht: [] }, { 'en-orig': [] })).toEqual({ lang: 'ht', auto: false });
    expect(pickCaptions('ht', undefined, { 'en-orig': [], ht: [] })).toBeNull(); // auto "ht" is a machine translation of a wrong English track
    expect(pickCaptions('fr', undefined, { 'fr-orig': [] })).toEqual({ lang: 'fr-orig', auto: true });
    expect(pickCaptions('fr', undefined, { 'en-orig': [] })).toBeNull();
    expect(pickCaptions(null, { fr: [] }, undefined)).toBeNull();
  });
  it('reads json3', () => {
    expect(parseJson3(JSON.stringify({ events: [{ tStartMs: 1500, dDurationMs: 2000, segs: [{ utf8: 'Bon' }, { utf8: 'jou\n' }] }, { tStartMs: 4000, segs: [{ utf8: '\n' }] }] })))
      .toEqual([{ start: 1.5, end: 3.5, text: 'Bonjou' }]);
    expect(parseJson3('nope')).toEqual([]);
  });
});

describe('finding a quote in a transcript', () => {
  it('ignores case, accents and punctuation', () => {
    expect(norm('Pa san Jezi, tout LWA!')).toBe('pa san jezi tout lwa');
    expect(norm('Sèl Bondye')).toBe('sel bondye');
  });
  it('finds an exact quote and a quote with one word changed', () => {
    const t = tokenize(segs);
    expect(locate('tout lwa ak tout demon dwe soti', t)).toMatchObject({ edits: 0 });
    expect(locate('Papa a, Pitit la ak Lespri Sen a se twa moun', t)!.edits).toBe(2); // "Sentespri" vs "Lespri Sen": one replaced, one extra
  });
});

describe('checking the excerpt answer', () => {
  it('keeps quotes that are in the transcript, in its own words and times; drops the rest; Agent Hub’s facts win', () => {
    const answer = {
      sources: [{ id: 'S1', title: 'WRONG', url: 'https://made.up', speaker: 'Pastè A', tradition: 'pentecostal', topics: ['trinity', 'hell'], why: 'Trinity and hell', reviewed: 'full' }],
      excerpts: [
        { id: 'E1', source: 'S1', text: 'pa san jezi tout lwa ak tout demon dwe soti', gloss_en: 'By the blood of Jesus…', confidence: 'high', topics: ['blood-of-jesus', 'vodou-lwa'] },
        { id: 'E2', source: 'S1', text: 'Lanfè a se yon kote dife ki pa janm fini', gloss_en: 'Hell is…', confidence: 'low' },
        { id: 'E3', source: 'S1', text: 'Mizilman yo pa konnen Bondye ditou', gloss_en: 'invented' },
        { id: 'E4', source: 'S9', text: 'Bondye se yon sèl Bondye ditou', gloss_en: 'x' },
        { id: 'E5', source: 'S1', text: 'Bondye se', gloss_en: 'too short' },
      ],
    };
    const r = checkExcerpts(answer, [src()], { maxPerSource: 3 });
    expect(r.sources[0]).toMatchObject({ id: 'S1', title: 'Page title', url: 'https://www.youtube.com/watch?v=a', duration_min: 41, published: '2025-03-01',
      transcript: 'machine-transcript', reviewed: 'full', speaker: 'Pastè A', topics: ['trinity', 'hell'] });
    expect(r.excerpts.map(e => [e.id, e.text, e.where, e.confidence, e.heard_as])).toEqual([
      ['E1', 'Pa san Jezi, tout lwa ak tout demon dwe soti!', '00:14-00:22', 'medium', 'machine-transcript'], // machine words never "high"
      ['E2', 'Lanfè a se yon kote dife ki pa janm etenn.', '02:05-02:11', 'low', 'machine-transcript'],   // one word off: the transcript's words are kept
    ]);
    expect(r.rejected.map(x => [x.id, x.reason.split(' (')[0]])).toEqual([
      ['E3', 'quote not found in the transcript'], ['E4', 'no such source in this batch'], ['E5', 'quote too short to check'],
    ]);
  });

  it('a source with no words takes no excerpts and is not-reviewed; the per-source limit holds', () => {
    const r = checkExcerpts({ excerpts: [
      { id: 'E1', source: 'S2', text: 'anything at all here now' },
      { id: 'E2', source: 'S1', text: 'Bondye se yon sèl Bondye' }, { id: 'E3', source: 'S1', text: 'tout lwa ak tout demon dwe soti' },
    ] }, [src(), src({ sid: 'S2', key: 'youtube:b', segments: [], transcript: 'none', note: 'over the limit' })], { maxPerSource: 1 });
    expect(r.excerpts.map(e => e.id)).toEqual(['E2']);
    expect(r.rejected.map(x => x.id)).toEqual(['E1', 'E3']);
    expect(r.sources[1]).toMatchObject({ reviewed: 'not-reviewed', transcript: 'none', notes: 'over the limit' });
  });
});

describe('the routine watcher', () => {
  it('always runs the latest code after a reload', async () => {
    const { vi } = await import('vitest');
    const g = globalThis as { __agentHubRoutineWatch?: ReturnType<typeof setInterval>; __agentHubWatchTick?: () => Promise<void> };
    const stale = setInterval(() => {}, 1e9);
    g.__agentHubRoutineWatch = stale; g.__agentHubWatchTick = async () => { throw new Error('old code'); };
    vi.resetModules();
    const { ensureWatcher } = await import('@/lib/server/routines');
    ensureWatcher(); // the interval already exists (started before the "reload"); its tick must now be the new code
    expect(g.__agentHubRoutineWatch).toBe(stale);
    expect(g.__agentHubWatchTick!.name).toBe('watchTick');
    clearInterval(stale); g.__agentHubRoutineWatch = undefined;
  });
});
