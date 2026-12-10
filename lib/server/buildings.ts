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

let deployCache: { at: number; ids: string[] } | null = null;
/** Buildings an agent can be deployed to (they have a folder on this Mac). Cached for a minute. */
export function deployableBuildings(): string[] {
  if (deployCache && Date.now() - deployCache.at < 60e3) return deployCache.ids;
  const ids = allBuildings().filter(b => buildingFolder(b.id)?.folder).map(b => b.id);
  deployCache = { at: Date.now(), ids };
  return ids;
}
