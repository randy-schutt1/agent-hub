'use client';
import { useCallback, useEffect, useState } from 'react';
import AgentAvatar from './AgentAvatar';
import { loadTeam, post, type Member, type TeamData } from './team-types';

// Roster Book → Team: the org chart of everyone who leads or reports to someone, and the selected
// agent's role, routines (with a pause switch) and, for the applier, today's applications.
// Mockup: docs/mockups/career-team-mockup.html, screen 2 A.

const STATE: Record<string, string> = { 'needs-you': 'NEEDS YOU', submitted: 'SUBMITTED', ready: 'FILLED, NOT SENT', failed: 'FAILED', dropped: 'DROPPED', open: 'ON THE LIST' };
const dotOf = (m: Member) => m.routines.some(r => r.last?.status === 'running') ? 'working' : m.routines.some(r => r.last?.outcome === 'failed') ? 'error' : m.routines.length && m.routines.every(r => r.paused) ? 'paused' : 'idle';

export default function TeamView({ focus, onGoAgent, onError }: { focus?: string | null; onGoAgent(agentKey: string): void; onError(m: string): void }) {
  const [d, setD] = useState<TeamData | null>(null);
  const [sel, setSel] = useState<string | null>(focus ?? null);
  const load = useCallback(() => loadTeam().then(setD).catch(() => { /* next tick */ }), []);
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);
  const act = async (body: unknown) => { try { await post('/api/routines', body); await load(); } catch (e) { onError((e as Error).message); } };

  if (!d) return <p className="empty">Loading…</p>;
  if (!d.members.length) return <p className="empty big">No team yet. Give an agent a lead under Edit → Reports to.</p>;
  const by = new Map(d.members.map(m => [m.id, m]));
  const kids = (id: string) => d.members.filter(m => m.reportsToId === id);
  const roots = d.members.filter(m => !m.reportsToId || !by.has(m.reportsToId));
  const cur = by.get(sel ?? '') ?? roots[0];

  const node = (m: Member) => (
    <div key={m.id} className={'node' + (m.id === cur.id ? ' sel' : '')} onClick={() => setSel(m.id)} title={m.role}>
      <span className={'dot ' + dotOf(m)} /><AgentAvatar name={m.name} look={m.look} size={40} /><b>{m.name}</b><span className="r">{m.role.split(':')[0]}</span>
    </div>
  );
  const branch = (m: Member): React.ReactNode => kids(m.id).length
    ? <div key={m.id} className="group">{node(m)}<div className="lvl">{kids(m.id).map(branch)}</div></div>
    : node(m);
  const apply = cur.routines.find(r => r.kind === 'jobpilot-apply');
  const cap = d.caps.find(c => c.id === apply?.id);

  return (
    <div className="teamview">
      <div className="tree">
        <h2>TEAM</h2>
        <div className="org">{roots.map(r => <div key={r.id} className="rootcol">{node(r)}<div className="lvl">{kids(r.id).map(branch)}</div></div>)}</div>
      </div>
      <div className="detail">
        <div className="hero"><AgentAvatar name={cur.name} look={cur.look} size={56} /><div><b>{cur.name}</b><p className="role">{cur.role || <i>No role yet.</i>}</p><p className="sk">Reports to {cur.reportsTo ?? 'you'}{cur.reports.length ? ` · Team: ${cur.reports.join(', ')}` : ''}</p></div></div>
        {cur.routines.length ? (
          <table><tbody>
            <tr><th>ROUTINE</th><th>WHEN</th><th>LAST</th><th>ON</th></tr>
            {cur.routines.map(r => (
              <tr key={r.id}>
                <td>{r.name}</td>
                <td>{r.schedule === 'Not scheduled' ? 'when Rashid asks' : r.schedule}</td>
                <td>{r.last ? (r.last.status === 'running' ? 'running now' : r.last.summary ?? r.last.outcome ?? r.last.status) : '—'}</td>
                <td><span className={'tog' + (r.paused ? ' off' : '')} role="switch" aria-checked={!r.paused} title={r.paused ? 'Paused: nothing starts it' : 'On'} onClick={() => act({ op: 'pause', id: r.id, paused: !r.paused })} /></td>
              </tr>
            ))}
          </tbody></table>
        ) : <p className="empty">No routines.</p>}
        {apply && (
          <>
            <table><tbody>
              <tr><th>TODAY</th><th /></tr>
              {d.shortlist.length ? d.shortlist.map(i => (
                <tr key={i.applicationId}><td>{i.company} · {i.title}{i.note && i.state !== 'submitted' ? <small>{i.note}</small> : null}</td><td><span className={'chip' + (i.state === 'needs-you' || i.state === 'failed' ? ' warn' : '')}>{STATE[i.state]}</span></td></tr>
              )) : <tr><td colSpan={2}>Nothing on the shortlist.</td></tr>}
            </tbody></table>
            {cap && <div className="sk">{cap.submit ? `SUBMITS TODAY ${cap.submittedToday} / ${cap.cap}` : 'SUBMITTING OFF (PREPARE ONLY)'}</div>}
          </>
        )}
        <div className="row">
          {cur.routines[0] && <button className="btn" disabled={cur.routines[0].paused} onClick={() => act({ op: 'run', id: cur.routines[0].id })}>Run now</button>}
          {cur.routines[0] && <button className="btn o" disabled={!cur.routines[0].reportRunId} onClick={() => window.open(`/api/routines?report=${cur.routines[0].reportRunId}`, '_blank')}>Report</button>}
          <button className="btn o" disabled={!cur.sessionAgentId} onClick={() => cur.sessionAgentId && onGoAgent(cur.sessionAgentId)}>Message</button>
        </div>
      </div>
    </div>
  );
}
