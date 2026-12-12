import 'server-only';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildingFolder } from '../buildings';
import { readRoutines, RoutineError, withLedger, type ValidateRoutine } from '../routine-store';
import { listRuns } from '../runs';
import { lastJsonBlock } from '../../leads';
import { scriptRefs } from '../../dawah-script';
import {
  checkBackCheck, checkEnglishValidation, checkScholarApproval,
  type Backcheck, type BackcheckStatus, type EnglishValidation, type ResolvedQuranRef, type ScholarApproval, type ValidationStatus,
} from '../../dawah-validate';
import type { PeerReview, PeerStatus } from '../../dawah-peer';
import { resolveDraftQuranRefs } from '../quran-source';
import { lessonStates, readJson, type LessonState } from './dawah-script';
import type { FinishFail, FinishOk, Kind } from './types';

// Mutqin, the Quranic Validator of the Haitian dawah curriculum (Claude):
//   mode "english": takes the first lesson in series order whose Mudabbir review is "ready-for-validation"
//     and has no validation record yet. Code fetches approved Saheeh International English (en-saheeh.json)
//     plus Arabic Uthmani & imam-approved Kreyòl status from quran_ht, puts the exact text in the prompt,
//     checks Mutqin's report (refusing any Qur'an/hadith quote from memory), splices the approved English
//     Qur'an text in code, keeps unresolved references and all [HADITH …] placeholders intact and flagged,
//     and writes <draft>.validation.json/.md + (on pass) <draft>.validated.json/.md. Passing moves the
//     draft to "awaiting-scholar" — never past the human scholar gate (<draft>.scholar.json).
//   mode "back-check": after the human scholar signs off and the Haitian Creole Linguist writes
//     <draft>.ht.json, verifies the Kreyòl preserves the approved English meaning and matches imam-approved
//     Kreyòl Qur'an text verbatim in code (quran_ht approved rows only). Writes <draft>.backcheck.json/.md.

function root(rt: Pick<ValidateRoutine, 'buildingId' | 'rootDir'>) {
  const folder = buildingFolder(rt.buildingId)?.folder;
  if (!folder && !rt.rootDir) throw new RoutineError('The building has no folder on this Mac.');
  return rt.rootDir || folder!;
}
const curriculum = (rt: ValidateRoutine, f: string) => fsp.readFile(path.join(root(rt), 'agents', f), 'utf8').catch(() => '');
const draftJson = (md: string) => md.replace(/\.md$/, '.json');

export const validationFile = (draftMd: string) => draftMd.replace(/\.md$/, '') + '.validation.json';
export const validatedFile = (draftMd: string) => draftMd.replace(/\.md$/, '') + '.validated.json';
export const scholarFile = (draftMd: string) => draftMd.replace(/\.md$/, '') + '.scholar.json';
export const creoleFile = (draftMd: string) => draftMd.replace(/\.md$/, '') + '.ht.json';
export const backcheckFile = (draftMd: string) => draftMd.replace(/\.md$/, '') + '.backcheck.json';

export type StoredValidation = EnglishValidation & { draft: string; run: string; date: string; quran_sources: ResolvedQuranRef[]; quran_ht_reachable: boolean };
export type StoredValidatedScript = {
  agent: 'quranic-validator'; lesson: string; title: string; draft: string; validationRun: string; date: string;
  status: 'awaiting-scholar'; sections: { name: string; text: string }[]; unresolved: EnglishValidation['unresolved'];
};
export type StoredCreoleDraft = {
  agent?: string; lesson?: string; title_ht?: string; draft?: string; run: string; date?: string; revision?: number;
  sections: { name: string; text: string }[];
};
export type StoredBackcheck = Backcheck & { draft: string; creoleRun: string; run: string; date: string };
export type StoredPeer = PeerReview & { draft: string; creoleRun: string; backcheckRun: string; run: string; date: string; creoleRevision: number };

