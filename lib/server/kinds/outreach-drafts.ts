import 'server-only';
import { companyNames, contacts, createDraft, snapshot, type ContactRow } from '../jobpilot';
import { readShortlist } from '../shortlist';
import { readLedger, withLedger, type OutreachRoutine } from '../routine-store';
import { lastJsonBlock } from '../../leads';
import { checkDrafts } from '../../career';
import { addDays, localDate } from '../../routine';
import { teamPrompt } from './prompt';
import type { Kind } from './types';

// Fahd, the Hunter lead: networking outreach. He reads the companies behind recent finds and
// applications, the contacts JobPilot has there, and contacts whose follow-up is due, and writes
// drafts. Agent Hub saves each checked draft to JobPilot's Materials (generated_artifacts). Nothing is
// ever sent: Randy sends from JobPilot (or doesn't).

const TZ = 'America/New_York';
const RECENT_DAYS = 14;
const dueFollowUp = (c: ContactRow, today: string) => c.relationship_status === 'Follow-up Due' || (!!c.next_follow_up_at && c.next_follow_up_at.slice(0, 10) <= today);

async function inputs(rt: OutreachRoutine) {
  const today = localDate(new Date(), TZ), since = addDays(today, -rt.lookbackDays);
  const [snap, people, names, shortlist, ledger] = await Promise.all([snapshot(), contacts(), companyNames(), readShortlist(), readLedger(rt.id)]);
  const recentJobs = snap.records.filter(x => (x.dateFound || '') >= since && x.status !== 'Rejected');
  const applied = shortlist.items.filter(i => i.state === 'submitted' && i.updatedAt.slice(0, 10) >= since);
  const companyIds = new Set([...snap.companies.filter(c => recentJobs.some(j => j.company === c.name)).map(c => c.id), ...applied.map(i => i.companyId).filter(Boolean) as string[]]);
  const atCompanies = people.filter(p => p.company_id && companyIds.has(p.company_id));
  const due = people.filter(p => dueFollowUp(p, today));
  const recentDraftContacts = new Set((ledger.items ?? []).filter(i => i.outcome === 'drafted' && i.at.slice(0, 10) >= addDays(today, -RECENT_DAYS) && i.data?.contactId).map(i => String(i.data!.contactId)));
  return { today, recentJobs, applied, companyIds, atCompanies, due, names, recentDraftContacts, appIds: new Set(snap.records.map(r => r.id)) };
}

export const outreachKind: Kind<OutreachRoutine> = {
  async prepare(rt, dir, write) {
    try {
      const x = await inputs(rt);
      const person = (p: ContactRow) => ({ contactId: p.id, name: p.name, role: p.role, type: p.contact_type, company: p.company_id ? x.names.get(p.company_id) : null, companyId: p.company_id,
        status: p.relationship_status, lastContacted: p.last_contacted_at, followUpDue: p.next_follow_up_at, linkedin: p.linkedin_url, notes: (p.notes || '').slice(0, 600),
        draftedRecently: x.recentDraftContacts.has(p.id) });
      await write('companies.json', JSON.stringify({
        recentFinds: x.recentJobs.slice(0, 80).map(j => ({ applicationId: j.id, company: j.company, title: j.title, status: j.status, source: j.source, dateFound: j.dateFound })),
        appliedThroughZayd: x.applied.map(i => ({ applicationId: i.applicationId, company: i.company, companyId: i.companyId, title: i.title, submitted: i.updatedAt })),
      }, null, 1), `jobs found or applied to in the last ${rt.lookbackDays} days and their companies`);
      await write('contacts.json', JSON.stringify({ atTheseCompanies: x.atCompanies.map(person), followUpDue: x.due.map(person) }, null, 1),
        `JobPilot contacts at those companies (${x.atCompanies.length}) and contacts whose follow-up is due (${x.due.length}); draftedRecently = already got a draft in the last ${RECENT_DAYS} days`);
    } catch (e) {
      await write('contacts.json', '{}', `EMPTY: JobPilot could not be read (${(e as Error).message}). Write no drafts and say so.`);
    }
  },

  prompt: (rt, c) => teamPrompt(c, {
    rules: [
      'You write drafts only. Agent Hub saves them in JobPilot (Materials) for Randy to review and send himself; nothing is ever sent, and you contact nobody.',
      `At most ${rt.maxDrafts} drafts. Skip anyone with draftedRecently: true. Use only contactId / companyId / applicationId values from the input files (or leave them out).`,
      'Kinds: "linkedin_message" (connection note, under 300 characters), "networking_message" (short intro or referral ask), "follow_up_email" (a due follow-up). Plain, specific, in Randy\'s voice; no hype.',
      'Where JobPilot has no contact at a company that matters, say so in the report (who to look for), but don\'t invent people.',
    ],
    answer: `1. A short markdown report: who you drafted for and why, and companies where Randy has no contact yet.
2. Then, last, one fenced \`\`\`json block exactly in this shape:
\`\`\`
{"drafts":[{"kind":"linkedin_message | networking_message | follow_up_email","title":"To <name>, <company>: <purpose>","body":"the message","contactId":"or omit","companyId":"or omit","applicationId":"or omit"}]}
\`\`\``,
  }),

  async finish(rt, r, text, c) {
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `${rt.name} finished without a usable draft list: ${parsed.error}` };
    let x;
    try { x = await inputs(rt); } catch (e) { return { fail: `JobPilot couldn’t be read to check the drafts: ${(e as Error).message}` }; }
    const people = new Set([...x.atCompanies, ...x.due].map(p => p.id));
    const { drafts, refused } = checkDrafts(parsed.json, { contacts: people, companies: new Set(x.names.keys()), applications: x.appIds, recentContacts: x.recentDraftContacts, max: rt.maxDrafts });
    const saved: { title: string; id: string; contactId?: string }[] = [], failed: string[] = [];
    for (const d of drafts) {
      const companyId = d.companyId ?? [...x.atCompanies, ...x.due].find(p => p.id === d.contactId)?.company_id ?? null;
      await createDraft({ kind: d.kind, title: d.title, body: d.body, applicationId: d.applicationId, companyId, model: r.ranModel ?? r.model ?? null, by: c.agentName })
        .then(row => saved.push({ title: d.title, id: row.id, contactId: d.contactId })).catch(e => failed.push(`${d.title}: ${(e as Error).message}`));
    }
    const at = new Date().toISOString();
    await withLedger(rt.id, l => { l.items = [...(l.items ?? []), ...saved.map(s => ({ kind: rt.kind, key: s.id, runId: r.id, at, outcome: 'drafted', data: s.contactId ? { contactId: s.contactId } : undefined }))]; });
    const body = [
      `- Drafts saved to JobPilot Materials: **${saved.length}** (not sent)${failed.length ? `; ${failed.length} failed to save` : ''}`,
      '', '## Saved', saved.length ? saved.map(s => `- ${s.title}`).join('\n') : '- None.',
      failed.length ? `\n## Failed to save\n${failed.map(f => `- ${f}`).join('\n')}` : '',
      refused.length ? `\n## Refused by Agent Hub\n${refused.map(f => `- ${f.title} — ${f.reason}`).join('\n')}` : '',
      '', `## ${c.agentName}’s report`, '', parsed.report || '(no report text)',
    ].join('\n');
    return { outcome: failed.length && !saved.length ? 'held' : 'success', counts: { drafts: saved.length, refused: refused.length, failed: failed.length }, body,
      summary: saved.length ? `${saved.length} outreach draft${saved.length === 1 ? '' : 's'} ready in JobPilot` : 'No drafts this time' };
  },
};
