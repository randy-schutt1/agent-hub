'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { LOOKS, type Look } from '@/lib/looks';
import { modelLabel, type ModelSource, type ModelsReport, type PickProvider } from '@/lib/models';
import ModelPicker from './ModelPicker';
import AgentAvatar from './AgentAvatar';
import TeamView from './TeamView';
import BalanceView from './BalanceView';
import OrgChart from './OrgChart';

type Provider = 'claude' | 'codex' | 'gemini' | 'antigravity';
type Live = { state: string; title: string; last: string; ask?: string; ageSec: number; canMessage: boolean; model: string | null } | null;
type AsgRun = { id: string; kind: 'message' | 'summon'; agent: Provider; status: 'running' | 'done' | 'failed'; result?: string; model: string | null; modelSource: ModelSource | null; ranModel: string | null; startedAt: string; routine?: boolean };
type Routine = { id: string; name: string; kind?: string; providers: Provider[]; paused?: boolean; inline?: boolean; model?: string | null; schedule: string; nextRun: string | null; lastSuccess: string | null; reportRunId: string | null;
  last: { id: string; status: string; provider: Provider; outcome: string | null; counts: Record<string, number> | null; summary?: string | null; note: string | null } | null };
type Asg = { id: string; buildingId: string; buildingName: string; town: string; provider: Provider; origin: string; agentId?: string; live: Live; run: AsgRun | null; routine: Routine | null; routines?: Routine[] };
type RAgent = { id: string; name: string; provider: Provider; persona: string; specialty?: string; role?: string; reportsTo?: string; look: Look; models?: Partial<Record<PickProvider, string>>; assignments: Asg[] };
type Free = { id: string; name: string; role: string; kind: Provider; title: string; state: string; ageSec: number; buildingName: string; town: string };
type Bld = { id: string; name: string; town: string; district?: string; hasFolder: boolean };
type Data = { agents: RAgent[]; freelancers: Free[]; buildings: Bld[]; providers: Provider[] };