export type PipelineStage =
  | 'not drafted' | 'awaiting review' | 'revise' | 'needs-owner'
  | 'awaiting-validation' | 'validation-revise' | 'awaiting-scholar'
  | 'scholar-approved' | 'awaiting-backcheck' | BackcheckStatus | PeerStatus;

export type ValidationLessonState = LessonState & {
  validation: StoredValidation | null;
  scholar: ScholarApproval | null;
  scholarReasons: string[];
  creole: StoredCreoleDraft | null;
  backcheck: StoredBackcheck | null;
  peer: StoredPeer | null;
  stage: PipelineStage;
};

/** Full validation-stage status of every lesson in the current series. */
export async function validationStates(rootDir: string, scriptRoutineId: string): Promise<{ states: ValidationLessonState[] }> {
  const { states } = await lessonStates(rootDir, scriptRoutineId);
  const out: ValidationLessonState[] = [];
  for (const s of states) {
    const file = s.latest?.data?.file;
    if (s.state !== 'ready-for-validation') {
      out.push({ ...s, validation: null, scholar: null, scholarReasons: [], creole: null, backcheck: null, peer: null, stage: s.state });
      continue;
    }
    if (!file) {
      out.push({ ...s, validation: null, scholar: null, scholarReasons: [], creole: null, backcheck: null, peer: null, stage: 'not drafted' });
      continue;
    }
    const validation = await readJson<StoredValidation | null>(validationFile(file), null);
    if (!validation) {
      out.push({ ...s, validation: null, scholar: null, scholarReasons: [], creole: null, backcheck: null, peer: null, stage: 'awaiting-validation' });
      continue;
    }
    if (validation.status !== 'awaiting-scholar') {
      out.push({ ...s, validation, scholar: null, scholarReasons: [], creole: null, backcheck: null, peer: null, stage: 'validation-revise' });
      continue;
    }
    const rawScholar = await readJson<unknown>(scholarFile(file), null);
    const gate = checkScholarApproval(rawScholar, {
      draftBase: path.basename(file),
      validationRun: validation.run,
      validationStatus: validation.status as ValidationStatus,
      unresolved: validation.unresolved ?? [],
    });
    if (!gate.ok) {
      out.push({ ...s, validation, scholar: null, scholarReasons: gate.reasons, creole: null, backcheck: null, peer: null, stage: 'awaiting-scholar' });
      continue;
    }
    const creole = await readJson<StoredCreoleDraft | null>(creoleFile(file), null);
    if (!creole || !Array.isArray(creole.sections) || !creole.sections.length) {
      out.push({ ...s, validation, scholar: gate.approval, scholarReasons: [], creole: null, backcheck: null, peer: null, stage: 'scholar-approved' });
      continue;
    }
    const backcheck = await readJson<StoredBackcheck | null>(backcheckFile(file), null);
    if (!backcheck || backcheck.creoleRun !== creole.run) {
      out.push({ ...s, validation, scholar: gate.approval, scholarReasons: [], creole, backcheck, peer: null, stage: 'awaiting-backcheck' });
      continue;
    }
    if (backcheck.status !== 'ready-for-peer-review') {
      out.push({ ...s, validation, scholar: gate.approval, scholarReasons: [], creole, backcheck, peer: null, stage: backcheck.status });
      continue;
    }
    const peer = await readJson<StoredPeer | null>(file.replace(/\.md$/, '') + '.peer.json', null);
    if (!peer || peer.creoleRun !== creole.run) {
      out.push({ ...s, validation, scholar: gate.approval, scholarReasons: [], creole, backcheck, peer, stage: 'ready-for-peer-review' });
      continue;
    }
    out.push({ ...s, validation, scholar: gate.approval, scholarReasons: [], creole, backcheck, peer, stage: peer.status });
  }
  return { states: out };
}

async function nextEnglish(rt: ValidateRoutine) {
  const { states } = await validationStates(root(rt), rt.scriptRoutineId);
  return states.find(s => s.stage === 'awaiting-validation') ?? null;
}

