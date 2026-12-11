import 'server-only';
import { addTimelineNote, companyNames, contacts, createDraft, recordsById, recordUrl, type ContactRow } from '../jobpilot';
import { gmailSearch } from '../autopilot';
import { readApplied, withApplied, type AppliedItem } from '../applied';
import { withLedger, type FollowupRoutine } from '../routine-store';
import { lastJsonBlock } from '../../leads';
import { checkFollowUps } from '../../career';
import { teamPrompt } from './prompt';
import type { Kind } from './types';

// Nasih, the follow-up agent (Randy, 2026-12-11): watches every application that went out
// (team/applied.json, from Zayd). Each run he gets, per application, JobPilot's status, the
// contacts JobPilot has at that company and what Gmail shows from that company (read in JobPilot's
// Apply browser, read-only). He says what each reply means and drafts follow-ups for quiet ones
// once due. Agent Hub saves the drafts in JobPilot (never sent), notes replies on the job's
// timeline, and lists what Randy should change in JobPilot (e.g. move a job to Interviewing).

const DAY = 864e5;
const finalSignal = (i: AppliedItem) => i.followUp.signal === 'rejected' || i.followUp.signal === 'offer';
const due = (i: AppliedItem, rt: FollowupRoutine, now: number) =>
  (now - Date.parse(i.appliedAt)) / DAY >= rt.firstFollowUpDays && (!i.followUp.draftedAt || (now - Date.parse(i.followUp.draftedAt)) / DAY >= 7);

/** The applications to look at this run: still open, the ones checked longest ago first. */
async function watchList(rt: FollowupRoutine) {
  return (await readApplied()).items.filter(i => !finalSignal(i))
    .sort((a, b) => (a.followUp.lastCheckedAt ?? '').localeCompare(b.followUp.lastCheckedAt ?? '')).slice(0, rt.maxChecks);
}

