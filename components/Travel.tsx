'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Place, AgentRow } from './Game';

type Row = { key: string; kind: 'town' | 'place' | 'agent'; label: string; sub: string; badge?: string; go: () => void };

export default function Travel({ places, towns, agents, onClose, onPlace, onTown, onAgent }: {
  places: Place[]; towns: { id: string; name: string }[]; agents: AgentRow[];
  onClose(): void; onPlace(id: string): void; onTown(id: string): void; onAgent(id: string): void;
}) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);

  const rows = useMemo<Row[]>(() => {
    const all: Row[] = [
      ...agents.filter(a => a.state === 'waiting' || a.state === 'error').map(a => ({ key: 'n' + a.id, kind: 'agent' as const, label: `${a.name} needs you`, sub: `${a.place} · ${a.town} — ${a.title}`, badge: '!', go: () => onAgent(a.id) })),
      ...towns.map(t => ({ key: 't' + t.id, kind: 'town' as const, label: t.name, sub: 'Town plaza', go: () => onTown(t.id) })),
      ...places.map(p => ({ key: 'p' + p.id, kind: 'place' as const, label: p.name, sub: [p.town, p.district].filter(Boolean).join(' · ') + (p.agents ? ` · ${p.agents} agent${p.agents > 1 ? 's' : ''}` : ''), badge: p.needs ? String(p.needs) : undefined, go: () => onPlace(p.id) })),
      ...agents.map(a => ({ key: 'a' + a.id, kind: 'agent' as const, label: `${a.name} · ${a.role}`, sub: `${a.place} · ${a.town} — ${a.title}`, go: () => onAgent(a.id) })),
    ];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return all.slice(0, 40);
    return all.filter(r => { const h = (r.label + ' ' + r.sub).toLowerCase(); return words.every(w => h.includes(w)); }).slice(0, 40);
  }, [q, places, towns, agents, onAgent, onPlace, onTown]);

  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown') { e.preventDefault(); setSel(s => Math.min(rows.length - 1, s + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(s => Math.max(0, s - 1)); }
    else if (e.key === 'Enter') rows[sel]?.go();
  };

  return (
    <div id="travel" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="box">
        <div className="title">✈ TRAVEL <span>type a place, town or agent · Enter to go · Esc</span></div>
        <input ref={input} value={q} onChange={e => { setQ(e.target.value); setSel(0); }} onKeyDown={key} placeholder="e.g. hifdh, brightwave, quinn…" />
        <ul>
          {rows.map((r, i) => (
            <li key={r.key} className={i === sel ? 'sel' : ''} onMouseEnter={() => setSel(i)} onClick={r.go}>
              <span className={'k ' + r.kind}>{r.kind === 'town' ? '🏘' : r.kind === 'place' ? '🏠' : '🙂'}</span>
              <span className="l">{r.label}<small>{r.sub}</small></span>
              {r.badge && <span className="b">{r.badge}</span>}
            </li>
          ))}
          {!rows.length && <li className="none">Nothing matches “{q}”.</li>}
        </ul>
      </div>
    </div>
  );
}