async function nextBackcheck(rt: ValidateRoutine) {
  const { states } = await validationStates(root(rt), rt.scriptRoutineId);
  return states.find(s => s.stage === 'awaiting-backcheck') ?? null;
}

async function maybeStart(mode: 'english' | 'back-check'): Promise<void> {
  const { routines } = await readRoutines();
  const runs = await listRuns();
  for (const rt of routines) {
    if (rt.kind !== 'dawah-validate' || rt.mode !== mode || rt.paused) continue;
    if (runs.some(r => r.routine?.id === rt.id && (r.status === 'running' || r.routine.processed !== 'done'))) continue;
    const next = mode === 'english' ? await nextEnglish(rt).catch(() => null) : await nextBackcheck(rt).catch(() => null);
    if (!next) continue;
    const { runRoutine } = await import('../routines');
    await runRoutine(rt.id, { trigger: 'dispatch' }).catch(e => console.error(`[agent-hub] validate(${mode}) start`, e));
  }
}

/** Auto-start English validation when a draft reaches ready-for-validation and no English validation is in flight. */
export const maybeStartValidation = () => maybeStart('english');
/** Auto-start Kreyòl back-check when a scholar-approved draft has a new Kreyòl transcreation and no back-check is in flight. */
export const maybeStartBackcheck = () => maybeStart('back-check');

function formatScripturePack(resolved: ResolvedQuranRef[], hadith: string[], bible: string[], htReachable: boolean, htNote?: string) {
  const qLines = resolved.map(r => {
    if (r.unresolved) return `- **[QURAN ${r.raw}]** — UNRESOLVED: ${r.reason} (keep placeholder and flag for scholar).`;
    const htStatus = !htReachable
      ? `quran_ht unreachable (${htNote || 'offline'})`
      : r.htApprovedComplete
        ? `imam-approved Kreyòl available in quran_ht`
        : `NOT yet imam-approved in quran_ht (${Object.entries(r.htStatuses ?? {}).map(([k, v]) => `${k}: ${v}`).join(', ') || 'no record'})`;
    return [
      `- **[QURAN ${r.raw}]** (Qur’an ${r.normalized}):`,
      `  - English (Saheeh International): “${r.enText}”`,
      r.arabicText ? `  - Arabic (Uthmani): ${r.arabicText}` : '',
      `  - Kreyòl status: ${htStatus}`,
    ].filter(Boolean).join('\n');
  });
  const hLines = hadith.map(h => `- **[HADITH ${h}]** — No approved local hadith source loaded. Keep placeholder intact; mark \`needs-scholar\` (or \`remove\` if dubious) and never quote hadith wording from memory.`);
  const bLines = bible.map(b => `- **[BIBLE ${b}]** — Kept as placeholder for audience translation; flag only if Islamic framing around it is inaccurate.`);
  return [
    '### Qur’an references (code-fetched)',
    qLines.join('\n') || '- none in draft',
    '',
    '### Hadith references',
    hLines.join('\n') || '- none in draft',
    '',
    '### Bible references',
    bLines.join('\n') || '- none in draft',
  ].join('\n');
}

