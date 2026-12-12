import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildingFolder } from '../buildings';
import { readLedger, RoutineError, withLedger, type ResearchRoutine } from '../routine-store';
import { mediaDir, segmentsOf } from '../scout';
import { lastJsonBlock } from '../../leads';
import { transcriptText, type BatchSource, type Segment } from '../../scout';
import { checkInsights, ROLES, type ScoutRecords } from '../../dawah-research';
import type { Kind } from './types';

// The dawah curriculum's research analysts, starting with the Ethnographer (Fahim). A run takes the oldest
// Scout file in research/inbox this analyst hasn't read, with the transcripts the Scout worked from, and
// asks for Insights in the curriculum's format. Everything is in the prompt (Antigravity's plan mode reads
// no files). Agent Hub keeps an Insight only if its evidence exists, corrects "several"/"pervasive" when
// the evidence is one source, keeps new excerpts only if they are in a transcript, and writes
// research/inbox/<date>-<role>-<run>.json and .md. Each Scout file is analysed once.

const TRANSCRIPTS = 450_000, PER = 25_000; // characters of transcript in the prompt

const inboxOf = (rt: ResearchRoutine) => {
  const folder = buildingFolder(rt.buildingId)?.folder;
  if (!rt.inboxDir && !folder) throw new RoutineError('The building has no folder on this Mac.');
  return { folder, inbox: rt.inboxDir || path.join(folder!, 'research', 'inbox') };
};

async function nextScoutFile(rt: ResearchRoutine, inbox: string) {
  const done = new Set((await readLedger(rt.id)).items?.filter(i => i.kind === 'dawah-research').map(i => i.key) ?? []);
  const files = (await fsp.readdir(inbox).catch(() => [] as string[])).filter(f => /-scout-[\w-]+\.json$/.test(f)).sort();
  return files.find(f => !done.has(f));
}

/** The Scout's transcripts for these sources (from its ledger: link → media folder). */
async function transcriptsFor(rt: ResearchRoutine, rec: ScoutRecords): Promise<BatchSource[]> {
  const keyOf = new Map(((await readLedger(rt.scoutRoutineId)).items ?? []).map(i => [String((i.data as { url?: string } | undefined)?.url ?? ''), i.key]));
  const out: BatchSource[] = [];
  for (const s of rec.sources) {
    const key = keyOf.get(s.url);
    const segments: Segment[] = key ? await segmentsOf({ dir: mediaDir(key) }) : [];
    if (!segments.length) continue;
    out.push({ sid: s.id, key: key!, url: s.url, title: s.title, channel: s.ministry, published: s.published, durationMin: s.duration_min, platform: s.platform,
      transcript: s.transcript === 'text' ? 'captions' : s.transcript, lang: s.languages[0] ?? null, candidate: { url: s.url }, segments });
  }
  return out;
}

async function load(rt: ResearchRoutine, file: string) {
  const { inbox } = inboxOf(rt);
  const rec = JSON.parse(await fsp.readFile(path.join(inbox, file), 'utf8')) as ScoutRecords;
  if (!Array.isArray(rec.sources)) throw new RoutineError(`${file} has no sources list.`);
  rec.excerpts = Array.isArray(rec.excerpts) ? rec.excerpts : [];
  return { rec, transcripts: await transcriptsFor(rt, rec) };
}

