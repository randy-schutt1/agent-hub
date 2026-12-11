import 'server-only';
import { recordsById, recordUrl } from '../jobpilot';
import { recordApplied } from '../applied';
import { autopilotApply, autopilotConfirm, autopilotSubmit, ensureJobPilot, type ApplyReport, type SubmitResult } from '../autopilot';
import { openItems, readShortlist, withShortlist, type ShortState } from '../shortlist';
import { readLedger, withLedger, type ApplyRoutine } from '../routine-store';
import { lastJsonBlock } from '../../leads';
import { checkApplyPlan, submitBatch } from '../../career';
import { localDate } from '../../routine';
import { teamPrompt } from './prompt';
import type { Kind } from './types';

// Zayd, the application specialist: works only on the curator's open shortlist. His model run checks
// each posting is still live and says go or drop; then Agent Hub (code, not the model) has JobPilot
// Autopilot fill the forms and, when the routine's `submit` is on, submit the ones Autopilot reports
// ready, within a daily cap. Autopilot keeps its own rules: no LinkedIn, no account creation, no
// human checks, Applied only on the site's confirmation. This takes minutes, so it finishes in the background.

const TZ = 'America/New_York';
async function submittedToday(id: string) {
  const today = localDate(new Date(), TZ);
  return ((await readLedger(id)).items ?? []).filter(i => i.outcome === 'submitted' && localDate(new Date(i.at), TZ) === today).length;
}

