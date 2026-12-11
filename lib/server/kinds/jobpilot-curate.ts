import 'server-only';
import { addTimelineNote, byStatus, recordsById, recordUrl } from '../jobpilot';
import { readApplied, withApplied } from '../applied';
import { readShortlist, withShortlist } from '../shortlist';
import { withLedger, type CurateRoutine } from '../routine-store';
import { lastJsonBlock } from '../../leads';
import { checkPicks } from '../../career';
import { resumeFile } from './jobpilot-leads';
import { teamPrompt } from './prompt';
import type { Kind } from './types';

// Basira, the job curator: reads JobPilot's Saved backlog (Nura's finds and Autopilot's) and picks the
// few Zayd should apply to next. Agent Hub checks every pick (in the backlog now, never shortlisted
// before, within the limit), adds the picks to the shortlist, and notes each on its JobPilot timeline.

const clip = (s: string | null | undefined, n: number) => (s || '').replace(/\s+\n/g, '\n').trim().slice(0, n);

export const curateKind: Kind<CurateRoutine> = {
  async prepare(rt, dir, write, files) {
    const taken = new Set([...(await readShortlist()).items.map(i => i.applicationId), ...(await readApplied()).items.map(i => i.applicationId)]);
    try {
      const rows = (await byStatus('Saved')).filter(r => !taken.has(r.id));
      await write('backlog.json', JSON.stringify(rows.map(r => ({ applicationId: r.id, company: r.company, title: r.job_title, url: r.job_url, source: r.source, dateFound: r.date_found,
        location: r.location, remote: r.remote_type, pay: r.salary_range, notes: clip(r.notes, 1500), description: clip(r.job_description, 2500) })), null, 1),
        `JobPilot's Saved backlog not yet shortlisted (${rows.length} jobs): id, company, title, link, where it came from, pay, the finder's notes and the job description when JobPilot has it`);
    } catch (e) {
      await write('backlog.json', '[]', `EMPTY: JobPilot could not be read (${(e as Error).message}). Pick nothing and say so.`);
    }
    const sl = (await readShortlist()).items.slice(-60).map(i => ({ applicationId: i.applicationId, company: i.company, title: i.title, state: i.state, note: i.note, pickedAt: i.pickedAt }));
    await write('shortlist-history.json', JSON.stringify(sl, null, 1), 'what was shortlisted before and what happened to it (submitted, needs you, failed, dropped). Never pick these again.');
    // As the backlog evaluator, Basira hears about every application that went out since her last run.
    const fresh = (await readApplied()).items.filter(i => i.basira === 'new');
    const status = new Map((await recordsById(fresh.map(i => i.applicationId)).catch(() => [])).map(x => [x.id, x.status]));
    await write('applied-since-last-run.json', JSON.stringify(fresh.map(i => ({ applicationId: i.applicationId, company: i.company, title: i.title, appliedAt: i.appliedAt,
      submittedBy: i.by === 'randy' ? 'Randy, by hand' : 'Zayd (Autopilot)', jobpilotStatusNow: status.get(i.applicationId) ?? 'unknown' })), null, 1),
      `applications that went out since your last run (${fresh.length}); they are done: never pick them, and say in your report any whose JobPilot status isn't Applied`);
    await resumeFile(rt.resumePath, write, files);
  },

  prompt: (rt, c) => teamPrompt(c, {
    rules: [
      'You are also the backlog evaluator: applied-since-last-run.json lists applications that went out. Confirm each shows Applied in JobPilot (jobpilotStatusNow) and name any that do not; Agent Hub keeps them off future picks.',
      'You choose; you do not apply. Zayd applies to your picks through JobPilot Autopilot, which can submit on its own when a form is complete, so pick only jobs Randy should really apply to.',
      `Pick at most ${rt.maxPicks}. Fewer is fine; none is fine when nothing is good enough.${rt.payTarget ? ` Pay minimum: $${rt.payTarget.toLocaleString('en-US')}/year base${rt.payTargetHourly ? ` or $${rt.payTargetHourly}/hour` : ''} (Undisclosed is allowed).` : ''}`,
      'You may open job links to check a posting is still live. You cannot change anything: no JobPilot writes, no applications, no contact with employers.',
    ],
    answer: `1. A short markdown report: what you picked and why (ranked), the strongest jobs you passed over and why, and anything Randy should know.
2. Then, last, one fenced \`\`\`json block exactly in this shape:
\`\`\`
{"picks":[{"applicationId":"id from backlog.json","rank":1,"reason":"why this one, specifically","resumeAngle":"what to lead with"}],
 "passed":[{"applicationId":"","reason":""}]}
\`\`\``,
  }),

  async finish(rt, r, text, c) {
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `${rt.name} finished without a usable pick list: ${parsed.error}` };
    let backlog;
    try { backlog = await byStatus('Saved'); }
    catch (e) { return { fail: `JobPilot couldn’t be read to check the picks: ${(e as Error).message}` }; }
    const taken = new Set([...(await readShortlist()).items.map(i => i.applicationId), ...(await readApplied()).items.map(i => i.applicationId)]);
    const { picks, refused, passed } = checkPicks(parsed.json, { backlog: new Set(backlog.map(b => b.id)), taken, max: rt.maxPicks });
    const byId = new Map(backlog.map(b => [b.id, b]));
    const at = new Date().toISOString();
    await withShortlist(s => {
      for (const p of picks) {
        const b = byId.get(p.applicationId)!;
        s.items.push({ applicationId: b.id, companyId: b.company_id, company: b.company, title: b.job_title, url: b.job_url, rank: p.rank, reason: p.reason, resumeAngle: p.resumeAngle,
          pickedBy: c.agentName, pickedRunId: r.id, pickedAt: at, state: 'open', updatedAt: at });
      }
    });
    const noted: string[] = [];
    for (const p of picks) {
      const b = byId.get(p.applicationId)!;
      await addTimelineNote(b.id, b.company_id, `Shortlisted for applying by ${c.agentName}`, `${p.reason}${p.resumeAngle ? `\nRésumé angle: ${p.resumeAngle}` : ''}\n(Agent Hub run ${r.id})`)
        .then(() => noted.push(b.id)).catch(() => {});
    }
    await withLedger(rt.id, l => { l.items = [...(l.items ?? []), ...picks.map(p => ({ kind: rt.kind, key: p.applicationId, runId: r.id, at, outcome: 'picked', note: p.reason }))]; });
    // the applications she was told about this run are now seen
    const told = (await readApplied()).items.filter(i => i.basira === 'new' && i.appliedAt <= r.startedAt);
    const nowStatus = new Map((await recordsById(told.map(i => i.applicationId)).catch(() => [])).map(x => [x.id, x.status]));
    await withApplied(a => { for (const it of a.items) if (told.some(t => t.applicationId === it.applicationId)) { it.basira = 'seen'; it.jobpilotStatus = nowStatus.get(it.applicationId) ?? it.jobpilotStatus; } });
    const row = (id: string) => { const b = byId.get(id); return b ? `**${b.job_title}**, ${b.company} ([JobPilot](${recordUrl(id)}))` : id; };
    const body = [
      `- Shortlisted for Zayd: **${picks.length}** (backlog ${backlog.length}; timeline notes ${noted.length}/${picks.length})`,
      told.length ? `\n## Applied since the last run (backlog updated)\n${told.map(t => `- **${t.title}**, ${t.company} ([JobPilot](${recordUrl(t.applicationId)})) — ${t.by === 'randy' ? 'by Randy' : 'by Zayd'}; JobPilot: ${nowStatus.get(t.applicationId) ?? 'unknown'}${nowStatus.get(t.applicationId) && nowStatus.get(t.applicationId) !== 'Applied' ? ' ⚠ not Applied' : ''}`).join('\n')}` : '',
      '', '## Picks', picks.length ? picks.map(p => `- #${p.rank} ${row(p.applicationId)} — ${p.reason}${p.resumeAngle ? ` _(angle: ${p.resumeAngle})_` : ''}`).join('\n') : '- None.',
      '', '## Refused by Agent Hub', refused.length ? refused.map(x => `- ${row(x.applicationId)} — ${x.reason}`).join('\n') : '- None.',
      '', '## Passed over', passed.length ? passed.slice(0, 15).map(x => `- ${row(x.applicationId)} — ${x.reason}`).join('\n') : '- None listed.',
      '', `## ${c.agentName}’s report`, '', parsed.report || '(no report text)',
    ].join('\n');
    return { outcome: 'success', counts: { picked: picks.length, refused: refused.length, backlog: backlog.length, applied: told.length }, body,
      summary: picks.length ? `Shortlisted ${picks.length} of ${backlog.length} in the backlog` : `Nothing good enough in ${backlog.length} backlog jobs` };
  },
};
