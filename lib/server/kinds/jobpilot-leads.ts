import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createLead, jobDescription, readBack, recordUrl, snapshot, trackedCompanies } from '../jobpilot';
import { readLedger, routineDir, withLedger, type LeadsRoutine } from '../routine-store';
import { classify, lastJsonBlock, leadNotes, normEmployer, parseLeads, remoteType, type Lead, type Outcome } from '../../leads';
import { localDate, routinePrompt } from '../../routine';
import type { Kind } from './types';

// Nura's daily job search: each run gets the standing brief, a read-only snapshot of JobPilot and the
// run ledger, searches the web, and answers with a report plus a JSON lead list. Agent Hub then (not
// the agent) saves new leads to JobPilot create-only, reads them back, and records every lead.

const sh = promisify(execFile);
const leadKey = (l: Pick<Lead, 'employer' | 'title' | 'url' | 'reqId'>) => `${normEmployer(l.employer)}|${(l.reqId || '').toLowerCase()}|${l.url.toLowerCase()}`;

/** Résumé text for a run's inputs (pdftotext), or a note saying it couldn't be read. */
export async function resumeFile(resumePath: string | undefined, write: Parameters<Kind['prepare']>[2], files: Parameters<Kind['prepare']>[3]) {
  if (!resumePath) return;
  const txt = await sh('pdftotext', ['-layout', resumePath, '-'], { maxBuffer: 4e6 }).then(r => r.stdout).catch(() => '');
  if (txt.trim()) await write('resume.txt', txt, `Randy's approved résumé (text of ${path.basename(resumePath)})`);
  else files.push({ name: 'resume.txt', about: `MISSING: could not read ${resumePath}; use the verified experience in the brief and flag gaps` });
}

const line = (o: Outcome, recordId?: string) => {
  const l = o.lead;
  const rec = recordId ? ` · JobPilot [${recordId.slice(0, 8)}](${recordUrl(recordId)})` : (o.kind === 'skip' && o.recordId ? ` · existing record [${o.recordId.slice(0, 8)}](${recordUrl(o.recordId)})` : '');
  const why = o.kind === 'add' ? '' : ` — ${o.reason}`;
  const flags = o.flags.length ? `\n  - ${o.flags.join('\n  - ')}` : '';
  return `- #${l.rank} **${l.title}**, ${l.employer} (${l.location || 'location n/a'}; base ${l.basePay || 'Undisclosed'}; posted ${l.postedDate || 'Undisclosed'}) [posting](${l.url})${rec}${why}${flags}`;
};

