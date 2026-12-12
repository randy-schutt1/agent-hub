import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildingFolder } from '../buildings';
import { readLedger, RoutineError, withLedger, type ScoutRoutine } from '../routine-store';
import { createBatch, fetchCandidates, finishBatch, readBatches, segmentsOf, workingBatch, type Batch } from '../scout';
import { lastJsonBlock } from '../../leads';
import { checkExcerpts, formatChannelsMd, mergeChannels, parseCandidates, transcriptText, type BatchSource, type ChannelsDoc } from '../../scout';
import type { Kind, PromptCtx } from './types';

// The Scout of the Haitian dawah curriculum (writing/haitian-dawah-curriculum): finds public sermons by
// Haitian pastors and logs them with verbatim excerpts, in two runs on one conversation.
//   1. search: the model searches the web and proposes candidates (Antigravity's plan mode can search
//      but not open pages, so it never has to). Agent Hub opens every link itself (scout.ts), reads the
//      facts and captions, and queues Kreyòl audio for the Kreyòl speech model.
//   2. excerpt: once the words are in, the model gets the transcripts and logs Source Records and
//      Excerpts. Agent Hub keeps an excerpt only if its words are in the transcript (lib/scout.ts) and
//      writes the result to the curriculum's research/inbox/.
// The mission, rules and record formats come from the curriculum folder, so they have one source.

const PER_TRANSCRIPT = 30_000, ALL_TRANSCRIPTS = 600_000; // characters of transcript in the excerpt prompt

async function curriculum(rt: ScoutRoutine) {
  const folder = buildingFolder(rt.buildingId)?.folder;
  if (!folder) throw new RoutineError('The Scout’s building has no folder on this Mac.');
  const read = (f: string) => fsp.readFile(path.join(folder, 'agents', f), 'utf8').catch(() => { throw new RoutineError(`The curriculum file agents/${f} is missing in ${folder}.`); });
  return { folder, mission: await read('shared/mission.md'), rules: await read('shared/research-rules.md'), contracts: await read('contracts.md') };
}

async function knownKeys(id: string) {
  return new Map((await readLedger(id)).items?.filter(i => i.kind === 'dawah-scout').map(i => [i.key, String((i.data as { title?: string } | undefined)?.title ?? i.key)]) ?? []);
}

function channelsPath(rt: ScoutRoutine, folder?: string) {
  if (rt.channelsFile) return rt.channelsFile;
  const f = folder ?? buildingFolder(rt.buildingId)?.folder;
  return f ? path.join(f, 'reference', 'channels.json') : null;
}

async function readChannels(file: string | null): Promise<ChannelsDoc> {
  if (!file) return { version: 1, queriesTried: [], channels: [] };
  try {
    const d = JSON.parse(await fsp.readFile(file, 'utf8')) as ChannelsDoc;
    return d && Array.isArray(d.channels) ? { version: 1, queriesTried: Array.isArray(d.queriesTried) ? d.queriesTried : [], channels: d.channels } : { version: 1, queriesTried: [], channels: [] };
  } catch {
    return { version: 1, queriesTried: [], channels: [] };
  }
}

async function saveChannels(file: string | null, doc: ChannelsDoc) {
  if (!file) return;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(doc, null, 2) + '\n');
  await fsp.writeFile(file.replace(/\.json$/, '.md'), formatChannelsMd(doc));
}

/** The sources the excerpt run sees, S1… in the job's order (the finish step rebuilds the same list). */
async function batchSources(b: Batch): Promise<BatchSource[]> {
  return Promise.all(b.items.map(async (it, i) => {
    const segments = it.state === 'ready' ? await segmentsOf(it) : [];
    return { sid: `S${i + 1}`, key: it.key, url: it.url, title: it.title, channel: it.channel, published: it.published, durationMin: it.durationMin, platform: it.platform,
      transcript: segments.length ? it.transcript : 'none', lang: it.lang, candidate: it.candidate, segments, note: it.note };
  }));
}

function sourceBlock(s: BatchSource, room: number) {
  const words = s.transcript === 'captions' ? 'captions uploaded with the video' : s.transcript === 'auto-captions' ? 'the platform’s automatic captions'
    : s.transcript === 'machine-transcript' ? 'a machine transcript from a Haitian Creole speech model (expect errors: names, Bible references and some words may be wrong)' : 'none';
  const c = s.candidate;
  const t = s.segments?.length ? transcriptText(s.segments, Math.min(PER_TRANSCRIPT, room)) : null;
  return { text: `### ${s.sid}
- Title: ${s.title}
- Channel: ${s.channel ?? 'unknown'} · published ${s.published ?? 'unknown'} · ${s.durationMin ?? '?'} min · ${s.platform}
- Words: ${words}${s.note ? ` (${s.note})` : ''}
- Your search notes: speaker ${c.speaker || '?'}; ministry ${c.ministry || '?'}; place ${c.place || '?'}; ${c.why || ''}
${t ? `\nTranscript${t.cut ? ' (first part only)' : ''}:\n${t.text}` : ''}`, used: t?.text.length ?? 0 };
}

