'use client';
import { useState } from 'react';
import { isModelId, isPickProvider, resolveModel, SOURCE_LABEL, type ModelsReport } from '@/lib/models';

const CUSTOM = '__custom__';

/**
 * Model for one run (or one agent default). '' means "use the default", shown with what that default
 * resolves to right now. Codex offers only its account list when that list is known; Claude and Gemini
 * offer models that ran on this Mac plus a custom id.
 */
export default function ModelPicker({ provider, value, onChange, models, agentDefault, forDefault, compact }: {
  provider: string; value: string; onChange(v: string): void; models: ModelsReport | null;
  /** the agent's own default for this CLI (unset for freelancers) */
  agentDefault?: string;
  /** editing an agent's default: "default" then means Agent Hub's */
  forDefault?: boolean;
  /** dense layout for tables: show source hint on hover rather than beneath every row */
  compact?: boolean;
}) {
  const report = isPickProvider(provider) ? models?.[provider] : undefined;
  const listed = report?.models.some(m => m.id === value) ?? false;
  const [customMode, setCustomMode] = useState(false);
  if (!isPickProvider(provider)) return <small className="mp-note">Model: CLI default</small>;
  if (!report) return <small className="mp-note">Loading models…</small>;
  const custom = customMode || (!!value && !listed);
  const d = resolveModel(undefined, forDefault ? undefined : agentDefault, report.hubDefault);
  const defLabel = compact
    ? `Default (${d.model || 'CLI'})`
    : `${forDefault ? 'Agent Hub default' : 'Default'}: ${d.model || 'CLI default'}${d.source !== 'cli' && !forDefault ? ` (${SOURCE_LABEL[d.source]})` : ''}`;
  const bad = custom && !!value && !isModelId(value);
  return (
    <span className="mp" title={compact ? report.source : undefined} onKeyDown={e => e.stopPropagation()}>
      <select aria-label={`${provider} model`} value={custom ? CUSTOM : value} onChange={e => {
        const v = e.target.value;
        if (v === CUSTOM) { setCustomMode(true); if (!compact) onChange(''); } else { setCustomMode(false); onChange(v); }
      }}>
        <option value="">{defLabel}</option>
        {report.models.map(m => <option key={m.id} value={m.id}>{compact ? (m.label || m.id) : (m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id)}{!compact && m.note ? ` — ${m.note}` : ''}</option>)}
        {!report.verified && <option value={CUSTOM}>Custom model id…</option>}
      </select>
      {custom && <input className={bad ? 'bad' : ''} value={value} onChange={e => onChange(e.target.value.trim())} placeholder="model id, e.g. claude-opus-5-5" />}
      {(bad || (!compact && (custom || !report.verified || report.error)) || (compact && report.error)) && (
        <small className="mp-note">{bad ? 'Not a valid model id.' : report.source}{report.error ? ` (${report.error})` : ''}</small>
      )}
    </span>
  );
}