export const leadsKind: Kind<LeadsRoutine> = {
  window: rt => ({ lookbackDays: rt.lookbackDays, overlapHours: rt.overlapHours }),

  async prepare(rt, dir, write, files) {
    try {
      const snap = await snapshot();
      const rows = snap.records.map(e => [e.company, e.title, e.status, e.url || '', e.dateFound || '', e.source || '', (e.notes || '').match(/req(?:uisition)?\s*(?:id|#)\s*[:#]?\s*\S+/i)?.[0] || ''].join('\t'));
      await write('jobpilot-records.tsv', ['employer\ttitle\tstatus\turl\tdate_found\tsource\treq_id', ...rows].join('\n'),
        `every job JobPilot tracks (${snap.records.length} records, any status; Applied and later mean Randy applied). Snapshot ${new Date().toISOString()}.`);
    } catch (e) {
      await write('jobpilot-records.tsv', '', `EMPTY: JobPilot could not be read (${(e as Error).message}). Hold every lead for review.`);
    }
    try {
      const cos = await trackedCompanies();
      const clean = (v: unknown) => String(v ?? '').replace(/[\t\n]+/g, ' ').trim();
      await write('jobpilot-companies.tsv', ['company\tcareers_url\tindustry\tlocation\tpriority\tinterest', ...cos.map(c => [c.name, c.career_url, c.industry, c.location, c.priority, c.interest_level].map(clean).join('\t'))].join('\n'),
        `the ${cos.length} companies Randy tracks in JobPilot, with careers pages: check these employers' boards first`);
    } catch { /* the records snapshot already says whether JobPilot could be read */ }
    // standing reference material for this routine (notes, past search rules, model job descriptions)
    const refDir = path.join(routineDir(rt.id), 'reference');
    for (const f of (await fsp.readdir(refDir).catch(() => [] as string[])).filter(f => /\.(md|txt|tsv|json)$/i.test(f)).sort()) {
      await write(`reference-${f}`, await fsp.readFile(path.join(refDir, f), 'utf8'), `reference: ${f} (standing notes for this search; the brief wins where they differ)`);
    }
    const ledger = await readLedger(rt.id);
    await write('ledger.json', JSON.stringify({ lastSuccessAt: rt.lastSuccessAt ?? null, runs: ledger.runs.slice(-30), leads: ledger.leads.map(x => ({ ...x, lead: undefined })) }, null, 1),
      'your prior runs and every lead you reported before (outcome, JobPilot record id). Use it for duplicates and the last successful search date.');
    files.push({ name: path.join(routineDir(rt.id), 'reports'), about: 'folder of your earlier reports (markdown), newest last by name' });
    await resumeFile(rt.resumePath, write, files);
    for (const b of rt.benchmarks) {
      const fromFile = b.file ? await fsp.readFile(b.file, 'utf8').catch(() => '') : '';
      const jd = b.applicationId ? await jobDescription(b.applicationId).catch(() => null) : fromFile.trim() ? { title: b.label, text: fromFile } : null;
      const name = `benchmark-${b.label.split(/\s/)[0].toLowerCase().replace(/[^a-z]/g, '')}.txt`;
      if (jd?.text.trim()) await write(name, `${b.label}\n\n${jd.text}`, `full job description: ${b.label}`);
      else await write(name, `${b.label}\n\n(Original job description unavailable; benchmark summary:)\n${b.summary}`, `benchmark summary only (original unavailable): ${b.label}`);
    }
  },

  prompt: (rt, c) => routinePrompt({ ...c, maxLeads: rt.maxLeads, payTarget: rt.payTarget, payTargetHourly: rt.payTargetHourly }),

  async finish(rt, r, text, c) {
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `${rt.name} finished without a usable lead list: ${parsed.error}` };
    const { leads, problems } = parseLeads(parsed.json);
    if (problems.length && !leads.length) return { fail: `${rt.name}’s lead list couldn’t be read: ${problems.join(' ')}` };

    // leads held last time because JobPilot couldn't be reached or a save failed get another try
    const ledger = await readLedger(rt.id);
    const retry = ledger.leads.filter(x => x.outcome === 'held' && x.retry && x.lead).map(x => ({ ...x.lead!, rank: 90 + x.lead!.rank }));
    const all = [...leads, ...retry.filter(x => !leads.some(l => leadKey(l) === leadKey(x)))];
    const today = localDate(new Date(), c.tz);

    let outcomes: Outcome[]; let unreachable = '';
    let companies: { id: string; name: string }[] = [];
    try {
      const snap = await snapshot(); companies = snap.companies;
      outcomes = classify(all, snap.records, { windowStart: r.routine!.window.from, max: rt.maxLeads, payTarget: rt.payTarget, payTargetHourly: rt.payTargetHourly });
    } catch (e) {
      unreachable = (e as Error).message;
      outcomes = all.map(l => ({ kind: 'hold' as const, lead: l, reason: `JobPilot couldn’t be checked for duplicates (${unreachable}); held for review.`, flags: [] }));
    }

    // create-only writes, best rank first; a failed save is held (and retried next run), never guessed
    const saved = new Map<Outcome, string>();
    for (const o of outcomes) {
      if (o.kind !== 'add') continue;
      const l = o.lead;
      try {
        const company = companies.find(x => normEmployer(x.name) === normEmployer(l.employer));
        const row = await createLead({
          company: l.employer, job_title: l.title, job_url: l.url, location: l.location || null, remote_type: remoteType(l.workArrangement || l.location),
          salary_range: l.basePay && !/undisclosed/i.test(l.basePay) ? `${l.basePay} (base)` : 'Undisclosed', date_found: l.dateFound && /^\d{4}-\d{2}-\d{2}$/.test(l.dateFound) ? l.dateFound : today,
          source: rt.source, notes: leadNotes(l, o.flags, { agent: rt.source, runId: r.id, dateFound: l.dateFound || today }),
        }, company?.id);
        saved.set(o, row.id);
      } catch (e) {
        Object.assign(o, { kind: 'hold', reason: `Save to JobPilot failed: ${(e as Error).message}` });
      }
    }
    const back = await readBack([...saved.values()]).catch(() => []);
    const confirmed = new Set(back.filter(b => b.status === 'Saved').map(b => b.id));

    const added = outcomes.filter(o => o.kind === 'add'), skipped = outcomes.filter(o => o.kind === 'skip'), held = outcomes.filter(o => o.kind === 'hold');
    const nSkipped = skipped.length + ((parsed.json as { skipped?: unknown[] }).skipped?.length || 0);
    const nHeld = held.length + ((parsed.json as { held?: unknown[] }).held?.length || 0);
    const counts = { added: added.length, skipped: nSkipped, held: nHeld };
    const notConfirmed = [...saved.values()].filter(id => !confirmed.has(id));

    const body = [
      `- Saved to JobPilot by Agent Hub: **${counts.added} added**, ${counts.skipped} skipped, ${counts.held} held (create-only, status “Saved”, source “${rt.source}”; read back: ${confirmed.size}/${saved.size} confirmed)`,
      unreachable ? `- **JobPilot couldn’t be reached, so every lead is held and nothing was saved.** The last successful search date was not moved.` : '',
      notConfirmed.length ? `- **Not confirmed on read-back:** ${notConfirmed.join(', ')}` : '',
      problems.length ? `- Lead-list problems: ${problems.join(' ')}` : '',
      '', `## Added to JobPilot`, added.length ? added.map(o => line(o, saved.get(o))).join('\n') : '- None.',
      '', `## Skipped by Agent Hub`, skipped.length ? skipped.map(o => line(o)).join('\n') : '- None.',
      '', `## Held for review`, held.length ? held.map(o => line(o)).join('\n') : '- None.',
      '', `## ${c.agentName}’s report`, '', parsed.report || '(no report text)',
    ].filter(x => x !== '').join('\n');

    await withLedger(rt.id, l => {
      for (const o of outcomes) {
        const k = leadKey(o.lead);
        l.leads = l.leads.filter(x => !(x.key === k && x.outcome === 'held')); // a retried hold is replaced by its new outcome
        const retryable = o.kind === 'hold' && /JobPilot|Save to JobPilot/.test(o.reason);
        l.leads.push({ key: k, employer: o.lead.employer, title: o.lead.title, url: o.lead.url, reqId: o.lead.reqId, postedDate: o.lead.postedDate, firstSeen: today, runId: r.id,
          outcome: o.kind === 'add' ? 'added' : o.kind === 'skip' ? 'skipped' : 'held', reason: o.kind === 'add' ? undefined : o.reason,
          recordId: saved.get(o) ?? (o.kind === 'skip' ? o.recordId : undefined), ...(retryable ? { retry: true, lead: o.lead } : {}) });
      }
    });
    // only a run whose search finished and whose leads were checked against JobPilot moves the date
    return { outcome: unreachable ? 'held' : 'success', counts, body, note: unreachable || undefined,
      summary: unreachable ? `JobPilot unreachable; ${counts.held} held` : `${counts.added} added to the backlog, ${counts.skipped} skipped, ${counts.held} held` };
  },
};
