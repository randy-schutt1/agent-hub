'use client';
import { Fragment, useMemo, useState } from 'react';
import type { Provider } from '@/lib/attribution';
import {
  ALL_PROVIDERS, CORE_PROVIDERS, PROVIDER_LABEL, PROVIDER_SHORT,
  addFallbackProvider, allowedProvidersFor, moveProvider, providerCounts, removeProvider, setPrimaryProvider,
} from '@/lib/balance';
import type { Look } from '@/lib/looks';
import { isModelId, type ModelsReport, type PickProvider } from '@/lib/models';
import ModelPicker from './ModelPicker';
import AgentAvatar from './AgentAvatar';

export type BalanceRoutine = {
  id: string; name: string; kind?: string; providers: Provider[]; paused?: boolean;
  inline?: boolean; model?: string | null; schedule: string;
};
export type BalanceAsg = {
  id: string; buildingId: string; buildingName: string; town: string; provider: Provider;
  routine: BalanceRoutine | null; routines?: BalanceRoutine[];
};
export type BalanceAgent = {
  id: string; name: string; provider: Provider; specialty?: string; role?: string; reportsTo?: string;
  look: Look; models?: Partial<Record<PickProvider, string>>; assignments: BalanceAsg[];
};

const asgRoutines = (s: BalanceAsg): BalanceRoutine[] =>
  s.routines ? s.routines : s.routine ? [s.routine] : [];

function InlineModel({ provider, value, models, agentDefault, forDefault, disabled, onCommit }: {
  provider: PickProvider; value: string; models: ModelsReport | null; agentDefault?: string; forDefault?: boolean; disabled?: boolean;
  onCommit(v: string): void;
}) {
  const [draft, setDraft] = useState(value);
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue) { setPrevValue(value); setDraft(value); }
  const listed = models?.[provider]?.models.some(m => m.id === draft) ?? false;
  const dirty = draft !== value;
  const handle = (v: string) => {
    setDraft(v);
    const isListed = v === '' || (models?.[provider]?.models.some(m => m.id === v) ?? false);
    if (isListed && v !== value) onCommit(v);
  };
  return (
    <span className="bal-mp">
      <ModelPicker
        provider={provider}
        value={draft}
        onChange={handle}
        models={models}
        agentDefault={agentDefault}
        forDefault={forDefault}
        compact
      />
      {dirty && !listed && (
        <button
          type="button"
          className="bal-sync"
          disabled={disabled || (!!draft && !isModelId(draft))}
          onClick={() => onCommit(draft)}
        >
          Save
        </button>
      )}
    </span>
  );
}

/**
 * Roster Book → Balance: see how agents, assignments and routines are split across Claude, Codex
 * and Antigravity (plus Gemini CLI), and reassign CLIs, fallback chains and models inline.
 */