export const followupKind: Kind<FollowupRoutine> = {
  async prepare(rt, dir, write) {
    const list = await watchList(rt);
    const now = Date.now();
    const [status, people, names] = await Promise.all([
      recordsById(list.map(i => i.applicationId)).then(rs => new Map(rs.map(x => [x.id, x.status]))).catch(() => new Map<string, string>()),
      contacts().catch(() => [] as ContactRow[]),
      companyNames().catch(() => new Map<string, string>()),
    ]);
    let gmailOk = true;
    const rows: Record<string, string[]> = {};
    for (const i of list) {
      const found = await gmailSearch(`"${i.company.replace(/"/g, '')}" newer_than:60d`);
      if (found === null) { gmailOk = false; break; }
      rows[i.applicationId] = found.slice(0, 8);
    }
    await write('applications.json', JSON.stringify(list.map(i => ({
      applicationId: i.applicationId, company: i.company, title: i.title, appliedAt: i.appliedAt, daysSinceApplied: Math.floor((now - Date.parse(i.appliedAt)) / DAY),
      jobpilotStatus: status.get(i.applicationId) ?? 'unknown', followUpDue: due(i, rt, now), lastSignal: i.followUp.signal ?? null, lastFollowUpDraft: i.followUp.draftedAt ?? null,
      contacts: people.filter(p => p.company_id && p.company_id === i.companyId).map(p => ({ contactId: p.id, name: p.name, role: p.role, type: p.contact_type, company: names.get(p.company_id!) })),
      gmail: gmailOk ? rows[i.applicationId] ?? [] : 'unavailable',
    })), null, 1), `applications that went out (${list.length}), with JobPilot's status, contacts there and recent Gmail from that company (sender · subject · snippet · date)`);
    if (!gmailOk) await write('gmail.txt', 'Gmail could not be read (JobPilot is down, or its Apply browser is not signed in to Gmail). Mark every application "no-reply" only if nothing else shows a reply, and say Gmail was unavailable.', 'why there is no Gmail this run');
  },

  prompt: (rt, c) => teamPrompt(c, {
    rules: [
      'You read and draft; you send nothing and contact nobody. Agent Hub saves your drafts in JobPilot (Materials) for Randy to send himself.',
      'For each application, say what the replies mean: "no-reply", "rejected", "interview", "assessment", "offer" or "other", quoting the email that shows it (evidence). An automatic "we received your application" is still "no-reply".',
      `Draft a follow-up only where followUpDue is true and there is no reply: short, specific to the role, addressed to a contact listed for that company (contactId) or to the hiring team. At most ${rt.maxDrafts}.`,
    ],
    answer: `1. A short markdown report: each application's state, what Randy should do (for example move a job to Interviewing in JobPilot, reply to a recruiter), and the follow-ups you drafted.
2. Then, last, one fenced \`\`\`json block exactly in this shape:
\`\`\`
{"updates":[{"applicationId":"","signal":"no-reply | rejected | interview | assessment | offer | other","evidence":"what the email said, or empty for no-reply"}],
 "drafts":[{"applicationId":"","title":"To <name or hiring team>, <company>: follow-up on <role>","body":"the email","contactId":"or omit"}]}
\`\`\``,
  }),

  async finish(rt, r, text, c) {
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `${rt.name} finished without a usable update list: ${parsed.error}` };
    const list = await watchList(rt);
    const now = Date.now();
    const people = await contacts().catch(() => [] as ContactRow[]);
    const { updates, drafts, refused } = checkFollowUps(parsed.json, {
      applied: new Set(list.map(i => i.applicationId)), due: new Set(list.filter(i => due(i, rt, now)).map(i => i.applicationId)),
      contacts: new Set(people.map(p => p.id)), max: rt.maxDrafts,
    });
    const at = new Date().toISOString();
    const byId = new Map(list.map(i => [i.applicationId, i]));
    const saved: string[] = [], failed: string[] = [];
    for (const d of drafts) {
      const it = byId.get(d.applicationId)!;
      await createDraft({ kind: 'follow_up_email', title: d.title, body: d.body, applicationId: d.applicationId, companyId: it.companyId, model: r.ranModel ?? r.model ?? null, by: c.agentName })
        .then(() => saved.push(d.applicationId)).catch(e => failed.push(`${it.company}: ${(e as Error).message}`));
    }
    const replies = updates.filter(u => u.signal !== 'no-reply');
    for (const u of replies) {
      const it = byId.get(u.applicationId)!;
      await addTimelineNote(u.applicationId, it.companyId, `Reply seen by ${c.agentName}: ${u.signal}`, `${u.evidence}\n(Agent Hub run ${r.id}, from Gmail)`).catch(() => {});
    }
    const action: Record<string, string> = { interview: 'Move it to Interviewing in JobPilot and reply.', assessment: 'Do the assessment; move it to Interviewing in JobPilot.', rejected: 'Move it to Rejected in JobPilot.', offer: 'Move it to Offer in JobPilot.', other: 'Read the email.' };
    await withApplied(a => {
      for (const it of a.items) {
        if (!byId.has(it.applicationId)) continue;
        const u = updates.find(x => x.applicationId === it.applicationId);
        it.followUp = { ...it.followUp, lastCheckedAt: at, ...(u ? { signal: u.signal, evidence: u.evidence || undefined, needsYou: u.signal === 'no-reply' ? undefined : action[u.signal] } : {}),
          ...(saved.includes(it.applicationId) ? { draftedAt: at, drafts: (it.followUp.drafts ?? 0) + 1 } : {}) };
      }
    });
    await withLedger(rt.id, l => { l.items = [...(l.items ?? []), ...updates.map(u => ({ kind: rt.kind, key: u.applicationId, runId: r.id, at, outcome: u.signal, note: u.evidence || undefined })),
      ...saved.map(id => ({ kind: rt.kind, key: id, runId: r.id, at, outcome: 'drafted' }))]; });
    const label = (id: string) => { const it = byId.get(id); return it ? `**${it.title}**, ${it.company} ([JobPilot](${recordUrl(id)}))` : id; };
    const body = [
      `- Checked ${list.length} application${list.length === 1 ? '' : 's'}: **${replies.length} with a reply**, ${saved.length} follow-up draft${saved.length === 1 ? '' : 's'} saved to JobPilot (not sent)${failed.length ? `, ${failed.length} failed to save` : ''}`,
      replies.length ? `\n## Needs you\n${replies.map(u => `- ${label(u.applicationId)} — **${u.signal}**: ${u.evidence} → ${action[u.signal]}`).join('\n')}` : '',
      saved.length ? `\n## Follow-ups drafted\n${saved.map(id => `- ${label(id)}`).join('\n')}` : '',
      failed.length ? `\n## Failed to save\n${failed.map(f => `- ${f}`).join('\n')}` : '',
      refused.length ? `\n## Refused by Agent Hub\n${refused.map(x => `- ${label(x.applicationId)} — ${x.reason}`).join('\n')}` : '',
      '', `## ${c.agentName}’s report`, '', parsed.report || '(no report text)',
    ].join('\n');
    const parts = [replies.length && `${replies.length} repl${replies.length === 1 ? 'y' : 'ies'} need you`, saved.length && `${saved.length} follow-up draft${saved.length === 1 ? '' : 's'}`].filter(Boolean);
    return { outcome: 'success', counts: { checked: list.length, replies: replies.length, drafts: saved.length }, body,
      summary: parts.length ? parts.join(' · ') : list.length ? `No replies yet on ${list.length} application${list.length === 1 ? '' : 's'}` : 'No applications to follow up yet' };
  },
};
