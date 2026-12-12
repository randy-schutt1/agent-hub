import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildingFolder } from '../buildings';
import { readRoster } from '../roster';
import { dispatch, readInbox, readPlans, teamRoutines } from '../team';
import { readRoutines, RoutineError, withLedger, type ResearchLeadRoutine } from '../routine-store';
import { listRuns } from '../runs';
import { lastJsonBlock } from '../../leads';
import { teamContract } from '../../team';
import { showTime } from '../../routine';
import { checkDossier, roundState, type Round } from '../../dawah-lead';
import type { ResearchRole } from '../../dawah-research';
import type { FinishFail, FinishOk, Kind } from './types';

// Naqib, the Research Manager of the Haitian dawah curriculum. One kind, two routines:
//   mode "plan": reads where research stands (each Scout round: coverage, which analyses are in, dossiers,
//     the last dossier's gaps) and hands out the next round — a Scout run with this round's brief as its
//     note, then the analysts after it. Agent Hub checks and starts the tasks (team.ts `dispatch`).
//   mode "dossier": once every analyst has read a Scout file, assembles one dossier for the Strategy team.
//     Agent Hub keeps a finding only if what it rests on exists in that round, and writes
//     research/dossiers/<round>.json and .md. It starts by itself when the last analysis of a round lands
//     (a lead can't hand work to himself), and looks for the next ready round when it finishes.
// Everything is in the prompt, so it runs on Antigravity's plan mode as well as on Claude or Codex.

const TZ = 'America/New_York';
const REPORT_MAX = 6000;

function dirs(rt: ResearchLeadRoutine) {
  const folder = buildingFolder(rt.buildingId)?.folder;
  if (!folder && !(rt.inboxDir && rt.dossierDir)) throw new RoutineError('The building has no folder on this Mac.');
  return { folder, inbox: rt.inboxDir || path.join(folder!, 'research', 'inbox'), dossiers: rt.dossierDir || path.join(folder!, 'research', 'dossiers') };
}

const stem = (file: string) => file.replace(/\.json$/, '');

async function rounds(rt: ResearchLeadRoutine): Promise<Round[]> {
  const { inbox } = dirs(rt);
  const files = (await fsp.readdir(inbox).catch(() => [] as string[])).sort();
  const json = async (f: string) => JSON.parse(await fsp.readFile(path.join(inbox, f), 'utf8'));
  const outputs = await Promise.all(files.filter(f => /-(ethnographer|comparative-theologian|lexicographer)-[\w-]+\.json$/.test(f)).map(async f => ({ f, j: await json(f).catch(() => null) })));
  const out: Round[] = [];
  for (const f of files.filter(x => /-scout-[\w-]+\.json$/.test(x))) {
    const scout = await json(f).catch(() => null);
    if (!scout || !Array.isArray(scout.sources)) continue;
    const analyses: Round['analyses'] = [];
    for (const role of rt.roles) {
      const mine = outputs.filter(o => o.j?.input === f && o.j?.agent === role).sort((a, b) => a.f.localeCompare(b.f)).pop();
      if (!mine) continue;
      const report = await fsp.readFile(path.join(inbox, mine.f.replace(/\.json$/, '.md')), 'utf8').catch(() => '');
      analyses.push({ role, file: mine.f, insights: mine.j.insights, glossary: mine.j.glossary, excerpts: mine.j.excerpts, report: report.slice(0, REPORT_MAX) });
    }
    out.push({ file: f, scout: { brief: scout.brief, sources: scout.sources, excerpts: scout.excerpts ?? [] }, analyses });
  }
  return out;
}

const hasDossier = async (rt: ResearchLeadRoutine, file: string) => !!(await fsp.stat(path.join(dirs(rt).dossiers, `${stem(file)}.json`)).catch(() => null));
const readyRound = async (rt: ResearchLeadRoutine) => {
  for (const r of await rounds(rt)) if (rt.roles.every(x => r.analyses.some(a => a.role === x)) && !(await hasDossier(rt, r.file))) return r;
  return null;
};

