import { guard } from '@/lib/server/guard';
import { startRun } from '@/lib/server/runs';
import { buildingFolder } from '@/lib/server/buildings';
import { ModelError, modelFields } from '@/lib/server/modelpick';

// Summon a new freelance agent in a building: starts a fresh headless session in that project's folder.
export async function POST(req: Request) {
  const blocked = guard(req, true); if (blocked) return blocked;
  const { buildingId, task, agent = 'claude', model } = await req.json().catch(() => ({}));
  const bd = buildingFolder(String(buildingId || ''));
  if (!bd || !String(task || '').trim()) return Response.json({ error: 'buildingId and task are required.' }, { status: 400 });
  if (!bd.folder) return Response.json({ error: `${bd.name} has no project folder on this Mac yet.` }, { status: 400 });
  try {
    const kind = agent === 'codex' || agent === 'gemini' || agent === 'antigravity' ? agent : 'claude';
    const run = await startRun({ kind: 'summon', agent: kind, buildingId: String(buildingId), cwd: bd.folder, text: String(task), ...(await modelFields(kind, model)) });
    return Response.json({ run });
  } catch (e) { return Response.json({ error: (e as Error).message }, { status: e instanceof ModelError ? 400 : 500 }); }
}
