'use client';
import { useState } from 'react';
import Image from 'next/image';
import { avatarInitials, avatarRing, avatarSlug } from '@/lib/avatars';
import type { Look } from '@/lib/looks';

const FAILED_SLUGS = new Set<string>();

/**
 * Circular executive headshot used uniformly across Agents, Team, Balance and Org.
 * Loads /org/<slug>.jpg and falls back cleanly to a ringed monogram when no portrait file exists yet.
 */
export default function AgentAvatar({ name, photo, look, ring, size = 36 }: {
  name: string;
  photo?: string;
  look?: Look;
  ring?: string;
  size?: number;
}) {
  const slug = avatarSlug(name, photo);
  const [failedSlug, setFailedSlug] = useState<string | null>(() => (FAILED_SLUGS.has(slug) ? slug : null));
  const bad = failedSlug === slug || FAILED_SLUGS.has(slug);
  const color = avatarRing(name, look, ring);
  const style = {
    '--ring': color,
    background: color,
    width: size,
    height: size,
    fontSize: Math.max(10, Math.round(size * 0.34)),
  } as React.CSSProperties;

  if (bad) {
    return (
      <span className="av" style={style} aria-hidden="true">
        {avatarInitials(name)}
      </span>
    );
  }
  return (
    <Image
      className="av"
      style={style}
      src={`/org/${slug}.jpg`}
      alt={name}
      width={size}
      height={size}
      unoptimized
      onError={() => { FAILED_SLUGS.add(slug); setFailedSlug(slug); }}
    />
  );
}
