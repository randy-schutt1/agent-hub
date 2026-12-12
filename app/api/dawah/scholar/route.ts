import fsp from 'node:fs/promises';
import path from 'node:path';
import { guard } from '@/lib/server/guard';
import { buildingFolder } from '@/lib/server/buildings';
import { checkScholarApproval, type ValidationStatus } from '@/lib/dawah-validate';
import { readJson } from '@/lib/server/kinds/dawah-script';
import { scholarFile, validationFile, validationStates, type StoredValidation } from '@/lib/server/kinds/dawah-validate';

// Human scholar sign-off gate for the Haitian dawah curriculum.
// No agent routine ever writes <draft>.scholar.json: only the owner/human scholar records sign-off here
// (or edits the file directly). Downstream agents (Haitian Creole Linguist, Kreyòl back-check) check
// <draft>.scholar.json with checkScholarApproval and refuse any draft without a valid matching sign-off.
//
// GET  ?scriptRoutineId=khatib-scripts → list validation pipeline status for every lesson in the series
// POST { draft, approved: true, scholar, date?, resolved_refs?, removed_refs?, creole_overrides?, notes? }
//      → verify against <draft>.validation.json and write <draft>.scholar.json

const DEFAULT_BUILDING = 'taqwa:haitian-dawah';

function curriculumRoot(override?: string | null) {
  if (override && process.env.AGENT_HUB_HOME && path.isAbsolute(override)) return override;
  const folder = buildingFolder(DEFAULT_BUILDING)?.folder;
  if (!folder) throw new Error('The Haitian Dawah building has no folder on this Mac.');
  return folder;
}

function safeDraftPath(rootDir: string, draft: string) {
  const draftsDir = path.resolve(rootDir, 'drafts');
  const full = path.isAbsolute(draft) ? path.resolve(draft) : path.resolve(draftsDir, draft);
  if (!full.startsWith(draftsDir + path.sep) || !full.endsWith('.md')) return null;
  return full;
}

export async function GET(req: Request) {
  const blocked = guard(req); if (blocked) return blocked;
  try {
    const sp = new URL(req.url).searchParams;
    const scriptRoutineId = sp.get('scriptRoutineId') || 'khatib-scripts';
    const rootDir = curriculumRoot(sp.get('rootDir'));
    const { states } = await validationStates(rootDir, scriptRoutineId);
    return Response.json({
      lessons: states.map(s => ({
        lesson: s.lesson.id, order: s.lesson.order, title: s.lesson.title, stage: s.stage,
        draft: s.latest?.data?.file ? path.relative(path.join(rootDir, 'drafts'), s.latest.data.file) : null,
        validationRun: s.validation?.run ?? null,
        unresolved: s.validation?.unresolved ?? [],
        scholar: s.scholar ? { scholar: s.scholar.scholar, date: s.scholar.date } : null,
        scholarReasons: s.scholarReasons,
      })),
    });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const blocked = guard(req, true); if (blocked) return blocked;
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  try {
    const rootDir = curriculumRoot(typeof body.rootDir === 'string' ? body.rootDir : null);
    const rawDraft = typeof body.draft === 'string' ? body.draft.trim() : '';
    const full = rawDraft ? safeDraftPath(rootDir, rawDraft) : null;
    if (!full) return Response.json({ error: 'draft must name a .md file inside the curriculum drafts/ folder.' }, { status: 400 });

    const validation = await readJson<StoredValidation | null>(validationFile(full), null);
    if (!validation) return Response.json({ error: 'No English validation record exists for this draft yet.' }, { status: 409 });

    const today = new Date().toISOString().slice(0, 10);
    const candidate = {
      approved: body.approved === true,
      scholar: body.scholar,
      date: typeof body.date === 'string' && body.date.trim() ? body.date.trim() : today,
      draft: path.basename(full),
      validationRun: validation.run,
      resolved_refs: body.resolved_refs ?? {},
      removed_refs: body.removed_refs ?? [],
      creole_overrides: body.creole_overrides ?? {},
      notes: body.notes ?? '',
    };
    const check = checkScholarApproval(candidate, {
      draftBase: path.basename(full),
      validationRun: validation.run,
      validationStatus: validation.status as ValidationStatus,
      unresolved: validation.unresolved ?? [],
    });
    if (!check.ok) return Response.json({ error: 'Human scholar sign-off incomplete.', reasons: check.reasons }, { status: 400 });

    const out = scholarFile(full);
    await fsp.writeFile(out, JSON.stringify(check.approval, null, 2) + '\n');
    setTimeout(() => { void import('@/lib/server/kinds/dawah-creole').then(m => m.maybeStartCreole()).catch(() => {}); }, 2000).unref?.();
    return Response.json({ ok: true, file: out, approval: check.approval });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}