export const applyKind: Kind<ApplyRoutine> = {
  slow: true,

  async prepare(rt, dir, write) {
    const open = await openItems();
    await write('shortlist-open.json', JSON.stringify(open.map(i => ({ applicationId: i.applicationId, company: i.company, title: i.title, url: i.url, why: i.reason, resumeAngle: i.resumeAngle, pickedBy: i.pickedBy, pickedAt: i.pickedAt })), null, 1),
      `the curator's open shortlist (${open.length} jobs): the only jobs you may apply to`);
    await write('today.json', JSON.stringify({ submittedToday: await submittedToday(rt.id), dailySubmitCap: rt.dailySubmitCap, submitOn: rt.submit, maxPerRun: rt.maxApply }), 'today’s submissions so far and the limits');
  },

  prompt: (rt, c) => teamPrompt(c, {
    rules: [
      'You apply only to jobs on the open shortlist; you never choose new ones. JobPilot Autopilot does the form filling after you answer; you change nothing yourself.',
      `For each open job, open the link and check the posting is still live and still matches why it was picked. Say "apply" for at most ${rt.maxApply}; say "drop" (with a reason) for a job that is closed, changed or wrong. A job you leave out stays open for next time.`,
      rt.submit ? `Autopilot submits a job only when every field is filled and checks out, at most ${rt.dailySubmitCap} a day; anything it can't finish waits for Randy.` : 'Submitting is off: Autopilot fills the forms and leaves them for Randy to review.',
    ],
    answer: `1. A short markdown report: each job, live or not, and anything Randy should know before it goes out.
2. Then, last, one fenced \`\`\`json block exactly in this shape:
\`\`\`
{"apply":["applicationId"],"drop":[{"applicationId":"","reason":""}]}
\`\`\``,
  }),

  async finish(rt, r, text, c) {
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `${rt.name} finished without a usable go/drop list: ${parsed.error}` };
    const at = () => new Date().toISOString();
    // Jobs Randy finished by hand in a filled tab since last time: JobPilot confirms them from the tab.
    const waiting = (await readShortlist()).items.filter(i => i.state === 'needs-you' || i.state === 'ready');
    let byRandy: { id: string; detail: string }[] = [];
    if (waiting.length) {
      try {
        await ensureJobPilot();
        const { results } = await autopilotConfirm(waiting.map(i => i.applicationId).slice(0, 10));
        byRandy = results.filter(x => x.outcome === 'submitted').map(x => ({ id: x.applicationId, detail: x.detail }));
      } catch { /* JobPilot unreachable: checked again next run */ }
      if (byRandy.length) await withShortlist(s => { for (const b of byRandy) { const it = s.items.find(x => x.applicationId === b.id); if (it) Object.assign(it, { state: 'submitted', note: `Finished by Randy: ${b.detail}`, updatedAt: at(), runId: r.id }); } });
    }
    const open = await openItems();
    const plan = checkApplyPlan(parsed.json, { open: new Set(open.map(i => i.applicationId)), max: rt.maxApply });
    const mark = (ids: string[], state: ShortState, note: (id: string) => string | undefined) => withShortlist(s => {
      for (const it of s.items) if (ids.includes(it.applicationId)) Object.assign(it, { state, note: note(it.applicationId), updatedAt: at(), runId: r.id });
    });
    await mark(plan.drop.map(d => d.applicationId), 'dropped', id => plan.drop.find(d => d.applicationId === id)?.reason);

    let reports: ApplyReport[] = [], results: SubmitResult[] = [], warnings: string[] = [], heldWhy = '';
    if (plan.apply.length) {
      try { await ensureJobPilot(); }
      catch (e) { return { fail: `${(e as Error).message} Nothing was filled or submitted; the shortlist stays open.` }; }
      try { ({ reports, warnings } = await autopilotApply(plan.apply)); }
      catch (e) { return { fail: `${(e as Error).message} The shortlist stays open.` }; }
      const ready = reports.filter(x => x.status === 'ready').map(x => x.applicationId);
      const batch = submitBatch(ready, { submitOn: rt.submit, cap: rt.dailySubmitCap, submittedToday: await submittedToday(rt.id) });
      heldWhy = batch.why;
      if (batch.submit.length) {
        try { ({ results } = await autopilotSubmit(batch.submit)); }
        catch (e) { warnings.push(`Submit failed: ${(e as Error).message}`); results = batch.submit.map(id => ({ applicationId: id, outcome: 'unconfirmed', detail: 'Submit call failed; check the tab in JobPilot’s browser.' })); }
      }
    }
    const rep = new Map(reports.map(x => [x.applicationId, x])), res = new Map(results.map(x => [x.applicationId, x]));
    const stateOf = (id: string): { state: ShortState; note: string } => {
      const s = res.get(id), p = rep.get(id);
      if (s) return s.outcome === 'submitted' ? { state: 'submitted', note: s.detail } : { state: s.outcome === 'no-tab' ? 'failed' : 'needs-you', note: `${s.outcome}: ${s.detail}` };
      if (!p) return { state: 'failed', note: 'Autopilot returned no report for this job.' };
      if (p.status === 'ready') return { state: 'ready', note: `Filled and ready; not submitted. ${heldWhy}`.trim() };
      if (p.status === 'needs-you') return { state: 'needs-you', note: [...new Set([...p.needsYou, ...p.unanswered.map(q => `Unanswered: ${q}`)])].join(' · ') || 'Needs you.' };
      return { state: 'failed', note: p.error || 'Autopilot couldn’t fill it.' };
    };
    const outcomes = plan.apply.map(id => ({ id, ...stateOf(id) }));
    await withShortlist(s => { for (const o of outcomes) { const it = s.items.find(x => x.applicationId === o.id); if (it) Object.assign(it, { state: o.state, note: o.note, updatedAt: at(), runId: r.id }); } });
    await withLedger(rt.id, l => {
      l.items = [...(l.items ?? []), ...outcomes.map(o => ({ kind: rt.kind, key: o.id, runId: r.id, at: at(), outcome: o.state, note: o.note })),
        ...plan.drop.map(d => ({ kind: rt.kind, key: d.applicationId, runId: r.id, at: at(), outcome: 'dropped', note: d.reason })),
        ...byRandy.map(b => ({ kind: rt.kind, key: b.id, runId: r.id, at: at(), outcome: 'submitted-by-randy', note: b.detail }))];
    });

    // Everything that went out is handed on: Basira (backlog evaluator) and Nasih (follow-up).
    const sent = [...outcomes.filter(o => o.state === 'submitted').map(o => ({ id: o.id, by: 'autopilot' as const, proof: o.note })), ...byRandy.map(b => ({ id: b.id, by: 'randy' as const, proof: b.detail }))];
    let handed: { id: string; status?: string }[] = [];
    if (sent.length) {
      const back = await recordsById(sent.map(x => x.id)).catch(() => []);
      const sl = (await readShortlist()).items;
      const added = await recordApplied(sent.map(x => {
        const it = sl.find(i => i.applicationId === x.id);
        return { applicationId: x.id, companyId: it?.companyId ?? null, company: it?.company ?? '', title: it?.title ?? '', url: it?.url ?? null,
          appliedAt: at(), by: x.by, proof: x.proof, jobpilotStatus: back.find(b => b.id === x.id)?.status };
      }));
      handed = added.map(a => ({ id: a.applicationId, status: a.jobpilotStatus }));
    }

    const items = (await readShortlist()).items;
    const label = (id: string) => { const it = items.find(x => x.applicationId === id); return it ? `**${it.title}**, ${it.company} ([JobPilot](${recordUrl(id)}))` : id; };
    const n = (s: ShortState) => outcomes.filter(o => o.state === s).length;
    const counts = { submitted: n('submitted'), byRandy: byRandy.length, ready: n('ready'), needsYou: n('needs-you'), failed: n('failed'), dropped: plan.drop.length, stillOpen: open.length - plan.apply.length - plan.drop.length };
    const body = [
      `- Autopilot: **${counts.submitted} submitted**, ${counts.ready} filled and waiting, ${counts.needsYou} need you, ${counts.failed} failed; ${counts.dropped} dropped; ${counts.stillOpen} still open on the shortlist`,
      rt.submit ? `- Submitting: on (limit ${rt.dailySubmitCap} a day)` : '- Submitting: off (prepare only)',
      ...warnings.map(w => `- Autopilot: ${w}`),
      '', '## Applied', outcomes.length ? outcomes.map(o => `- ${label(o.id)} — **${o.state}**: ${o.note}`).join('\n') : '- None this run.',
      byRandy.length ? `\n## Finished by Randy (confirmed from the tab)\n${byRandy.map(b => `- ${label(b.id)} — ${b.detail}`).join('\n')}` : '',
      handed.length ? `\n## Handed to Basira and Nasih\n${handed.map(h => `- ${label(h.id)} — JobPilot status: ${h.status ?? 'unknown'}${h.status && h.status !== 'Applied' ? ' ⚠ not Applied yet' : ''}`).join('\n')}` : '',
      '', '## Dropped', plan.drop.length ? plan.drop.map(d => `- ${label(d.applicationId)} — ${d.reason}`).join('\n') : '- None.',
      plan.refused.length ? `\n## Refused by Agent Hub\n${plan.refused.map(x => `- ${label(x.applicationId)} — ${x.reason}`).join('\n')}` : '',
      '', `## ${c.agentName}’s report`, '', parsed.report || '(no report text)',
    ].join('\n');
    const parts = [counts.submitted && `${counts.submitted} submitted`, counts.byRandy && `${counts.byRandy} finished by you`, counts.ready && `${counts.ready} ready`, counts.needsYou && `${counts.needsYou} need you`, counts.failed && `${counts.failed} failed`, counts.dropped && `${counts.dropped} dropped`].filter(Boolean);
    return { outcome: 'success', counts, body, summary: parts.length ? parts.join(' · ') : 'Nothing on the shortlist to apply to' };
  },
};