export default function BalanceView({ agents, models, onAct, onSelectAgent }: {
  agents: BalanceAgent[];
  models: ModelsReport | null;
  onAct(body: unknown, url?: string): Promise<unknown>;
  onSelectAgent(agentId: string): void;
}) {
  const [cliFilter, setCliFilter] = useState<Provider | 'all'>('all');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState('');

  const allRoutines = useMemo(
    () => agents.flatMap(a => a.assignments.flatMap(asgRoutines)),
    [agents],
  );
  const counts = useMemo(() => providerCounts(agents, allRoutines), [agents, allRoutines]);
  const totalActiveRoutines = useMemo(
    () => ALL_PROVIDERS.reduce((sum, p) => sum + counts[p].routines, 0),
    [counts],
  );
  const geminiUsed = counts.gemini.routines + counts.gemini.pausedRoutines + counts.gemini.fallbacks + counts.gemini.assignments + counts.gemini.agents > 0;

  const projects = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of agents) for (const s of a.assignments) map.set(s.buildingId, s.buildingName);
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [agents]);
  const hasUnassigned = useMemo(() => agents.some(a => !a.assignments.length), [agents]);

  const filteredAgents = useMemo(() => {
    return agents.filter(a => {
      if (projectFilter === '__unassigned__') {
        if (a.assignments.length) return false;
      } else if (projectFilter !== 'all') {
        if (!a.assignments.some(s => s.buildingId === projectFilter)) return false;
      }
      if (cliFilter !== 'all') {
        const hitAgent = a.provider === cliFilter;
        const hitAsg = a.assignments.some(s => s.provider === cliFilter);
        const hitRt = a.assignments.some(s => asgRoutines(s).some(r => r.providers.includes(cliFilter)));
        if (!hitAgent && !hitAsg && !hitRt) return false;
      }
      return true;
    });
  }, [agents, projectFilter, cliFilter]);

  const save = async (key: string, label: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setSavedMsg('');
    try {
      const ok = await fn();
      if (ok) setSavedMsg(label);
    } finally {
      setBusy(null);
    }
  };

  const updateAgentProvider = (a: BalanceAgent, provider: Provider) =>
    save(`ag:${a.id}`, `${a.name} default → ${PROVIDER_SHORT[provider]}`, () =>
      onAct({ op: 'update', agentId: a.id, provider }, '/api/roster'),
    );

  const updateAgentModel = (a: BalanceAgent, provider: PickProvider, model: string) => {
    if (model && !isModelId(model)) return;
    return save(`agm:${a.id}:${provider}`, `${a.name} ${PROVIDER_SHORT[provider]} model updated`, () =>
      onAct({ op: 'update', agentId: a.id, models: { [provider]: model } }, '/api/roster'),
    );
  };

  const updateAsgProvider = (a: BalanceAgent, s: BalanceAsg, provider: Provider) =>
    save(`asg:${s.id}`, `${a.name} (${s.buildingName}) → ${PROVIDER_SHORT[provider]}`, () =>
      onAct({ op: 'set-provider', agentId: a.id, assignmentId: s.id, provider }, '/api/roster'),
    );

  const updateRoutineProviders = (rt: BalanceRoutine, providers: Provider[]) =>
    save(`rt:${rt.id}`, `${rt.name} → ${providers.map(p => PROVIDER_SHORT[p]).join(' → ')}`, () =>
      onAct({ op: 'configure', id: rt.id, providers }, '/api/routines'),
    );

  const updateRoutineModel = (rt: BalanceRoutine, model: string) => {
    if (model && !isModelId(model)) return;
    return save(`rtm:${rt.id}`, `${rt.name} model updated`, () =>
      onAct({ op: 'configure', id: rt.id, model }, '/api/routines'),
    );
  };

  const togglePause = (rt: BalanceRoutine) =>
    save(`rtp:${rt.id}`, `${rt.name} ${rt.paused ? 'resumed' : 'paused'}`, () =>
      onAct({ op: 'pause', id: rt.id, paused: !rt.paused }, '/api/routines'),
    );

  const syncAgentToDefault = (a: BalanceAgent) =>
    save(`sync:${a.id}`, `Synced ${a.name} to ${PROVIDER_SHORT[a.provider]}`, async () => {
      for (const s of a.assignments) {
        if (s.provider !== a.provider) {
          const ok = await onAct({ op: 'set-provider', agentId: a.id, assignmentId: s.id, provider: a.provider }, '/api/roster');
          if (!ok) return null;
        }
        for (const rt of asgRoutines(s)) {
          const inline = !!rt.inline;
          if (!allowedProvidersFor(inline).includes(a.provider)) continue;
          if (rt.providers[0] !== a.provider) {
            const next = setPrimaryProvider(rt.providers, a.provider, inline);
            const ok = await onAct({ op: 'configure', id: rt.id, providers: next }, '/api/routines');
            if (!ok) return null;
          }
        }
      }
      return true;
    });

  const needsSync = (a: BalanceAgent) =>
    a.assignments.some(s =>
      s.provider !== a.provider ||
      asgRoutines(s).some(rt => allowedProvidersFor(!!rt.inline).includes(a.provider) && rt.providers[0] !== a.provider),
    );

  return (
    <div className="balview">
      <div className="bal-top">
        <div className="bal-cards" role="group" aria-label="Provider load summary">
          {CORE_PROVIDERS.map(p => {
            const c = counts[p];
            const pct = totalActiveRoutines ? Math.round((c.routines / totalActiveRoutines) * 100) : 0;
            const active = cliFilter === p;
            return (
              <button
                key={p}
                type="button"
                className={`bal-card p-${p}${active ? ' on' : ''}`}
                aria-pressed={active}
                onClick={() => setCliFilter(active ? 'all' : p)}
              >
                <div className="bal-ch">
                  <span className="bal-cn">{PROVIDER_LABEL[p]}</span>
                  <span className="bal-pct">{pct}%</span>
                </div>
                <div className="bal-big">
                  <b>{c.routines}</b> <span>active routine{c.routines === 1 ? '' : 's'}</span>
                  {c.pausedRoutines > 0 && <small className="bal-pau">+{c.pausedRoutines} paused</small>}
                </div>
                <div className="bal-meter" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>
                <div className="bal-meta">
                  <span>{c.fallbacks} fallback{c.fallbacks === 1 ? '' : 's'}</span>
                  <span>{c.assignments} assigned</span>
                  <span>{c.agents} default</span>
                </div>
              </button>
            );
          })}
        </div>

        <div className="bal-bar">
          <div className="bal-filters">
            <label className="bal-flbl">
              Project
              <select value={projectFilter} onChange={e => setProjectFilter(e.target.value)}>
                <option value="all">All projects ({agents.length} agents)</option>
                {projects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                {hasUnassigned && <option value="__unassigned__">Unassigned</option>}
              </select>
            </label>
            {geminiUsed && (
              <button
                type="button"
                className={`bal-chip${cliFilter === 'gemini' ? ' on' : ''}`}
                aria-pressed={cliFilter === 'gemini'}
                onClick={() => setCliFilter(cliFilter === 'gemini' ? 'all' : 'gemini')}
              >
                Gemini CLI: {counts.gemini.routines}r · {counts.gemini.fallbacks}fb · {counts.gemini.agents}d
              </button>
            )}
            {cliFilter !== 'all' && (
              <button type="button" className="btn o" onClick={() => setCliFilter('all')}>
                Showing {PROVIDER_SHORT[cliFilter]} ✕
              </button>
            )}
          </div>
          <div className="bal-hint">
            {busy ? <span className="bal-st">Saving…</span>
              : savedMsg ? <span className="bal-st ok">Saved: {savedMsg}</span>
              : <span>Click a subscription card to filter. Non-inline routines (like JobPilot) can’t use Antigravity.</span>}
          </div>
        </div>
      </div>

      <div className="bal-wrap" tabIndex={0} role="region" aria-label="Agent and routine provider assignments">
        {!filteredAgents.length ? (
          <p className="empty big">No agents match this filter.</p>
        ) : (
          <table className="bal-tbl">
            <thead>
              <tr>
                <th>AGENT / WORK</th>
                <th>PRIMARY CLI</th>
                <th>FALLBACKS</th>
                <th>MODEL</th>
              </tr>
            </thead>
            <tbody>
              {filteredAgents.map(a => {
                const visibleAsgs = projectFilter === 'all' || projectFilter === '__unassigned__'
                  ? a.assignments
                  : a.assignments.filter(s => s.buildingId === projectFilter);
                const syncable = needsSync(a);
                const hasAnyRoutine = visibleAsgs.some(s => asgRoutines(s).length > 0);
                return (
                  <Fragment key={a.id}>
                    <tr className="bal-ag">
                      <th scope="row">
                        <div className="bal-who">
                          <AgentAvatar name={a.name} look={a.look} size={32} />
                          <div>
                            <button type="button" className="bal-name" onClick={() => onSelectAgent(a.id)} title="Open in Agents tab">
                              {a.name}
                            </button>
                            <small>
                              {a.specialty || (a.role ? a.role.split(':')[0] : '') || 'Roster agent'}
                              {!a.assignments.length && ' · Unassigned'}
                            </small>
                          </div>
                        </div>
                      </th>
                      <td>
                        <div className="bal-cell">
                          <select
                            aria-label={`${a.name} default CLI`}
                            disabled={busy !== null}
                            value={a.provider}
                            onChange={e => updateAgentProvider(a, e.target.value as Provider)}
                          >
                            {ALL_PROVIDERS.map(p => <option key={p} value={p}>{PROVIDER_LABEL[p]}</option>)}
                          </select>
                          {syncable && (
                            <button
                              type="button"
                              className="bal-sync"
                              disabled={busy !== null}
                              title={`Move ${a.name}’s assignments and eligible routines to ${PROVIDER_LABEL[a.provider]}`}
                              onClick={() => syncAgentToDefault(a)}
                            >
                              Sync
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="bal-mute">
                        {visibleAsgs.length === 1 && !hasAnyRoutine
                          ? <span>Chat: {visibleAsgs[0].buildingName}</span>
                          : <span>Agent default</span>}
                      </td>
                      <td>
                        <InlineModel
                          key={`ag-${a.id}-${a.provider}`}
                          provider={a.provider as PickProvider}
                          value={a.models?.[a.provider as PickProvider] ?? ''}
                          onCommit={v => updateAgentModel(a, a.provider as PickProvider, v)}
                          models={models}
                          disabled={busy !== null}
                          forDefault
                        />
                      </td>
                    </tr>

                    {visibleAsgs.map(s => {
                      const rts = asgRoutines(s);
                      return (
                        <Fragment key={s.id}>
                          <tr className="bal-sub bal-asg">
                            <th scope="row">
                              <span className="bal-indent">↳</span>
                              <b>{s.buildingName}</b>
                              <small className="bal-tag">chat session</small>
                            </th>
                            <td>
                              <select
                                aria-label={`${a.name} ${s.buildingName} CLI`}
                                disabled={busy !== null}
                                value={s.provider}
                                onChange={e => updateAsgProvider(a, s, e.target.value as Provider)}
                              >
                                {ALL_PROVIDERS.map(p => <option key={p} value={p}>{PROVIDER_LABEL[p]}</option>)}
                              </select>
                            </td>
                            <td className="bal-mute"><span>Prior sessions kept if you switch</span></td>
                            <td className="bal-mute">
                              <span>Uses {PROVIDER_SHORT[s.provider]} default</span>
                            </td>
                          </tr>

                          {rts.map(rt => {
                            const inline = !!rt.inline;
                            const allowed = allowedProvidersFor(inline);
                            const primary = rt.providers[0] ?? s.provider;
                            const fallbacks = rt.providers.slice(1);
                            const addable = allowed.filter(p => !rt.providers.includes(p));
                            const isAgy = primary === 'antigravity';
                            const modelVal = isAgy ? (rt.model ?? '') : (a.models?.[primary as PickProvider] ?? '');
                            return (
                              <tr key={rt.id} className={`bal-sub bal-rt${rt.paused ? ' paused' : ''}`}>
                                <th scope="row">
                                  <span className="bal-indent">↳</span>
                                  <span className="bal-rt-name">{rt.name}</span>
                                  <span
                                    className={`tog${rt.paused ? ' off' : ''}`}
                                    role="switch"
                                    tabIndex={0}
                                    aria-label={`${rt.name} active`}
                                    aria-checked={!rt.paused}
                                    title={rt.paused ? 'Paused (excluded from active load)' : 'Active'}
                                    onClick={() => busy === null && togglePause(rt)}
                                    onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && busy === null) { e.preventDefault(); togglePause(rt); } }}
                                  />
                                  {!inline && <small className="bal-cap" title="Needs file access — Antigravity runs search-only">no Agy</small>}
                                </th>
                                <td>
                                  <select
                                    aria-label={`${rt.name} primary CLI`}
                                    disabled={busy !== null}
                                    value={primary}
                                    onChange={e => updateRoutineProviders(rt, setPrimaryProvider(rt.providers, e.target.value as Provider, inline))}
                                  >
                                    {ALL_PROVIDERS.map(p => {
                                      const dis = !allowed.includes(p);
                                      return (
                                        <option key={p} value={p} disabled={dis}>
                                          {PROVIDER_LABEL[p]}{dis ? ' (inline only)' : ''}
                                        </option>
                                      );
                                    })}
                                  </select>
                                </td>
                                <td>
                                  <div className="bal-fbs">
                                    {fallbacks.map((fb, idx) => (
                                      <span key={fb} className={`bal-fb p-${fb}`}>
                                        <span className="bal-arr">→</span> {PROVIDER_SHORT[fb]}
                                        <button
                                          type="button"
                                          disabled={busy !== null}
                                          title={`Move ${PROVIDER_SHORT[fb]} earlier`}
                                          aria-label={`Move ${PROVIDER_SHORT[fb]} up in fallback order`}
                                          onClick={() => updateRoutineProviders(rt, moveProvider(rt.providers, idx + 1, -1))}
                                        >←</button>
                                        <button
                                          type="button"
                                          disabled={busy !== null}
                                          title={`Remove ${PROVIDER_SHORT[fb]} fallback`}
                                          aria-label={`Remove ${PROVIDER_SHORT[fb]} fallback`}
                                          onClick={() => updateRoutineProviders(rt, removeProvider(rt.providers, fb))}
                                        >×</button>
                                      </span>
                                    ))}
                                    {addable.length > 0 && (
                                      <select
                                        className="bal-addfb"
                                        aria-label={`Add fallback CLI for ${rt.name}`}
                                        disabled={busy !== null}
                                        value=""
                                        onChange={e => {
                                          if (e.target.value) updateRoutineProviders(rt, addFallbackProvider(rt.providers, e.target.value as Provider, inline));
                                        }}
                                      >
                                        <option value="">+ Fallback</option>
                                        {addable.map(p => <option key={p} value={p}>{PROVIDER_SHORT[p]}</option>)}
                                      </select>
                                    )}
                                  </div>
                                </td>
                                <td>
                                  <InlineModel
                                    key={`rt-${rt.id}-${primary}`}
                                    provider={primary as PickProvider}
                                    value={modelVal}
                                    onCommit={v => isAgy ? updateRoutineModel(rt, v) : updateAgentModel(a, primary as PickProvider, v)}
                                    models={models}
                                    agentDefault={isAgy ? a.models?.antigravity : undefined}
                                    disabled={busy !== null}
                                    forDefault={!isAgy}
                                  />
                                </td>
                              </tr>
                            );
                          })}
                        </Fragment>
                      );
                    })}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