export const scoutKind: Kind<ScoutRoutine> = {
  inline: true, freshSession: true, slow: true,

  async prepare(rt, dir, write, files, stage) {
    const cur = await curriculum(rt);
    if (!stage) {
      const busy = await workingBatch(rt.id);
      if (busy) throw new RoutineError(`The Scout is still working on run ${busy.searchRunId}’s sources (${busy.state === 'excerpting' ? 'picking excerpts' : 'fetching and transcribing'}). Wait for it to finish.`, 409);
      const known = [...(await knownKeys(rt.id)).values()];
      const chanDoc = await readChannels(channelsPath(rt, cur.folder));
      const mode = rt.searchMode ?? 'deep';
      const skipped = chanDoc.channels.filter(c => c.status === 'skip').map(c => c.name);
      const mined = chanDoc.channels.filter(c => c.status === 'active' || c.status === 'exhausted').map(c => `${c.name} (${c.videosLogged} logged)`);
      const priority = chanDoc.channels.filter(c => c.status === 'priority').map(c => c.name);
      const channelSection = [
        `## Channel registry (YouTube-first, mode: ${mode})`,
        priority.length ? `- Priority channels: ${priority.join(', ')}` : '',
        skipped.length ? `- Skipped channels (NEVER propose these again): ${skipped.join(', ')}` : '',
        mined.length ? `- Already discovered (${mined.length})${mode === 'periodic' ? ' — DO NOT propose these again; find NEW accounts' : ''}: ${mined.slice(0, 60).join(', ')}` : '- No channels logged yet.',
        chanDoc.queriesTried.length ? `- Queries already tried (try fresh angles/words in periodic mode): ${chanDoc.queriesTried.slice(-30).join(' | ')}` : '',
      ].filter(Boolean).join('\n');
      return { extra: `${cur.mission}\n\n${cur.rules}\n\n${channelSection}\n\n## Already logged in earlier runs (don’t propose these again)\n${known.length ? known.slice(-150).map(t => `- ${t}`).join('\n') : '- none yet'}` };
    }
    const b = (await readBatches()).batches.find(x => x.id === stage.ref);
    if (!b) throw new RoutineError(`The Scout’s job ${stage.ref} is gone.`);
    const srcs = await batchSources(b);
    let room = ALL_TRANSCRIPTS;
    const blocks = srcs.map(s => { const x = sourceBlock(s, room); room = Math.max(2000, room - x.used); return x.text; });
    await write('sources.json', JSON.stringify(srcs.map(s => ({ sid: s.sid, key: s.key, url: s.url, title: s.title, transcript: s.transcript, segments: s.segments?.length ?? 0 })), null, 1), 'the sources this run logs');
    void files; void dir;
    return { extra: `${cur.mission}\n\n${cur.rules}\n\n${cur.contracts}\n\n## The sources Agent Hub opened\n\n${blocks.join('\n\n')}` };
  },

  prompt(rt, c: PromptCtx) {
    const head = `You are ${c.agentName}, the Scout of the Haitian dawah curriculum team. This is an Agent Hub routine run (${c.runLabel}, ${c.trigger}), stage: ${c.stage?.name ?? 'search'}. Today is ${c.today}.`;
    const brief = `<run-brief>\n${c.brief.trim()}\n</run-brief>`;
    if (!c.stage) {
      const mode = rt.searchMode ?? 'deep';
      const modeNote = mode === 'periodic'
        ? '- **Periodic discovery (YouTube first):** Skip every channel already listed above (except priority channels if needed for new uploads). Rotate NEW Kreyòl/French/diaspora keywords and search strategies (diaspora cities Miami/Boston/NY/Montreal, testimony/deliverance/end-times/Vodou-to-Christ terms, local churches) to uncover newly active accounts.'
        : '- **Deep initial sweep (YouTube first):** Start with YouTube priority channels and broad Kreyòl/French searches across all Meccan themes to map the main Haitian Pentecostal/charismatic channels.';
      return `${head}

${c.extra}

## Your job in this run: search only
Agent Hub opens every link you give with its own tools, reads each page's title, channel, date, length and captions, transcribes Kreyòl audio with a Haitian Creole speech model, and then sends you the transcripts in a second run where you pick the excerpts. So in this run:
${modeNote}
- Use web search to find public sermons and teachings that fit the brief below. You can't open pages in this run; you don't need to.
- Give each candidate's link exactly as your search returned it (a Google redirect link is fine). Agent Hub follows every link and drops those that don't open.
- Recordings only (YouTube first; also Facebook, TikTok and other video or audio pages): Agent Hub can't read articles yet.
- Up to ${rt.maxCandidates} candidates; more than the brief asks for is good, since some links fail. At most ${rt.maxPerSpeaker} from one pastor.
- Search in Kreyòl, French and English. Kreyòl terms to try (spellings vary): predikasyon, mesaj, pastè ayisyen, legliz, kwazad, batay espirityèl, delivrans, san Jezi, Sentespri / Lespri Sen, pale an lang, Trinite, Jezi se Bondye, lanfè, syèl la, paradi, jou jijman, lapriyè ak jèn, temwayaj ansyen ougan, vodou, lwa, maji, Satan. French: prédication haïtienne, pasteur haïtien, église évangélique haïtienne, pentecôtiste.
- Everything you say about a candidate other than its link is a lead, not a fact: write "unknown" rather than guess.

${brief}

## Your answer
1. A short report: the queries you used, and the themes or groups you couldn't find well.
2. Then, last, one fenced \`\`\`json block:
\`\`\`
{"queries_used":["query 1","query 2"],"candidates":[{"url":"link as returned by search","title":"","speaker":"","ministry":"","place":"","audience":"haiti | diaspora | both | unknown","languages":["ht"],"tradition":"pentecostal | charismatic | ... | unknown","topics":["from the topic list"],"why":"one line"}]}
\`\`\`
Topic list: god-nature, trinity, jesus-divinity, holy-spirit, prophets, scripture, salvation, blood-of-jesus, spiritual-warfare, deliverance, demons-jinn, angels, vodou-lwa, curses-protection, healing-miracles, prophecy-tongues, prayer-fasting, death-afterlife, heaven-paradise, hell, judgment, resurrection, islam-muslims, identity-culture, suffering-hope, prosperity, morality, other.`;
    }

    return `${head}

${c.extra}

## Your job in this run: log the sources and pick excerpts
Above are the sources Agent Hub opened from your search, S1 onward, with facts it read from each page and, where it got them, the words with their times.
- Write a Source Record for every source above, with its id (S1, S2…). Agent Hub sets url, title, published, duration_min, platform, transcript and reviewed itself; you add speaker, ministry, tradition, place, audience, languages, topics, why and notes.
- Take 1 to ${rt.maxExcerpts} excerpts per source that has words: a few sentences that matter for the brief (how the speaker describes God, Jesus, the Spirit, the unseen, the afterlife, Islam or Vodou; lines the congregation answers to; Bible verses leaned on). Copy the words exactly from the transcript lines: same words, same order, no corrections, without the [mm:ss] marks. At least 4 words, at most about 80. Agent Hub checks every excerpt against the transcript, drops any that don't match, and sets "where" from the transcript times.
- A machine transcript can be wrong. If a passage is too garbled to quote, skip it; if the whole transcript is, take no excerpt and say so in that source's notes. Never fix or reconstruct words.
- gloss_en: a faithful English rendering of the excerpt as transcribed.

${brief}

## Your answer
1. A short report: a table of the sources (id, speaker, ministry, place, language, topics), then gaps: themes or groups missing, and sources with no words that are worth transcribing.
2. Then, last, one fenced \`\`\`json block: the envelope from the data contracts with "agent": "scout", "brief", "date", "sources" and "excerpts". Nothing after it.`;
  },

  async finish(rt, r, text, c) {
    const block = lastJsonBlock(text);
    const stage = r.routine?.stage;
    if (!stage) {
      if ('error' in block) return { fail: `The search answer had no usable candidate list: ${block.error.replace('lead list', 'candidate list')}` };
      const { candidates, dropped: bad } = parseCandidates(block.json, rt.maxCandidates);
      if (!candidates.length) return { fail: `The search returned no candidates with a link.${bad.length ? ` ${bad.join('; ')}` : ''}` };
      const known = new Set((await knownKeys(rt.id)).keys());
      const cFile = channelsPath(rt);
      const chanDoc = await readChannels(cFile);
      const mode = rt.searchMode ?? 'deep';
      const { items, dropped, observations } = await fetchCandidates(candidates, known, {
        maxPerSpeaker: rt.maxPerSpeaker, maxTranscribe: rt.maxTranscribe, maxMinutes: rt.maxMinutes,
        searchMode: mode, channels: chanDoc.channels,
      });
      const rawQueries = (block.json as { queries_used?: unknown })?.queries_used;
      const queries = Array.isArray(rawQueries) ? rawQueries.map(x => String(x || '').trim()).filter(Boolean).slice(0, 20) : [];
      const merged = mergeChannels(chanDoc, observations, c.today, queries);
      await saveChannels(cFile, merged.doc);
      if (!items.length) return { fail: `None of the ${candidates.length} candidates could be used: ${[...bad, ...dropped].slice(0, 12).join('; ')}` };
      const b = await createBatch({ routineId: rt.id, searchRunId: r.id, sessionId: r.newSessionId ?? r.sessionId, provider: r.agent, model: r.model,
        trigger: r.routine!.trigger, dispatch: r.routine!.dispatch, input: r.routine!.input, items });
      const n = (s: string) => items.filter(i => i.state === s).length;
      const counts = { candidates: candidates.length, opened: items.length, withWords: n('ready'), toTranscribe: n('queued'), dropped: bad.length + dropped.length };
      const rows = items.map(i => `| ${i.title.replace(/\|/g, '/')} | ${i.channel ?? '?'} | ${i.durationMin ?? '?'} min | ${i.state === 'ready' ? i.transcript : i.state === 'queued' ? 'to transcribe' : `none: ${i.note ?? i.state}`} |`).join('\n');
      return {
        outcome: 'held', pending: true, counts,
        summary: `${items.length} of ${candidates.length} links opened; ${counts.withWords} with words, ${counts.toTranscribe} to transcribe`,
        body: `\n## Search (${c.agentName})\n\n${block.report}\n\n## What Agent Hub opened (job ${b.id})\n\n| Title | Channel | Length | Words |\n|---|---|---|---|\n${rows}\n${[...bad, ...dropped].length ? `\n**Dropped:**\n${[...bad, ...dropped].map(d => `- ${d}`).join('\n')}\n` : ''}\nNext: ${counts.toTranscribe ? `the Kreyòl model transcribes ${counts.toTranscribe} recording(s), one at a time; then ` : ''}the excerpt run starts on its own.\n`,
      };
    }

    const b = (await readBatches()).batches.find(x => x.id === stage.ref);
    if (!b) return { fail: `The Scout’s job ${stage.ref} is gone.` };
    if ('error' in block) { await finishBatch(b.id, 'excerpt answer unusable'); return { fail: `The excerpt answer had no usable JSON: ${block.error.replace('lead list', 'record list')}` }; }
    const srcs = await batchSources(b);
    const { sources, excerpts, rejected } = checkExcerpts(block.json, srcs, { maxPerSource: rt.maxExcerpts });
    const folder = buildingFolder(rt.buildingId)?.folder;
    const outDir = rt.outDir || (folder ? path.join(folder, 'research', 'inbox') : null);
    if (!outDir) { await finishBatch(b.id, 'no folder'); return { fail: 'The Scout’s building has no folder on this Mac to save to.' }; }
    const brief = (block.json as { brief?: unknown })?.brief;
    const envelope = { agent: 'scout', brief: typeof brief === 'string' ? brief : '', date: c.today, sources, excerpts };
    await fsp.mkdir(outDir, { recursive: true });
    const base = path.join(outDir, `${c.today}-scout-${r.id}`);
    const checks = `## Agent Hub's checks\n- Sources: ${sources.length} (${sources.filter(s => s.reviewed !== 'not-reviewed').length} with words). Link, title, date, length and how the words were got come from the page, not the model.\n- Excerpts kept: ${excerpts.length}; dropped: ${rejected.length}. Each kept excerpt's text is the transcript's own words, and its time is the transcript's.\n${rejected.map(x => `  - ${x.id} (${x.source}): ${x.reason}`).join('\n')}`;
    await fsp.writeFile(`${base}.json`, JSON.stringify(envelope, null, 2) + '\n');
    await fsp.writeFile(`${base}.md`, `# Scout run ${r.id} (${c.today})\n\n${block.report}\n\n${checks}\n`);
    const at = new Date().toISOString();
    await withLedger(rt.id, l => { l.items = [...(l.items ?? []), ...srcs.map(s => ({ kind: rt.kind, key: s.key, runId: r.id, at, outcome: 'logged', data: { title: s.title, url: s.url } }))]; });
    await finishBatch(b.id);
    const counts = { sources: sources.length, excerpts: excerpts.length, rejected: rejected.length, machineTranscripts: srcs.filter(s => s.transcript === 'machine-transcript').length };
    return {
      outcome: 'success', counts,
      summary: `${sources.length} sources, ${excerpts.length} excerpts checked against the transcripts${rejected.length ? `, ${rejected.length} dropped` : ''}`,
      body: `\n## Excerpts (${c.agentName})\n\n${block.report}\n\n${checks}\n\nSaved: ${base}.json and .md\n`,
    };
  },
};