export const validateKind: Kind<ValidateRoutine> = {
  inline: true, freshSession: true,

  async prepare(rt, _dir, write) {
    const [mission, role] = await Promise.all([curriculum(rt, 'shared/mission.md'), curriculum(rt, 'roles/quranic-validator.md')]);
    if (!role) throw new RoutineError('The curriculum file agents/roles/quranic-validator.md is missing.');

    if (rt.mode === 'english') {
      const next = await nextEnglish(rt);
      if (!next) throw new RoutineError('No draft is waiting for English Quranic validation.', 409);
      const file = next.latest!.data!.file!;
      const draft = await readJson<{ sections?: { name: string; text: string }[]; notes_for_validator?: string }>(draftJson(file), {});
      const sections = draft.sections ?? [];
      const refs = scriptRefs(sections.map(s => s.text).join('\n\n'));
      const { resolved, quranHt } = await resolveDraftQuranRefs(refs.quran);
      await write('input.json', JSON.stringify({ mode: 'english', key: next.key, lesson: next.lesson.id, draft: file, refs, resolvedQuran: resolved, quranHtReachable: quranHt.reachable }), 'draft and code-fetched scripture pack');
      const draftMd = await fsp.readFile(file, 'utf8').catch(() => { throw new RoutineError(`The draft ${file} is missing.`); });
      return {
        extra: `${mission}\n\n${role}

## The lesson plan
\`\`\`json
${JSON.stringify(next.lesson, null, 1)}
\`\`\`

## Notes for the Quranic Validator
- From the Scriptwriter: ${draft.notes_for_validator || '—'}
- From the Strategy Manager: ${next.review?.for_validator || '—'}

## Scripture Reference Pack (read by Agent Hub in code — do not quote anything else from memory)
${formatScripturePack(resolved, refs.hadith, refs.bible, quranHt.reachable, quranHt.note)}

## The English draft to validate
${draftMd.replace(/\n## Agent Hub's checks[\s\S]*$/, '').trim()}`,
      };
    }

    // mode === 'back-check'
    const next = await nextBackcheck(rt);
    if (!next) throw new RoutineError('No scholar-approved Kreyòl transcreation is waiting for back-check.', 409);
    const file = next.latest!.data!.file!;
    const validated = await readJson<StoredValidatedScript | null>(validatedFile(file), null);
    if (!validated) throw new RoutineError(`Validated English script missing for ${path.basename(file)}.`);
    const draft = await readJson<{ sections?: { name: string; text: string }[] }>(draftJson(file), {});
    const origRefs = scriptRefs((draft.sections ?? []).map(s => s.text).join('\n\n'));
    const { resolved, quranHt } = await resolveDraftQuranRefs(origRefs.quran);
    if (origRefs.quran.length && !quranHt.reachable) {
      throw new RoutineError(`Cannot run Kreyòl back-check without reading imam-approved text from quran_ht (${quranHt.note || 'unreachable'}).`);
    }
    const scholar = next.scholar!;
    const creole = next.creole!;
    await write('input.json', JSON.stringify({
      mode: 'back-check', key: next.key, lesson: next.lesson.id, draft: file, creoleRun: creole.run,
      resolvedQuran: resolved, scholarCreoleOverrides: scholar.creole_overrides ?? {},
    }), 'approved English, Kreyòl transcreation and imam-approved Kreyòl Qur’an pack');

    const kreyolPack = resolved.map(r => {
      const label = r.normalized || r.raw;
      const override = scholar.creole_overrides?.[r.raw] || scholar.creole_overrides?.[label];
      if (r.htApprovedComplete && r.htApprovedText) return `- **Qur’an ${label}** (imam-approved in quran_ht):\n  - English (Saheeh International): “${r.enText}”\n  - Approved Kreyòl: “${r.htApprovedText}”`;
      if (override) return `- **Qur’an ${label}** (scholar-supplied Kreyòl override):\n  - English (Saheeh International): “${r.enText}”\n  - Scholar Kreyòl: “${override}”`;
      return `- **Qur’an ${label}** — NO imam-approved Kreyòl in quran_ht yet (${Object.entries(r.htStatuses ?? {}).map(([k, v]) => `${k}: ${v}`).join(', ') || 'unapproved'}). Must remain as \`[QURAN ${label}]\` placeholder for the human scholar.`;
    }).join('\n') || '- no Qur’an references in this lesson';

    return {
      extra: `${mission}\n\n${role}

## Human scholar sign-off (verified by Agent Hub)
- Signed by: ${scholar.scholar} on ${scholar.date}${scholar.notes ? `\n- Notes: ${scholar.notes}` : ''}

## Imam-approved Kreyòl Qur’an pack (read by Agent Hub in code)
${kreyolPack}

## Scholar-approved English script
${validated.sections.map(s => `### ${s.name}\n${s.text}`).join('\n\n')}

## Haitian Creole Linguist’s Kreyòl transcreation (run ${creole.run})
${creole.sections.map(s => `### ${s.name}\n${s.text}`).join('\n\n')}`,
    };
  },

  prompt(rt, c) {
    const head = `You are ${c.agentName}, the Quranic Validator of the Haitian dawah curriculum team. This is an Agent Hub routine run (${c.runLabel}, ${c.trigger}), stage: ${rt.mode}. Today is ${c.today}.`;
    const brief = `<standing-brief>\n${c.brief.trim()}\n</standing-brief>`;
    if (rt.mode === 'english') return `${head}

${c.extra}

${brief}

## Your job in this run: validate this English draft before the human scholar sees it
- Judge every Qur'an reference against the exact Saheeh International text in the Scripture Reference Pack above.
- Check every Islamic claim in every section for doctrinal accuracy and Meccan scope.
- Never quote Qur'an or hadith wording from memory. Agent Hub splices the approved Saheeh International text into the validated script in code; unresolved references and all [HADITH …] placeholders stay intact and flagged for the human scholar.

## What Agent Hub checks
- Any quoted Qur'an or hadith wording not present in the code-supplied Scripture Reference Pack fails the run.
- Every placeholder in the draft must appear in "references". Unresolved Qur'an refs and all hadith refs are forced to "needs-scholar" (unless marked "remove").
- Every item in "issues" must name an exact section heading and quote words verbatim from that section.
- A "pass" verdict with any "blocking" issue or "misapplied"/"remove" reference is downgraded to "revise". Passing moves the draft to "awaiting-scholar" — never past the human scholar.

## Your answer
A short validation report in plain English, then, last, the English validation JSON block from your role file. Nothing after it.`;

    return `${head}

${c.extra}

${brief}

## Your job in this run: Kreyòl back-check
Compare the Kreyòl transcreation section by section against the scholar-approved English script and the imam-approved Kreyòl Qur'an pack.

## What Agent Hub checks
- Any quoted Qur'an or hadith wording not in the approved texts above fails the run.
- Code checks verbatim match for every imam-approved (or scholar-overridden) Kreyòl ayah; any mismatch or invented Kreyòl Qur'an text for an unapproved ayah fails scripture_accurate and forces "revise-creole".
- Any ayah without imam-approved Kreyòl text (placeholder kept intact) prevents "pass" and moves the draft to "needs-scholar".
- Every item in "issues" must name an exact Kreyòl section heading and quote words verbatim from that section.

## Your answer
A short back-check report in plain English, then, last, the Kreyòl back-check JSON block from your role file. Nothing after it.`;
  },

  async finish(rt, r, text, c): Promise<FinishOk | FinishFail> {
    const parsed = lastJsonBlock(text);
    if ('error' in parsed) return { fail: `The Quranic Validator’s answer had no usable JSON: ${parsed.error.replace('lead list', 'validation')}` };
    const input = JSON.parse(await fsp.readFile(path.join(r.routine!.contextDir, 'input.json'), 'utf8')) as {
      mode: 'english' | 'back-check'; key: string; lesson: string; draft: string; creoleRun?: string;
      refs?: { quran: string[]; hadith: string[]; bible: string[] }; resolvedQuran: ResolvedQuranRef[]; quranHtReachable?: boolean;
      scholarCreoleOverrides?: Record<string, string>;
    };
    const { states } = await validationStates(root(rt), rt.scriptRoutineId);
    const st = states.find(s => s.key === input.key);
    if (!st) return { fail: `Lesson ${input.lesson} is no longer in the current series; nothing was saved.` };

    if (rt.mode === 'english') {
      const draft = await readJson<{ title?: string; sections?: { name: string; text: string }[] }>(draftJson(input.draft), {});
      const res = checkEnglishValidation(parsed.json, { sections: draft.sections ?? [], refs: input.refs ?? { quran: [], hadith: [], bible: [] }, resolvedQuran: input.resolvedQuran });
      if ('fail' in res) return { fail: `Validation not usable: ${res.fail}.` };
      const { validation, validatedSections, notes } = res;
      const stored: StoredValidation = { ...validation, draft: input.draft, run: r.id, date: c.today, quran_sources: input.resolvedQuran, quran_ht_reachable: !!input.quranHtReachable };
      const out = validationFile(input.draft);
      await fsp.writeFile(out, JSON.stringify({ agent: 'quranic-validator', ...stored, check_notes: notes }, null, 2) + '\n');

      const refTable = validation.references.map(ref => `- **${ref.kind.toUpperCase()} ${ref.ref}**: ${ref.status}${ref.note ? ` — ${ref.note}` : ''}`).join('\n') || '- none';
      const issueLines = validation.issues.map(i => `- [${i.severity}] **${i.section}**: ${i.quote ? `“${i.quote}” — ` : ''}${i.issue}${i.fix ? ` → ${i.fix}` : ''}`).join('\n') || '- none';
      const unresLines = validation.unresolved.map(u => `- **${u.key}**: ${u.reason}`).join('\n') || '- none';
      const label = validation.status === 'awaiting-scholar' ? 'Passed — awaiting human scholar sign-off (.scholar.json)' : 'Revision required before human scholar review';
      const md = `# Quranic Validation (English): ${st.lesson.order}. ${st.lesson.title}\n\n_${label}. Run ${r.id}, ${c.today}, of ${path.basename(input.draft)}._\n\n${parsed.report}\n\n## References\n${refTable}\n\n## Unresolved placeholders (for human scholar)\n${unresLines}\n\n## Issues\n${issueLines}\n\n**For the human scholar:** ${validation.for_scholar || '—'}\n\n## Agent Hub's checks\n- Verdict: ${validation.verdict} → **${validation.status}**.\n- Unresolved references: ${validation.unresolved.length}.\n${notes.map(n => `- ${n}`).join('\n')}\n`;
      await fsp.writeFile(out.replace(/\.json$/, '.md'), md);

      let validatedNote = '';
      if (validation.status === 'awaiting-scholar' && validatedSections) {
        const vOut = validatedFile(input.draft);
        const vDoc: StoredValidatedScript = {
          agent: 'quranic-validator', lesson: st.lesson.id, title: draft.title || st.lesson.title,
          draft: path.basename(input.draft), validationRun: r.id, date: c.today,
          status: 'awaiting-scholar', sections: validatedSections, unresolved: validation.unresolved,
        };
        await fsp.writeFile(vOut, JSON.stringify(vDoc, null, 2) + '\n');
        const vMd = `# ${st.lesson.order}. ${vDoc.title} (Validated English — Awaiting Human Scholar)\n\n_Validated by ${c.agentName} (run ${r.id}, ${c.today}) from ${path.basename(input.draft)}. Approved Qur’an wording spliced by code (Saheeh International). Human scholar sign-off (${path.basename(scholarFile(input.draft))}) is required before Kreyòl transcreation._\n\n${validatedSections.map(s => `## ${s.name}\n\n${s.text}`).join('\n\n')}\n\n---\n\n## Unresolved placeholders requiring human scholar sign-off\n${unresLines}\n`;
        await fsp.writeFile(vOut.replace(/\.json$/, '.md'), vMd);
        validatedNote = `\nValidated script: ${vOut} and .md (human scholar gate open for sign-off at ${scholarFile(input.draft)})`;
      }

      const at = new Date().toISOString();
      await withLedger(rt.id, l => { l.items = [...(l.items ?? []), { kind: rt.kind, key: input.draft, runId: r.id, at, outcome: validation.status, data: { mode: 'english', lesson: input.key, unresolved: validation.unresolved.length } }]; });
      setTimeout(() => { void maybeStartValidation().catch(() => {}); }, 2000).unref?.();
      return {
        outcome: 'success',
        counts: { references: validation.references.length, unresolved: validation.unresolved.length, issues: validation.issues.length },
        summary: `Lesson ${st.lesson.order} “${st.lesson.title}”: ${validation.status === 'awaiting-scholar' ? `awaiting human scholar${validation.unresolved.length ? ` (${validation.unresolved.length} unresolved ref${validation.unresolved.length === 1 ? '' : 's'})` : ''}` : `revise (${validation.issues.length} issue${validation.issues.length === 1 ? '' : 's'})`}`,
        body: `\n## Validation (${c.agentName})\n\n${md}\nSaved: ${out} and .md${validatedNote}\n`,
      };
    }

    // mode === 'back-check'
    const creole = await readJson<StoredCreoleDraft | null>(creoleFile(input.draft), null);
    if (!creole) return { fail: `The Kreyòl draft for ${path.basename(input.draft)} is missing.` };
    const res = checkBackCheck(parsed.json, { sections: creole.sections ?? [], resolvedQuran: input.resolvedQuran, scholarCreoleOverrides: input.scholarCreoleOverrides });
    if ('fail' in res) return { fail: `Back-check not usable: ${res.fail}.` };
    const { backcheck, notes } = res;
    const stored: StoredBackcheck = { ...backcheck, draft: input.draft, creoleRun: input.creoleRun || creole.run, run: r.id, date: c.today };
    const out = backcheckFile(input.draft);
    await fsp.writeFile(out, JSON.stringify({ agent: 'quranic-validator', ...stored, check_notes: notes }, null, 2) + '\n');
    const issueLines = backcheck.issues.map(i => `- [${i.severity}] **${i.section}**: ${i.quote ? `“${i.quote}” — ` : ''}${i.issue}${i.fix ? ` → ${i.fix}` : ''}`).join('\n') || '- none';
    const md = `# Quranic Back-Check (Kreyòl): ${st.lesson.order}. ${st.lesson.title}\n\n_Status: **${backcheck.status}**. Run ${r.id}, ${c.today}, of Kreyòl run ${stored.creoleRun}._\n\n${parsed.report}\n\n## Faithfulness\n- Meaning preserved: ${backcheck.faithfulness.meaning_preserved ? '✓' : '✗'}\n- Scripture accurate: ${backcheck.faithfulness.scripture_accurate ? '✓' : '✗'}\n- No doctrinal drift: ${backcheck.faithfulness.no_doctrinal_drift ? '✓' : '✗'}\n\n## Missing imam-approved Kreyòl Qur’an ayahs\n${backcheck.missing_creole_quran.map(x => `- Qur’an ${x}`).join('\n') || '- none'}\n\n## Issues\n${issueLines}\n\n**For the Peer Reviewer:** ${backcheck.for_peer_reviewer || '—'}\n\n## Agent Hub's checks\n- Verdict: ${backcheck.verdict} → **${backcheck.status}**.\n${notes.map(n => `- ${n}`).join('\n')}\n`;
    await fsp.writeFile(out.replace(/\.json$/, '.md'), md);

    const at = new Date().toISOString();
    await withLedger(rt.id, l => { l.items = [...(l.items ?? []), { kind: rt.kind, key: `${input.draft}|${stored.creoleRun}`, runId: r.id, at, outcome: backcheck.status, data: { mode: 'back-check', lesson: input.key, creoleRun: stored.creoleRun } }]; });
    setTimeout(() => { void maybeStartBackcheck().catch(() => {}); }, 2000).unref?.();
    if (backcheck.status === 'revise-creole') setTimeout(() => { void import('./dawah-creole').then(m => m.maybeStartCreole()).catch(() => {}); }, 2000).unref?.();
    if (backcheck.status === 'ready-for-peer-review') setTimeout(() => { void import('./dawah-peer').then(m => m.maybeStartPeerReview()).catch(() => {}); }, 2000).unref?.();
    return {
      outcome: 'success',
      counts: { issues: backcheck.issues.length, missingCreole: backcheck.missing_creole_quran.length },
      summary: `Lesson ${st.lesson.order} “${st.lesson.title}” back-check: ${backcheck.status}`,
      body: `\n## Kreyòl Back-Check (${c.agentName})\n\n${md}\nSaved: ${out} and .md\n`,
    };
  },
};
