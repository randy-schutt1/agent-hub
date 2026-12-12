import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildingFolder } from '../buildings';
import { readLedger, RoutineError, withLedger, type StrategyRoutine } from '../routine-store';
import { lastJsonBlock } from '../../leads';
import { norm } from '../../scout';
import { checkSeries } from '../../dawah-strategy';
import type { FinishFail, FinishOk, Kind } from './types';

// Murshid, the Dawah Strategist: reads every research dossier (D1, D2… in file order), the team glossary
// and the current series, and answers with the series of lessons (the teaching arc). Agent Hub keeps a
// lesson only inside the Meccan Master Plan and resting on real dossier findings, and writes
// strategy/series.json (current) plus strategy/series/<date>-<run>.json and .md (every version).
// A run needs a dossier it hasn't read. Everything is in the prompt, so any CLI can run it.

function dirs(rt: StrategyRoutine) {
  const folder = buildingFolder(rt.buildingId)?.folder;
  if (!folder && !rt.rootDir) throw new RoutineError('The building has no folder on this Mac.');
  const root = rt.rootDir || folder!;
  return { root, dossiers: path.join(root, 'research', 'dossiers'), glossary: path.join(root, 'research', 'glossary.json'), current: path.join(root, 'strategy', 'series.json'), versions: path.join(root, 'strategy', 'series') };
}

type DossierFile = { file: string; label: string; json: { findings?: { id: string; theme: string; finding: string; strength: string; for_strategy?: string; supports?: string[] }[]; conflicts?: unknown[]; gaps?: string[]; summary?: string; round?: string } };

async function dossiers(rt: StrategyRoutine): Promise<DossierFile[]> {
  const { dossiers: dir } = dirs(rt);
  const files = (await fsp.readdir(dir).catch(() => [] as string[])).filter(f => f.endsWith('.json')).sort();
  const out: DossierFile[] = [];
  for (const f of files) {
    const json = JSON.parse(await fsp.readFile(path.join(dir, f), 'utf8').catch(() => '{}'));
    if (Array.isArray(json.findings)) out.push({ file: f, label: `D${out.length + 1}`, json });
  }
  return out;
}

async function glossary(rt: StrategyRoutine) {
  const g = JSON.parse(await fsp.readFile(dirs(rt).glossary, 'utf8').catch(() => '{"entries":[]}')) as { entries: { term: string; dawah_use: string; instead?: string | null; sense?: string; status?: string }[] };
  return g.entries ?? [];
}

const findingSet = (ds: DossierFile[]) => new Set(ds.flatMap(d => (d.json.findings ?? []).map(f => `${d.label}/${f.id}`)));