async function curriculumText(rt: ResearchLeadRoutine, f: string) {
  const { folder } = dirs(rt);
  return folder ? fsp.readFile(path.join(folder, 'agents', f), 'utf8').catch(() => '') : '';
}

/** Start the dossier for a round whose analyses are all in (called when an analysis or a dossier finishes). */
export async function maybeStartDossier(): Promise<void> {
  const { routines } = await readRoutines();
  const runs = await listRuns();
  for (const rt of routines) {
    if (rt.kind !== 'dawah-research-lead' || rt.mode !== 'dossier' || rt.paused) continue;
    if (runs.some(r => r.routine?.id === rt.id && (r.status === 'running' || r.routine.processed !== 'done'))) continue;
    if (!(await readyRound(rt))) continue;
    const { runRoutine } = await import('../routines');
    await runRoutine(rt.id, { trigger: 'dispatch' }).catch(e => console.error('[agent-hub] dossier start', e));
  }
}

export const leadKind: Kind<ResearchLeadRoutine> = {
  inline: true, freshSession: true,

  async prepare(rt, _dir, write) {
    const mission = await curriculumText(rt, 'shared/mission.md');
    if (rt.mode === 'dossier') {
      const r = await readyRound(rt);
      if (!r) throw new RoutineError('No research round is ready for a dossier: every analyst must have read a Scout file that has no dossier yet.', 409);
      await write('input.json', JSON.stringify({ file: r.file }), 'the round this dossier is for');
      const block = (title: string, v: unknown) => `### ${title}\n\`\`\`json\n${JSON.stringify(v)}\n\`\`\``;
      return { extra: `${mission}\n\n## This round: ${r.file}\n\n${block('The Scout’s records', r.scout)}\n\n${r.analyses.map(a =>
        `${block(`${a.role} (${a.file})`, { insights: a.insights, glossary: a.glossary, excerpts: a.excerpts })}\n\n#### ${a.role}'s report\n${a.report || '(none)'}`).join('\n\n')}` };
    }
    const [roster, all, plans, inbox] = await Promise.all([readRoster(), rounds(rt), readPlans(), readInbox(rt.lastSuccessAt)]);
    const me = roster.agents.find(a => a.id === rt.agentId);
    if (!me) throw new RoutineError('The Research Manager isn’t on the roster.');
    const state = await Promise.all(all.map(async r => roundState(r, rt.roles as ResearchRole[], await hasDossier(rt, r.file))));
    const lastDossier = [...all].reverse().find(r => state.find(s => s.file === r.file)?.dossier);
    const dj = lastDossier ? JSON.parse(await fsp.readFile(path.join(dirs(rt).dossiers, `${stem(lastDossier.file)}.json`), 'utf8').catch(() => '{}')) : null;
    return { extra: `${mission}

## Research so far (one round = one Scout file)
\`\`\`json
${JSON.stringify(state, null, 1)}
\`\`\`
${dj ? `\n## The last dossier (${lastDossier!.file})\n- Gaps: ${(dj.gaps ?? []).join('; ') || 'none listed'}\n- Its suggested next Scout brief: ${dj.next_scout_brief || 'none'}\n` : '\n(No dossier yet.)\n'}
## Finished since your last plan
${inbox.slice(-40).map(e => `- ${showTime(e.at, TZ)} ${e.agentName}${e.routineName ? ` (${e.routineName})` : ''}: ${e.status} — ${e.summary}`).join('\n') || '- nothing'}

## Your last plans
${plans.plans.filter(p => p.by === rt.agentId).slice(-3).map(p => `- ${showTime(p.createdAt, TZ)}: ${p.brief} — ${p.tasks.map(t => `${t.agentName ?? t.agent} ${t.state}${t.reason ? ` (${t.reason})` : ''}`).join(', ')}`).join('\n') || '- none'}

${teamContract(me, roster.agents, await teamRoutines(), rt.maxTasks)}` };
  },

  prompt(rt, c) {
    const head = `You are ${c.agentName}, the Research Manager of the Haitian dawah curriculum team. This is an Agent Hub routine run (${c.runLabel}, ${c.trigger}), stage: ${rt.mode}. Today is ${c.today}.`;
    const brief = `<standing-brief>\n${c.brief.trim()}\n</standing-brief>`;
    if (rt.mode === 'dossier') return `${head}

${c.extra}

${brief}

## Your job in this run: the dossier for this round
Assemble what the Scout and the analysts found into one dossier the Strategy team can build lessons on. You weigh and connect; you don't add new research or new quotes.
- Each finding says one thing, under one theme (${['who-god-is', 'unseen', 'afterlife', 'prophets', 'scripture', 'culture', 'language', 'other'].join(', ')}), and lists in "supports" the IDs it rests on (S…, E…, I…, G…). Agent Hub drops a finding whose IDs don't exist in this round.
- "strong" needs support from at least two sources or two analysts; Agent Hub lowers it otherwise. "thin" is honest and useful.
- "conflicts": where analysts disagree or a finding cuts against another, with the IDs on both sides.
- "gaps": what this round couldn't show (themes, groups, places, languages), and "next_scout_brief": the brief you'd give the Scout next, in a few sentences.
- Qur'an and hadith by reference only, as the analysts gave them, still "(to verify)".

## Your answer
1. A short summary in plain English: what this round tells the Strategy team, and how sure we are.
2. Then, last, one fenced \`\`\`json block:
\`\`\`
{"summary":"","findings":[{"id":"F1","theme":"who-god-is","finding":"","supports":["I101","E3"],"strength":"strong | moderate | thin","for_strategy":"one line"}],"conflicts":[{"ids":["I104","I203"],"note":""}],"gaps":[""],"next_scout_brief":""}
\`\`\``;

    return `${head}

${c.extra}

${brief}

## Your job in this run: plan the next research step
You plan and hand out work; you do none of it yourself. Agent Hub checks every task and starts only what passes.
- If a round is missing analyses, hand out only those (each analyst's routine reads the oldest Scout file it hasn't read).
- Otherwise start a new round: the Scout's routine with a "note" that is this round's brief (themes, groups, places, languages to cover, built on the last dossier's gaps), then each analyst's routine with "after": 0, so they start when the Scout's records are in.
- Your dossier starts by itself once every analyst has read the round; don't hand it out.
- Don't start a Scout round while one is still running (see "Finished since your last plan" and the routines' last runs). If nothing is needed, hand out nothing and say why.

## Your answer
1. A short note: what you're starting and why.
2. Then, last, the JSON block described under "Handing out work".`;
  },

  async finish(rt, r, text, c): Promise<FinishOk | FinishFail> {
    const parsed = lastJsonBlock(text);
    if (rt.mode === 'dossier') {
      const { file } = JSON.parse(await fsp.readFile(path.join(r.routine!.contextDir, 'input.json'), 'utf8')) as { file: string };
      if ('error' in parsed) return { fail: `The dossier answer had no usable JSON: ${parsed.error.replace('lead list', 'dossier')}` };
      const round = (await rounds(rt)).find(x => x.file === file);
      if (!round) return { fail: `The round ${file} is gone.` };
      const res = checkDossier(parsed.json, round);
      if (!res.dossier.findings.length) return { fail: `No usable findings${res.rejected.length ? `: ${res.rejected.slice(0, 6).map(x => `${x.id} ${x.reason}`).join('; ')}` : ''}.` };
      const { dossiers } = dirs(rt);
      await fsp.mkdir(dossiers, { recursive: true });
      const base = path.join(dossiers, stem(file));
      await fsp.writeFile(`${base}.json`, JSON.stringify({ agent: 'research-manager', date: c.today, round: file, analyses: round.analyses.map(a => a.file), ...res.dossier }, null, 2) + '\n');
      const strength = (['strong', 'moderate', 'thin'] as const).map(s => `${s} ${res.dossier.findings.filter(f => f.strength === s).length}`).join(', ');
      const checks = `## Agent Hub's checks\n- Round: ${file}; analyses: ${round.analyses.map(a => a.file).join(', ')}.\n- Findings kept: ${res.dossier.findings.length} (${strength}); dropped: ${res.rejected.length}; conflicts: ${res.dossier.conflicts.length}; gaps: ${res.dossier.gaps.length}.\n${res.rejected.map(x => `  - ${x.id}: ${x.reason}`).join('\n')}${res.notes.length ? `\n- Corrected:\n${res.notes.map(x => `  - ${x.id}: ${x.note}`).join('\n')}` : ''}`;
      const findings = res.dossier.findings.map(f => `- **${f.id}** (${f.theme}, ${f.strength}): ${f.finding}\n  - For strategy: ${f.for_strategy || '—'}\n  - Rests on: ${f.supports.join(', ')}`).join('\n');
      await fsp.writeFile(`${base}.md`, `# Research dossier: ${stem(file)} (${c.today})\n\n${parsed.report}\n\n## Findings\n${findings}\n\n## Conflicts\n${res.dossier.conflicts.map(x => `- ${x.ids.join(' vs ')}: ${x.note}`).join('\n') || '- none'}\n\n## Gaps\n${res.dossier.gaps.map(g => `- ${g}`).join('\n') || '- none'}\n\n## Next Scout brief\n${res.dossier.next_scout_brief || '—'}\n\n${checks}\n`);
      const at = new Date().toISOString();
      await withLedger(rt.id, l => { l.items = [...(l.items ?? []), { kind: rt.kind, key: file, runId: r.id, at, outcome: 'dossier', data: { findings: res.dossier.findings.length } }]; });
      setTimeout(() => { void maybeStartDossier().catch(() => {}); }, 2000).unref?.(); // the next ready round, if any
      return { outcome: 'success', counts: { findings: res.dossier.findings.length, dropped: res.rejected.length, conflicts: res.dossier.conflicts.length, gaps: res.dossier.gaps.length },
        summary: `Dossier for ${file}: ${res.dossier.findings.length} findings (${strength})`, body: `\n## Dossier (${c.agentName})\n\n${parsed.report}\n\n${checks}\n\nSaved: ${base}.json and .md\n` };
    }
    if ('error' in parsed) return { fail: `${rt.name} finished without a usable plan: ${parsed.error.replace('lead list', 'task list')}` };
    const plan = await dispatch(rt.agentId, parsed.json, { runId: r.id, kind: 'routine', maxTasks: rt.maxTasks });
    if ('error' in plan) return { fail: `${rt.name}’s plan couldn’t be used: ${plan.error}` };
    const started = plan.tasks.filter(t => t.state !== 'refused' && t.state !== 'failed');
    const refused = plan.tasks.filter(t => t.state === 'refused' || t.state === 'failed');
    const body = [
      `- Plan ${plan.id}: **${started.length} task${started.length === 1 ? '' : 's'}** handed out${refused.length ? `, ${refused.length} refused or failed to start` : ''}`,
      plan.brief ? `\n> ${plan.brief}` : '', '', '## Tasks',
      plan.tasks.length ? plan.tasks.map(t => `- ${t.i}. ${t.agentName ?? t.agent}: ${t.routineName ? `“${t.routineName}”` : `message “${(t.message || '').slice(0, 120)}”`}${t.after !== undefined ? ` (after ${t.after})` : ''} — **${t.state}**${t.reason ? `: ${t.reason}` : ''}`).join('\n') : '- None.',
      '', `## ${c.agentName}’s note`, '', parsed.report || '(no note)',
    ].join('\n');
    return { outcome: 'success', counts: { tasks: started.length, refused: refused.length }, body,
      summary: started.length ? `Planned ${started.length} research task${started.length === 1 ? '' : 's'}${refused.length ? ` (${refused.length} refused)` : ''}` : 'Nothing to hand out' };
  },
};
