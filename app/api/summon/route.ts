import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { guard } from '@/lib/server/guard';
import { startRun } from '@/lib/server/runs';
import { allBuildings } from '@/lib/towns';

// Summon a new agent in a building: starts a fresh headless session in that project's folder.
export async function POST(req: Request) {
  const blocked = guard(req, true); if (blocked) return blocked;
  const { buildingId, task, agent = 'claude' } = await req.json().catch(() => ({}));
  const bd = allBuildings().find(b => b.id === buildingId);
  if (!bd || !String(task || '').trim()) return Response.json({ error: 'buildingId and task are required.' }, { status: 400 });
  const folder = bd.folders.map(f => path.join(os.homedir(), f)).find(f => !f.endsWith('-') && fs.existsSync(f));
  if (!folder) return Response.json({ error: `${bd.name} has no project folder on this Mac yet.` }, { status: 400 });
  try {
    const kind = agent === 'codex' || agent === 'gemini' || agent === 'antigravity' ? agent : 'claude';
    const run = await startRun({ kind: 'summon', agent: kind, buildingId: bd.id, cwd: folder, text: String(task) });
    return Response.json({ run });
  } catch (e) { return Response.json({ error: (e as Error).message }, { status: 500 }); }
}