export const researchKind: Kind<ResearchRoutine> = {
  inline: true, freshSession: true,

  async prepare(rt, _dir, write) {
    const R = ROLES[rt.role];
    const { folder, inbox } = inboxOf(rt);
    const file = await nextScoutFile(rt, inbox);
    if (!file) throw new RoutineError(`Nothing new from the Scout for ${R.title} to read in ${inbox}.`, 409);
    const { rec, transcripts } = await load(rt, file);
    await write('input.json', JSON.stringify({ file }), 'the Scout file this run analyses');
    const read = (f: string) => fsp.readFile(path.join(folder!, 'agents', f), 'utf8').catch(() => { throw new RoutineError(`The curriculum file agents/${f} is missing.`); });
    // the role file without its "paste the Scout's JSON here" ending: Agent Hub supplies the input below
    const role = (await read(`roles/${rt.role}.md`)).split(/\n## Input: /)[0];
    let room = TRANSCRIPTS;
    const ts = transcripts.map(t => {
      const x = transcriptText(t.segments!, Math.min(PER, room)); room = Math.max(2000, room - x.text.length);
      return `### ${t.sid}: ${t.title} (${t.transcript === 'machine-transcript' ? 'machine transcript, expect errors' : t.transcript})${x.cut ? ' — first part only' : ''}\n${x.text}`;
    });
    return { extra: `${await read('shared/mission.md')}\n\n${await read('shared/research-rules.md')}\n\n${await read('contracts.md')}\n\n${role}

## The Scout's records (${file})
\`\`\`json
${JSON.stringify({ brief: rec.brief, sources: rec.sources, excerpts: rec.excerpts })}
\`\`\`

## The transcripts behind them
${ts.length ? ts.join('\n\n') : '(none: work from the excerpts only)'}` };
  },

  prompt(rt, c) {
    const R = ROLES[rt.role];
    return `You are ${c.agentName}, ${R.title} of the Haitian dawah curriculum team. This is an Agent Hub routine run (${c.runLabel}, ${c.trigger}), stage: analysis. Today is ${c.today}.

${c.extra}

## How this run differs from your role file
- Your input is above: the Scout's records and, where Agent Hub has them, the full transcripts they came from. You can't open links in this run.
- You may add excerpts (from E${R.firstId}) only by copying words exactly from those transcripts, same words and order, without the [mm:ss] marks. Agent Hub checks each against the transcript and sets "where" itself.
- Cite evidence by the IDs above (S…, E…) or your new excerpts. Agent Hub drops any Insight whose evidence isn't in this set, and marks it one-source if all its evidence comes from one source.
- "external": only sources a web search showed you, as title + link, and say in the claim that they weren't opened.
- Machine transcripts contain recognition errors; don't build a claim on a single garbled phrase.
${R.rules.map(x => `- ${x}`).join('\n')}

<run-brief>
${c.brief.trim()}
</run-brief>

## Your answer
1. The short report your role file describes.
2. Then, last, one fenced \`\`\`json block: the envelope from the data contracts with "agent": "${rt.role}", "brief", "date", "insights" and, if you added any, "excerpts". Nothing after it.`;
  },

  async finish(rt, r, text, c) {
    const R = ROLES[rt.role];
    const { file } = JSON.parse(await fsp.readFile(path.join(r.routine!.contextDir, 'input.json'), 'utf8')) as { file: string };
    const block = lastJsonBlock(text);
    if ('error' in block) return { fail: `${R.title}’s answer had no usable JSON: ${block.error.replace('lead list', 'insight list')}` };
    const { rec, transcripts } = await load(rt, file);
    const res = checkInsights(block.json, rt.role, rec, transcripts, { maxNewExcerptsPerSource: rt.maxNewExcerpts });
    if (!res.insights.length) return { fail: `No usable insights${res.rejected.length ? `: ${res.rejected.slice(0, 6).map(x => `${x.id} ${x.reason}`).join('; ')}` : ''}.` };
    const { inbox } = inboxOf(rt);
    const base = path.join(inbox, `${c.today}-${rt.role}-${r.id}`);
    const brief = (block.json as { brief?: unknown })?.brief;
    await fsp.writeFile(`${base}.json`, JSON.stringify({ agent: rt.role, brief: typeof brief === 'string' ? brief : '', date: c.today, input: file, insights: res.insights, excerpts: res.excerpts }, null, 2) + '\n');
    const byType = R.types.map(t => `${t} ${res.insights.filter(i => i.type === t).length}`).join(', ');
    const checks = `## Agent Hub's checks\n- Read: ${file} (${rec.sources.length} sources, ${rec.excerpts.length} excerpts, ${transcripts.length} transcripts).\n- Insights kept: ${res.insights.length} (${byType}); new excerpts kept: ${res.excerpts.length}; dropped: ${res.rejected.length}.\n${res.rejected.map(x => `  - ${x.id}: ${x.reason}`).join('\n')}${res.notes.length ? `\n- Corrected:\n${res.notes.map(x => `  - ${x.id}: ${x.note}`).join('\n')}` : ''}`;
    await fsp.writeFile(`${base}.md`, `# ${R.title[0].toUpperCase()}${R.title.slice(1)}: run ${r.id} (${c.today})\n\n${block.report}\n\n${checks}\n`);
    const at = new Date().toISOString();
    await withLedger(rt.id, l => { l.items = [...(l.items ?? []), { kind: rt.kind, key: file, runId: r.id, at, outcome: 'analyzed', data: { insights: res.insights.length } }]; });
    return {
      outcome: 'success', counts: { insights: res.insights.length, newExcerpts: res.excerpts.length, dropped: res.rejected.length, corrected: res.notes.length },
      summary: `${res.insights.length} insights from ${file}${res.rejected.length ? `, ${res.rejected.length} dropped` : ''}`,
      body: `\n## Report (${c.agentName})\n\n${block.report}\n\n${checks}\n\nSaved: ${base}.json and .md\n`,
    };
  },
};