export const strategyKind: Kind<StrategyRoutine> = {
  inline: true, freshSession: true,

  async prepare(rt, _dir, write) {
    const ds = await dossiers(rt);
    const read = new Set(((await readLedger(rt.id)).items ?? []).filter(i => i.kind === 'dawah-strategy').map(i => i.key));
    const fresh = ds.filter(d => !read.has(d.file));
    if (!fresh.length) throw new RoutineError(`No new research dossier for the Strategist (${ds.length} read so far).`, 409);
    await write('input.json', JSON.stringify({ dossiers: ds.map(d => d.file) }), 'the dossiers this run reads');
    const { root, current } = dirs(rt);
    const mission = await fsp.readFile(path.join(root, 'agents', 'shared', 'mission.md'), 'utf8').catch(() => '');
    const role = await fsp.readFile(path.join(root, 'agents', 'roles', 'dawah-strategist.md'), 'utf8').catch(() => { throw new RoutineError('The curriculum file agents/roles/dawah-strategist.md is missing.'); });
    const g = await glossary(rt);
    const series = await fsp.readFile(current, 'utf8').catch(() => '');
    return { extra: `${mission}\n\n${role}

## The research dossiers
${ds.map(d => `### ${d.label}: ${d.file}${fresh.includes(d) ? ' (new since your last run)' : ''}
${d.json.summary ?? ''}
${(d.json.findings ?? []).map(f => `- ${d.label}/${f.id} (${f.theme}, ${f.strength}): ${f.finding}${f.for_strategy ? ` — for strategy: ${f.for_strategy}` : ''}`).join('\n')}
${(d.json.gaps ?? []).length ? `Gaps: ${d.json.gaps!.join('; ')}` : ''}`).join('\n\n')}

## The team glossary (${g.length} terms; all proposed until the Creole Linguist approves)
${g.map(e => `- ${e.term}: ${e.dawah_use}${e.instead ? ` → ${e.instead}` : ''}${e.sense ? ` — ${e.sense.slice(0, 120)}` : ''}`).join('\n') || '- (empty)'}

## The current series
${series ? `\`\`\`json\n${series}\n\`\`\`` : '(none yet: this run writes the first)'}` };
  },

  prompt: (rt, c) => `You are ${c.agentName}, the Dawah Strategist of the Haitian dawah curriculum team. This is an Agent Hub routine run (${c.runLabel}, ${c.trigger}), stage: strategy. Today is ${c.today}.

${c.extra}

<run-brief>
${c.brief.trim()}
</run-brief>

## What Agent Hub checks
- A lesson is dropped if its theme isn't one of the four, if none of its supports (D…/F…) exists, if its path has fewer than 3 steps, if it has no reflection, or if it quotes Qur'an or hadith wording.
- Qur'an references are marked "(to verify)"; other entries in "quran" are removed.
- A term in words.use that isn't in the glossary, or that the glossary marks avoid, is removed.
- builds_on keeps only earlier lessons.

## Your answer
The report your role file describes, then, last, its JSON block. Nothing after it.`,

  async finish(rt, r, text, c): Promise<FinishOk | FinishFail> {
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `The Strategist's answer had no usable JSON: ${parsed.error.replace('lead list', 'lesson list')}` };
    const { dossiers: files } = JSON.parse(await fsp.readFile(path.join(r.routine!.contextDir, 'input.json'), 'utf8')) as { dossiers: string[] };
    const ds = (await dossiers(rt)).filter(d => files.includes(d.file));
    const g = await glossary(rt);
    const res = checkSeries(parsed.json, { findings: findingSet(ds), glossary: new Map(g.map(e => [norm(e.term), e.dawah_use])) });
    if (!res.lessons.length) return { fail: `No usable lessons${res.rejected.length ? `: ${res.rejected.slice(0, 6).map(x => `${x.id} ${x.reason}`).join('; ')}` : ''}.` };
    const { current, versions } = dirs(rt);
    await fsp.mkdir(versions, { recursive: true });
    const doc = { agent: 'dawah-strategist', date: c.today, run: r.id, dossiers: Object.fromEntries(ds.map(d => [d.label, d.file])), series: res.series, lessons: res.lessons };
    const base = path.join(versions, `${c.today}-${r.id}`);
    await fsp.writeFile(`${base}.json`, JSON.stringify(doc, null, 2) + '\n');
    await fsp.writeFile(`${current}.tmp`, JSON.stringify(doc, null, 2) + '\n');
    await fsp.rename(`${current}.tmp`, current);
    const byTheme = ['who-god-is', 'unseen', 'afterlife', 'prophets'].map(t => `${t} ${res.lessons.filter(l => l.theme === t).length}`).join(', ');
    const checks = `## Agent Hub's checks\n- Read: ${ds.map(d => `${d.label} ${d.file}`).join(', ')}; glossary ${g.length} terms.\n- Lessons kept: ${res.lessons.length} (${byTheme}); dropped: ${res.rejected.length}.\n${res.rejected.map(x => `  - ${x.id}: ${x.reason}`).join('\n')}${res.notes.length ? `\n- Corrected:\n${res.notes.map(x => `  - ${x.id}: ${x.note}`).join('\n')}` : ''}`;
    const lessons = res.lessons.map(l => `### ${l.order}. ${l.title} (${l.theme})\n- Kreyòl working title: ${l.title_ht || '—'}\n- Goal: ${l.goal}\n- Starts from: ${l.starts_from}\n- Path: ${l.path.map((p, i) => `${i + 1}) ${p}`).join(' ')}\n- Qur'an: ${l.quran.join(', ') || '—'} · Bible bridges: ${l.bible_bridges.join(', ') || '—'}\n- Meets: ${l.meets.join('; ') || '—'} · Cautions: ${l.cautions.join('; ') || '—'}\n- Words: use ${l.words.use.join(', ') || '—'}; avoid ${l.words.avoid.join(', ') || '—'}\n- Reflection: ${l.reflection}\n- Builds on: ${l.builds_on.join(', ') || '—'} · Rests on: ${l.supports.join(', ')}`).join('\n\n');
    await fsp.writeFile(`${base}.md`, `# ${res.series.title || 'Series'} — run ${r.id} (${c.today})\n\n${res.series.summary}\n\n**Arc:** ${res.series.arc}\n\n${parsed.report}\n\n## Lessons\n\n${lessons}\n\n${checks}\n`);
    const at = new Date().toISOString();
    await withLedger(rt.id, l => { l.items = [...(l.items ?? []), ...files.map(f => ({ kind: rt.kind, key: f, runId: r.id, at, outcome: 'read' }))]; });
    return { outcome: 'success', counts: { lessons: res.lessons.length, dropped: res.rejected.length, corrected: res.notes.length },
      summary: `Series of ${res.lessons.length} lessons (${byTheme})${res.rejected.length ? `, ${res.rejected.length} dropped` : ''}`,
      body: `\n## Strategy (${c.agentName})\n\n${parsed.report}\n\n${checks}\n\nSaved: ${base}.json and .md; current: ${current}\n` };
  },
};
