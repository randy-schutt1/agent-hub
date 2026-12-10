import 'server-only';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { allBuildings } from '../towns';

/** A building's project folder on this Mac: its first folder that exists (prefix rules skipped). */
export function buildingFolder(buildingId: string): { name: string; folder: string | null } | null {
  const bd = allBuildings().find(b => b.id === buildingId);
  if (!bd) return null;
  const folder = bd.folders.map(f => path.join(os.homedir(), f)).find(f => !f.endsWith('-') && fs.existsSync(f)) || null;
  return { name: bd.name, folder };
}
