import 'server-only';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseQuranRef, resolveQuranRef, type ResolvedQuranRef } from '../dawah-validate';

// Read-only connector to quran-creole-translation-platform:
//   - English Qur'an text: local lib/reference/en-saheeh.json (all 6,236 ayahs, Saheeh International).
//   - Arabic Uthmani & imam-reviewed Kreyòl: Supabase schema `quran_ht` over HTTPS, GET only,
//     reading NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY from the platform's .env.local
//     (migration 0008 revoked anon reads on quran_ht). Only segments with approved status
//     ('approved' | 'approved_pending_lock' | 'final_locked' | 'published') are returned as
//     imam-approved Kreyòl; ai_drafted and awaiting_review rows are never returned as approved text.
// Test hooks: AGENT_HUB_QURAN_PLATFORM_DIR, AGENT_HUB_QURAN_SUPABASE_URL, AGENT_HUB_QURAN_SUPABASE_KEY.

export const APPROVED_SEGMENT_STATUSES = new Set(['approved', 'approved_pending_lock', 'final_locked', 'published']);

export const quranPlatformDir = () =>
  process.env.AGENT_HUB_QURAN_PLATFORM_DIR || path.join(os.homedir(), 'projects/apps/Islamic Apps/quran-creole-translation-platform');

const enCache = new Map<string, Record<string, string>>();

/** Load the local Saheeh International "surah:ayah" → English text map. */
export async function loadEnglishQuran(): Promise<Record<string, string>> {
  const file = path.join(quranPlatformDir(), 'lib', 'reference', 'en-saheeh.json');
  const cached = enCache.get(file);
  if (cached) return cached;
  const raw = await fsp.readFile(file, 'utf8').catch(() => {
    throw new Error(`Can't read Saheeh International source at ${file}.`);
  });
  const parsed = JSON.parse(raw) as Record<string, string>;
  enCache.set(file, parsed);
  return parsed;
}

type Conn = { url: string; key: string };
async function supabaseConn(): Promise<Conn | null> {
  if (process.env.AGENT_HUB_QURAN_SUPABASE_URL && process.env.AGENT_HUB_QURAN_SUPABASE_KEY) {
    return { url: process.env.AGENT_HUB_QURAN_SUPABASE_URL, key: process.env.AGENT_HUB_QURAN_SUPABASE_KEY };
  }
  // When a test overrides AGENT_HUB_QURAN_PLATFORM_DIR without setting Supabase test hooks, only read .env.local if it exists there
  const raw = await fsp.readFile(path.join(quranPlatformDir(), '.env.local'), 'utf8').catch(() => '');
  if (!raw) return null;
  const env = Object.fromEntries(raw.split('\n').filter(l => /^[A-Z0-9_]+=/.test(l)).map(l => {
    const i = l.indexOf('=');
    return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')];
  }));
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return { url: env.NEXT_PUBLIC_SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY };
}

type AyahRow = {
  surah_number: number; ayah_number: number; arabic_text: string;
  segments?: { segment_number: number; status: string; translation_current?: { current_text?: string } | { current_text?: string }[] | null }[] | null;
};

export type QuranHtResult = {
  reachable: boolean;
  arabic: Record<string, string>;
  creoleApproved: Record<string, string>;
  statuses: Record<string, string>;
  note?: string;
};

/** Read-only fetch of Uthmani Arabic and imam-approved Kreyòl from Supabase quran_ht for the requested "surah:ayah" keys. */
export async function fetchQuranHt(keys: string[]): Promise<QuranHtResult> {
  const unique = [...new Set(keys)].filter(k => /^\d+:\d+$/.test(k));
  if (!unique.length) return { reachable: true, arabic: {}, creoleApproved: {}, statuses: {} };
  const c = await supabaseConn();
  if (!c) return { reachable: false, arabic: {}, creoleApproved: {}, statuses: {}, note: 'quran_ht database settings not configured' };

  const arabic: Record<string, string> = {};
  const creoleApproved: Record<string, string> = {};
  const statuses: Record<string, string> = {};

  try {
    // batch in groups of 40 so the PostgREST query URL stays short
    for (let i = 0; i < unique.length; i += 40) {
      const batch = unique.slice(i, i + 40);
      const clauses = batch.map(k => {
        const [s, a] = k.split(':');
        return `and(surah_number.eq.${s},ayah_number.eq.${a})`;
      }).join(',');
      const route = `ayahs?select=surah_number,ayah_number,arabic_text,segments(segment_number,status,translation_current(current_text))&or=(${clauses})`;
      const r = await fetch(`${c.url.replace(/\/+$/, '')}/rest/v1/${route}`, {
        method: 'GET',
        headers: { apikey: c.key, Authorization: `Bearer ${c.key}`, 'Accept-Profile': 'quran_ht' },
        signal: AbortSignal.timeout(20e3),
      });
      if (!r.ok) {
        const txt = await r.text().catch(() => '');
        return { reachable: false, arabic: {}, creoleApproved: {}, statuses: {}, note: `quran_ht GET failed (${r.status}): ${txt.slice(0, 160)}` };
      }
      const rows = await r.json() as AyahRow[];
      for (const row of rows) {
        const k = `${row.surah_number}:${row.ayah_number}`;
        if (row.arabic_text) arabic[k] = row.arabic_text.replace(/^\uFEFF/, '').trim();
        const segs = row.segments ?? [];
        const seg = segs.find(s => s.segment_number === 1) ?? [...segs].sort((a, b) => a.segment_number - b.segment_number)[0];
        if (!seg) { statuses[k] = 'not_started'; continue; }
        statuses[k] = seg.status || 'not_started';
        const tc = Array.isArray(seg.translation_current) ? seg.translation_current[0] : seg.translation_current;
        const text = tc?.current_text?.trim() ?? '';
        if (APPROVED_SEGMENT_STATUSES.has(seg.status) && text) creoleApproved[k] = text;
      }
    }
    return { reachable: true, arabic, creoleApproved, statuses };
  } catch (e) {
    return { reachable: false, arabic: {}, creoleApproved: {}, statuses: {}, note: `quran_ht unreachable: ${(e as Error).message}` };
  }
}

/** Resolve all [QURAN …] placeholder strings for a draft from Saheeh International + quran_ht. */
export async function resolveDraftQuranRefs(rawRefs: string[]): Promise<{ resolved: ResolvedQuranRef[]; quranHt: QuranHtResult }> {
  const enMap = await loadEnglishQuran();
  const keys = rawRefs.flatMap(r => parseQuranRef(r)?.keys ?? []);
  const quranHt = await fetchQuranHt(keys);
  const resolved = rawRefs.map(raw => resolveQuranRef(raw, enMap, quranHt.creoleApproved, quranHt.arabic, quranHt.statuses));
  return { resolved, quranHt };
}
