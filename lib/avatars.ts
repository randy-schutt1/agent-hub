import type { Look } from './looks';

// Profile picture resolution and fallback ring colors shared across Agents, Team, Balance and Org.

const ALIASES: Record<string, string> = {
  "ra'id": 'raid',
  release: 'release-engineer',
};

const PALETTE = ['#2563eb', '#7c3aed', '#0891b2', '#059669', '#d97706', '#db2777', '#4f46e5', '#b45309'];

/** Turn an agent or org person's display name into the filename stem under public/org/<slug>.jpg. */
export function avatarSlug(name: string, explicitPhoto?: string): string {
  if (explicitPhoto?.trim()) return explicitPhoto.trim();
  const key = name.trim().toLowerCase();
  if (ALIASES[key]) return ALIASES[key];
  return key
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'agent';
}

/** 1–2 uppercase initials for the fallback circle when no portrait file exists yet. */
export function avatarInitials(name: string): string {
  const parts = name.replace(/['’]/g, '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

/** Crisp ring color for circular avatars: explicit department color first, then look shirt color, else palette hash. */
export function avatarRing(name: string, look?: Look, explicit?: string): string {
  if (explicit) return explicit;
  if (look?.[2]) return look[2];
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