const CLI: Record<Provider, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity' };
const H = { 'content-type': 'application/json', 'x-agent-hub': '1' };
async function post(url: string, body: unknown) {
  const r = await fetch(url, { method: 'POST', headers: H, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
const ago = (s: number) => s < 90 ? 'now' : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
// the latest run decides first: a failed run stays Failed until a newer one starts
const asgState = (s: Asg) => s.run?.status === 'running' ? 'working' : s.run?.status === 'failed' ? 'error' : s.live ? s.live.state : 'working';

const worst = (a: RAgent) => a.assignments.some(s => ['waiting', 'error'].includes(asgState(s))) ? 'waiting' : a.assignments.some(s => asgState(s) === 'working') ? 'working' : 'idle';

export default function RosterBook({ focus, onClose, onGoAgent, onGoBuilding, onChanged }: {
  focus?: string | null; onClose(): void; onGoAgent(agentId: string): void; onGoBuilding(buildingId: string): void; onChanged(): void;
}) {
  const [data, setData] = useState<Data | null>(null);
  // focus: an agent id, 'new', 'balance', 'org', or 'team:<id>' (open the Team tab on that agent)
  const [sel, setSel] = useState<string | null>(focus?.startsWith('team:') ? focus.slice(5) : focus === 'new' || focus === 'balance' || focus === 'org' ? null : focus ?? null);
  const [mode, setMode] = useState<'view' | 'new' | 'edit' | 'assign' | 'retire'>(focus === 'new' ? 'new' : 'view');
  const [tab, setTab] = useState<'agents' | 'team' | 'balance' | 'org'>(
    focus?.startsWith('team:') ? 'team' : focus === 'balance' ? 'balance' : focus === 'org' ? 'org' : 'agents',
  );
  const [err, setErr] = useState('');
  const [msgFor, setMsgFor] = useState<string | null>(null);
  const [models, setModels] = useState<ModelsReport | null>(null);
  useEffect(() => { fetch('/api/models', { cache: 'no-store' }).then(r => r.json()).then(setModels).catch(() => { /* pickers show “Loading” */ }); }, []);

  const load = useCallback(() => fetch('/api/roster', { cache: 'no-store' }).then(r => r.json()).then((d: Data) => setData(d)).catch(() => { /* next tick */ }), []);
  useEffect(() => {
    let dead = false;
    const tick = () => fetch('/api/roster', { cache: 'no-store' }).then(r => r.json()).then((d: Data) => { if (!dead) setData(d); }).catch(() => { /* next tick */ });
    tick(); const t = setInterval(tick, 4000);
    return () => { dead = true; clearInterval(t); };
  }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);

  const agent = data?.agents.find(a => a.id === sel) ?? data?.agents[0] ?? null;
  const act = async (body: unknown, url = '/api/roster') => {
    setErr('');
    try { const j = await post(url, body); await load(); onChanged(); return j; } catch (e) { setErr((e as Error).message); return null; }
  };

  const totalRoutines = useMemo(
    () => (data?.agents ?? []).reduce((n, a) => n + a.assignments.reduce((m, s) => m + (s.routines ? s.routines.length : s.routine ? 1 : 0), 0), 0),
    [data],
  );

  return (
    <div id="roster" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="book">
        <header className="rb-hd">
          <div className="rb-brand">
            <h1>Agent Hub</h1>
            <span className="rb-sub">
              {data ? `${data.agents.length} agent${data.agents.length === 1 ? '' : 's'} · ${totalRoutines} routine${totalRoutines === 1 ? '' : 's'}` : 'Roster'}
            </span>
          </div>
          <div className="seg rb-nav" role="tablist" aria-label="Roster sections">
            <button role="tab" aria-selected={tab === 'agents'} className={tab === 'agents' ? 'on' : ''} onClick={() => { setTab('agents'); setErr(''); }}>Agents</button>
            <button role="tab" aria-selected={tab === 'team'} className={tab === 'team' ? 'on' : ''} onClick={() => { setTab('team'); setErr(''); }}>Team</button>
            <button role="tab" aria-selected={tab === 'balance'} className={tab === 'balance' ? 'on' : ''} onClick={() => { setTab('balance'); setErr(''); }}>Balance</button>
            <button role="tab" aria-selected={tab === 'org'} className={tab === 'org' ? 'on' : ''} onClick={() => { setTab('org'); setErr(''); }}>Org</button>
          </div>
          <button className="close" aria-label="Close" title="Close (Esc)" onClick={onClose}>✕</button>
        </header>
        <div className="rb-body">
        {tab === 'org' ? (
          <OrgChart
            embedded
            rosterAgents={data?.agents ?? []}
            onClose={onClose}
            onGoDesk={onGoAgent}
            onSelectAgent={id => { setSel(id); setMode('view'); setTab('agents'); setErr(''); }}
            onOpenBalance={() => { setTab('balance'); setErr(''); }}
          />
        ) : tab === 'team' ? (
          <>{err && <div className="err teamerr">{err}</div>}<TeamView focus={sel} onGoAgent={onGoAgent} onError={setErr} /></>
        ) : tab === 'balance' ? (
          <>{err && <div className="err teamerr">{err}</div>}<BalanceView agents={data?.agents ?? []} models={models} onAct={act} onSelectAgent={id => { setSel(id); setMode('view'); setTab('agents'); setErr(''); }} /></>
        ) : (<>
        <div className="side">
          <h2>Roster <button className="btn" onClick={() => { setMode('new'); setErr(''); }}>+ New</button></h2>
          {data?.agents.map(a => (
            <div key={a.id} className={'ag' + (agent?.id === a.id && mode !== 'new' ? ' sel' : '')} onClick={() => { setSel(a.id); setMode('view'); setErr(''); }}>
              <AgentAvatar name={a.name} look={a.look} size={34} />
              <div>{a.name} <span className={'dot ' + worst(a)} /><small>{a.specialty ? `${a.specialty} · ` : ''}{a.assignments.length} project{a.assignments.length === 1 ? '' : 's'} · {CLI[a.provider]}</small></div>
            </div>
          ))}
          {data && !data.agents.length && <p className="empty">No named agents yet. Create one, or adopt a freelancer below.</p>}
          <Freelancers data={data} onAdopt={async (sessionAgentId, agentId, newName) => {
            let id = agentId;
            if (!id) { const j = await act({ op: 'create', name: newName, provider: data?.freelancers.find(f => f.id === sessionAgentId)?.kind }); if (!j) return; id = j.agent.id; }
            const ok = await act({ op: 'adopt', agentId: id, sessionAgentId });
            if (ok) { setSel(id); setMode('view'); }
          }} />
        </div>
        <div className="main">
          {err && <div className="err">{err}</div>}
          {mode === 'new' && <AgentForm providers={data?.providers ?? []} agents={data?.agents ?? []} models={models} onCancel={() => setMode('view')} onSave={async v => { const j = await act({ op: 'create', ...v }); if (j) { setSel(j.agent.id); setMode('view'); } }} />}
          {mode !== 'new' && !agent && <p className="empty big">Create your first named agent with “+ New”.</p>}
          {mode !== 'new' && agent && (
            <>
              {mode === 'edit'
                ? <AgentForm providers={data?.providers ?? []} agents={data?.agents ?? []} models={models} initial={agent} onCancel={() => setMode('view')} onSave={async v => { if (await act({ op: 'update', agentId: agent.id, ...v })) setMode('view'); }} />
                : (
                  <div className="hero">
                    <AgentAvatar name={agent.name} look={agent.look} size={56} />
                    <div><b>{agent.name}</b>{agent.role && <p className="role">{agent.role}{agent.reportsTo ? ` · reports to ${data?.agents.find(x => x.id === agent.reportsTo)?.name ?? '?'}` : ''}</p>}<p>{agent.persona || <i>No persona yet.</i>}</p><p className="row">{agent.specialty && <span className="spec">{agent.specialty}</span>} <span className="cli">Default: {CLI[agent.provider]}</span></p></div>
                  </div>
                )}
              <h2>Assignments <button className="btn" onClick={() => setMode(mode === 'assign' ? 'view' : 'assign')}>+ Assign</button></h2>
              {mode === 'assign' && <AssignForm agent={agent} data={data!} models={models} onCancel={() => setMode('view')} onAssign={async (buildingId, provider, task, model) => {
                if (await act({ op: 'assign', agentId: agent.id, buildingId, provider, task, model: model || undefined })) setMode('view');
              }} />}
              {agent.assignments.length ? (
                <table><tbody>
                  <tr><th>Project</th><th>Platform · Model</th><th>Status</th><th /></tr>
                  {agent.assignments.map(s => (
                    <Row key={s.id} s={s} models={models} agentModels={agent.models} agentDefault={agent.models?.[s.provider as PickProvider]} open={msgFor === s.id} onToggle={() => setMsgFor(msgFor === s.id ? null : s.id)}
                      onSend={async (text, model) => { if (s.agentId && await act({ agentId: s.agentId, text, model: model || undefined }, '/api/message')) setMsgFor(null); }}
                      onRetry={async model => !!(s.run && await act({ runId: s.run.id, model: model || undefined }, '/api/retry'))}
                      onRunRoutine={async (provider, model) => !!(s.routine && await act({ op: 'run', id: s.routine.id, provider, model: model || undefined }, '/api/routines'))}
                      onGo={() => (s.agentId && s.live ? onGoAgent(s.agentId) : onGoBuilding(s.buildingId))}
                      onEnd={() => act({ op: 'end', agentId: agent.id, assignmentId: s.id })} />
                  ))}
                </tbody></table>
              ) : <p className="empty">No assignments yet. “+ Assign” starts {agent.name} in a project with their persona.</p>}
              {mode !== 'edit' && (
                <div className="row">
                  <button className="btn o" onClick={() => setMode('edit')}>Edit</button>
                  <button className="btn o" onClick={() => act({ op: 'update', agentId: agent.id, look: LOOKS[(LOOKS.findIndex(l => l.join() === agent.look.join()) + 1) % LOOKS.length] })}>Change look</button>
                  {mode === 'retire'
                    ? <span className="confirm">Retire {agent.name}? Their sessions keep running as freelancers. <button className="btn" onClick={async () => { if (await act({ op: 'retire', agentId: agent.id })) { setSel(null); setMode('view'); } }}>Retire</button> <button className="btn o" onClick={() => setMode('view')}>Keep</button></span>
                    : <button className="btn o" onClick={() => setMode('retire')}>Retire</button>}
                </div>
              )}
            </>
          )}
        </div>
        </>)}
        </div>
      </div>
    </div>
  );
}

function Row({ s, models, agentModels, agentDefault, open, onToggle, onSend, onRetry, onRunRoutine, onGo, onEnd }: { s: Asg; models: ModelsReport | null; agentModels?: Partial<Record<PickProvider, string>>; agentDefault?: string; open: boolean; onToggle(): void; onSend(t: string, model: string): void; onRetry(model: string): Promise<boolean>; onRunRoutine(provider: Provider, model: string): Promise<boolean>; onGo(): void; onEnd(): void }) {
  const [text, setText] = useState('');
  const [model, setModel] = useState('');
  const [retrying, setRetrying] = useState(false);
  const [running, setRunning] = useState(false);
  const rt = s.routine;
  const [rtCli, setRtCli] = useState<Provider>(rt?.providers[0] ?? s.provider);
  const lastCounts = rt?.last?.summary ? rt.last.summary : rt?.last?.counts && 'added' in rt.last.counts ? `${rt.last.counts.added} added, ${rt.last.counts.skipped} skipped, ${rt.last.counts.held} held` : rt?.last?.status === 'running' ? 'running now' : rt?.last?.outcome === 'failed' ? 'last run failed' : '';
  const [reading, setReading] = useState<string | null>(null);
  const st = asgState(s);
  const failed = s.run?.status === 'failed';
  const status = failed ? `Failed: ${s.run!.result || 'no error message'}`
    : s.run?.status === 'running' ? (s.run.routine ? `Running ${rt?.name ?? 'routine'}…` : s.run.kind === 'message' ? 'Working on your message…' : 'Starting…')
    : s.live ? (s.live.ask && (st === 'waiting' || st === 'error') ? s.live.ask : s.live.title) : 'Starting…';
  const canMsg = !!s.agentId && !!s.live && s.live.canMessage;
  const read = async () => {
    if (reading !== null) return setReading(null);
    if (failed || !s.agentId) return setReading(s.run?.result || 'Nothing yet.');
    setReading('…');
    const r = await fetch(`/api/reply?agentId=${encodeURIComponent(s.agentId)}`, { headers: H, cache: 'no-store' }).then(x => x.json()).catch(() => ({}));
    setReading(r.text || s.run?.result || r.error || 'Nothing yet.');
  };
  return (
    <>
      <tr>
        <td>{s.buildingName}<small>{s.town}{s.origin === 'adopted' ? ' · adopted' : ''}</small></td>
        <td><span className="cli">{CLI[s.run?.routine ? s.run.agent : s.provider]}</span><small>{modelLabel(s.run, s.live?.model)}{s.run?.modelSource && s.run.modelSource !== 'run' && s.run.status === 'done' ? ` · ${s.run.modelSource === 'agent' ? 'agent default' : s.run.modelSource === 'hub' ? 'Hub default' : 'CLI default'}` : ''}</small></td>
        <td className={failed ? 'failed' : ''}><span className={'dot ' + st} /> {status} {s.live && <small className="age">{ago(s.live.ageSec)}</small>}
          {rt && <small className="rt">{rt.name} · {rt.schedule}{rt.nextRun ? ` · next ${rt.nextRun}` : ''}{lastCounts ? ` · last: ${lastCounts}` : ''}</small>}</td>
        <td className="acts">
          <button disabled={!s.live && !s.run} onClick={read}>{reading !== null ? 'Close' : failed ? 'Error' : 'Read'}</button>
          {failed && <button onClick={() => { setRetrying(!retrying); setModel(''); }}>{retrying ? 'Cancel' : 'Retry'}</button>}
          {rt && <button disabled={!rt.reportRunId} title={rt.reportRunId ? 'Latest report' : 'No report yet'} onClick={() => window.open(`/api/routines?report=${rt.reportRunId}`, '_blank')}>Report</button>}
          {rt && <button onClick={() => { setRunning(!running); setModel(''); }}>{running ? 'Cancel' : 'Run now'}</button>}
          <button disabled={!canMsg} title={canMsg ? '' : s.live ? 'Reply in the Antigravity app' : 'Waiting for the session to start'} onClick={() => { setModel(''); onToggle(); }}>Message</button>
          <button onClick={onGo}>Go</button>
          <button onClick={onEnd}>End</button>
        </td>
      </tr>
      {reading !== null && <tr className="reader"><td colSpan={4}><pre>{reading}</pre></td></tr>}
      {retrying && failed && (
        <tr className="msg"><td colSpan={4}><div className="line">
          <span className="lbl">Retry the {s.run!.kind === 'summon' ? 'assignment' : 'message'} with</span>
          <ModelPicker provider={s.run!.agent ?? s.provider} value={model} onChange={setModel} models={models} agentDefault={agentModels?.[(s.run!.agent ?? s.provider) as PickProvider]} />
          <button className="btn" onClick={async () => { if (await onRetry(model)) setRetrying(false); }}>Retry</button>
        </div></td></tr>
      )}
      {running && rt && (
        <tr className="msg"><td colSpan={4}><div className="line">
          <span className="lbl">Run {rt.name} on</span>
          <select value={rtCli} onChange={e => { setRtCli(e.target.value as Provider); setModel(''); }}>{(rt.inline ? rt.providers : rt.providers.filter(p => p !== 'antigravity')).map(p => <option key={p} value={p}>{CLI[p]}</option>)}</select>
          <ModelPicker provider={rtCli} value={model} onChange={setModel} models={models} agentDefault={agentModels?.[rtCli as PickProvider]} />
          <button className="btn" onClick={async () => { if (await onRunRoutine(rtCli, model)) setRunning(false); }}>Run</button>
        </div></td></tr>
      )}
      {open && (
        <tr className="msg"><td colSpan={4}><div className="line">
          <input autoFocus value={text} onChange={e => setText(e.target.value)} placeholder={`Message ${s.buildingName}…`}
            onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter' && text.trim()) onSend(text.trim(), model); }} />
          <ModelPicker provider={s.provider} value={model} onChange={setModel} models={models} agentDefault={agentDefault} />
          <button className="btn" disabled={!text.trim()} onClick={() => onSend(text.trim(), model)}>Send</button>
        </div></td></tr>
      )}
    </>
  );
}

function AgentForm({ providers, agents, models, initial, onSave, onCancel }: { providers: Provider[]; agents: RAgent[]; models: ModelsReport | null; initial?: RAgent; onSave(v: { name: string; specialty: string; role: string; reportsTo: string; provider: Provider; persona: string; look: Look; models: Record<PickProvider, string> }): void; onCancel(): void }) {
  const [role, setRole] = useState(initial?.role ?? '');
  const [reportsTo, setReportsTo] = useState(initial?.reportsTo ?? '');
  const [defaults, setDefaults] = useState<Record<PickProvider, string>>({ claude: initial?.models?.claude ?? '', codex: initial?.models?.codex ?? '', gemini: initial?.models?.gemini ?? '', antigravity: initial?.models?.antigravity ?? '' });
  const [name, setName] = useState(initial?.name ?? '');
  const [specialty, setSpecialty] = useState(initial?.specialty ?? '');
  const [provider, setProvider] = useState<Provider>(initial?.provider ?? 'claude');
  const [persona, setPersona] = useState(initial?.persona ?? '');
  const [look, setLook] = useState<Look>(() => initial?.look ?? LOOKS[Math.floor(Math.random() * LOOKS.length)]);
  return (
    <div className="form" onKeyDown={e => e.stopPropagation()}>
      <div className="hero">
        <AgentAvatar name={name || 'New Agent'} look={look} size={56} />
        <div className="fields">
          <label>Name<input autoFocus value={name} maxLength={24} onChange={e => setName(e.target.value)} placeholder="e.g. Quinn" /></label>
          <label>Specialty<input value={specialty} maxLength={24} onChange={e => setSpecialty(e.target.value)} placeholder="e.g. Frontend, Marketing, Research" /></label>
          <label>Role<input value={role} maxLength={200} onChange={e => setRole(e.target.value)} placeholder="e.g. Job curator: chooses what Zayd applies to" /></label>
          <label>Reports to<select value={reportsTo} onChange={e => setReportsTo(e.target.value)}><option value="">You</option>{agents.filter(a => a.id !== initial?.id).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <label>Default CLI<select value={provider} onChange={e => setProvider(e.target.value as Provider)}>{providers.map(p => <option key={p} value={p}>{CLI[p]}</option>)}</select></label>
          <button className="btn o" onClick={() => setLook(LOOKS[(LOOKS.indexOf(look) + 1) % LOOKS.length])}>Change look</button>
        </div>
      </div>
      <label>Persona <small>(sent as the first prompt of every new assignment)</small>
        <textarea value={persona} maxLength={600} rows={3} onChange={e => setPersona(e.target.value)} placeholder="e.g. Careful engineer. Tests first, small PRs, explains trade-offs." /></label>
      <div className="defaults"><b>Default models</b> <small>(used when a run doesn’t pick one; a run’s own choice never changes these)</small>
        {(['claude', 'codex', 'antigravity', 'gemini'] as PickProvider[]).map(p => (
          <label key={p} className="dm">{CLI[p]} <ModelPicker provider={p} value={defaults[p]} onChange={v => setDefaults(d => ({ ...d, [p]: v }))} models={models} forDefault /></label>
        ))}
      </div>
      <div className="row"><button className="btn" disabled={!name.trim()} onClick={() => onSave({ name: name.trim(), specialty: specialty.trim(), role: role.trim(), reportsTo, provider, persona, look, models: defaults })}>{initial ? 'Save' : 'Create'}</button><button className="btn o" onClick={onCancel}>Cancel</button></div>
    </div>
  );
}

function AssignForm({ agent, data, models, onAssign, onCancel }: { agent: RAgent; data: Data; models: ModelsReport | null; onAssign(buildingId: string, provider: Provider, task: string, model: string): void; onCancel(): void }) {
  const [model, setModel] = useState('');
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<string | null>(null);
  const [provider, setProvider] = useState<Provider>(agent.provider);
  const [task, setTask] = useState('');
  const list = useMemo(() => {
    const taken = new Set(agent.assignments.map(s => s.buildingId));
    const w = q.toLowerCase().split(/\s+/).filter(Boolean);
    return data.buildings.filter(b => b.hasFolder && !taken.has(b.id) && w.every(x => `${b.name} ${b.town} ${b.district ?? ''}`.toLowerCase().includes(x))).slice(0, 8);
  }, [q, data.buildings, agent.assignments]);
  return (
    <div className="form assign" onKeyDown={e => e.stopPropagation()}>
      <input autoFocus value={q} onChange={e => { setQ(e.target.value); setPick(null); }} placeholder="Which project? e.g. hifdh, brightwave…" />
      <ul>{list.map(b => <li key={b.id} className={pick === b.id ? 'sel' : ''} onClick={() => setPick(b.id)}>{b.name}<small>{b.town}{b.district ? ` · ${b.district}` : ''}</small></li>)}</ul>
      <div className="row">
        <label>CLI <select value={provider} onChange={e => { setProvider(e.target.value as Provider); setModel(''); }}>{data.providers.map(p => <option key={p} value={p}>{CLI[p]}</option>)}</select></label>
        <label>Model <ModelPicker provider={provider} value={model} onChange={setModel} models={models} agentDefault={agent.models?.[provider as PickProvider]} /></label>
      </div>
      <label>First task <small>(optional — otherwise {agent.name} introduces themself and waits)</small>
        <textarea rows={2} value={task} onChange={e => setTask(e.target.value)} /></label>
      <div className="row"><button className="btn" disabled={!pick} onClick={() => pick && onAssign(pick, provider, task, model)}>Assign {agent.name}</button><button className="btn o" onClick={onCancel}>Cancel</button></div>
    </div>
  );
}

function Freelancers({ data, onAdopt }: { data: Data | null; onAdopt(sessionAgentId: string, agentId: string | null, newName: string): void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [target, setTarget] = useState('');
  if (!data?.freelancers.length) return null;
  return (
    <div className="free">
      <b>FREELANCERS</b>
      {data.freelancers.slice(0, 12).map(f => (
        <div key={f.id} className="fl">
          <div>{f.name} · {CLI[f.kind]}<small>{f.buildingName} — {f.title}</small></div>
          {open === f.id ? (
            <div className="row">
              <select value={target} onChange={e => setTarget(e.target.value)}>
                <option value="">New agent “{f.name}”</option>
                {data.agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              <button className="btn" onClick={() => { onAdopt(f.id, target || null, f.name.split(' ')[0]); setOpen(null); }}>Adopt</button>
            </div>
          ) : <button className="btn o" onClick={() => { setOpen(f.id); setTarget(''); }}>Adopt</button>}
        </div>
      ))}
    </div>
  );
}
