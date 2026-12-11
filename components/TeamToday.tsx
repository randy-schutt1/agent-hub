'use client';
import { useEffect, useState } from 'react';
import { Person } from './Person';
import { etDate, loadTeam, post, taskMark, time, type TeamData } from './team-types';

// Talking to a team lead (Rashid): today's numbers, the plan's chain, what needs you, and a box to
// ask him something (his reply may hand out work). Mockup: docs/mockups/career-team-mockup.html, screen 3 A.
export default function TeamToday({ leadId, onClose, onMore, onRoster }: { leadId: string; onClose(): void; onMore(): void; onRoster(): void }) {
  const [d, setD] = useState<TeamData | null>(null);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    let dead = false;
    const tick = () => loadTeam().then(x => { if (!dead) setD(x); }).catch(() => { /* next tick */ });
    tick(); const t = setInterval(tick, 5000);
    return () => { dead = true; clearInterval(t); };
  }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);

  const me = d?.members.find(m => m.id === leadId);
  const planRoutine = me?.routines.find(r => r.kind === 'orchestrator-plan');
  const send = async () => {
    if (!me?.sessionAgentId || !text.trim()) return;
    try { await post('/api/message', { agentId: me.sessionAgentId, text: text.trim() }); setText(''); setNote(`${me.name} is on it. Anything he hands out shows up here.`); }
    catch (e) { setNote((e as Error).message); }
  };
  const planAgain = async () => {
    if (!planRoutine) return;
    try { await post('/api/routines', { op: 'run', id: planRoutine.id }); setNote('Planning again…'); } catch (e) { setNote((e as Error).message); }
  };
  const needs = d?.shortlist.filter(i => i.state === 'needs-you') ?? [];
  const failed = d?.shortlist.filter(i => i.state === 'failed' && etDate(i.updatedAt) === d.today) ?? [];
  const sent = d?.shortlist.filter(i => i.state === 'submitted' && etDate(i.updatedAt) === d.today) ?? [];
  const drafts = d?.inbox.filter(e => /draft/i.test(e.summary) && e.status === 'done') ?? [];
  const fails = d?.inbox.filter(e => e.status === 'failed') ?? [];

  return (
    <div id="teamtoday" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="box" onKeyDown={e => e.stopPropagation()}>
        <div className="top">
          {me && <Person look={me.look} big />}
          <div><b>{me?.name ?? '…'}</b> <span className="sk">{me?.role.toUpperCase()}</span>
            <div>{d ? new Date(d.today + 'T12:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : ''}{d?.plan ? ` · plan ran ${time(d.plan.createdAt)}` : ' · no plan yet today'}</div></div>
        </div>
        {d && (
          <>
            <div className="tiles">
              <div className="tile"><div className="n">{d.tiles.found}</div><div className="t">found</div></div>
              <div className="tile"><div className="n">{d.tiles.applied}</div><div className="t">applied</div></div>
              <div className={'tile' + (d.tiles.needsYou ? ' y' : '')}><div className="n">{d.tiles.needsYou}</div><div className="t">need{d.tiles.needsYou === 1 ? 's' : ''} you</div></div>
              <div className="tile"><div className="n">{d.tiles.drafts}</div><div className="t">drafts</div></div>
            </div>
            {d.plan && <div className="chain">{d.plan.tasks.filter(t => t.state !== 'refused').map((t, i) => (
              <span key={t.i} className="step">{i > 0 && <i>→</i>}<span className={'st ' + t.state} title={t.reason || t.summary || t.state}>{t.agentName ?? t.agent} {taskMark(t.state)}</span></span>
            ))}</div>}
            <div className="items">
              {d.replies.map(i => <div key={'r' + i.applicationId}>✉ {i.company} · {i.title}: {i.signal} — {i.action} <em>{i.evidence.slice(0, 60)}</em></div>)}
              {needs.map(i => <div key={i.applicationId}>⚠ {i.company} · {i.title}: {i.note || 'needs you'} <em>open in JobPilot</em></div>)}
              {failed.map(i => <div key={i.applicationId}>✕ {i.company} · {i.title}: {i.note || 'failed'}</div>)}
              {fails.map((e, k) => <div key={'f' + k}>✕ {e.agentName}{e.routineName ? ` · ${e.routineName}` : ''}: {e.summary}</div>)}
              {sent.length > 0 && <div>✓ {sent.map(i => i.company).join(', ')} submitted</div>}
              {drafts.map((e, k) => <div key={'d' + k}>✎ {e.summary} <em>{e.agentName}</em></div>)}
              {!d.replies.length && !needs.length && !failed.length && !fails.length && !sent.length && !drafts.length && <div className="empty">Nothing yet today.</div>}
            </div>
          </>
        )}
        {note && <div className="note">{note}</div>}
        <div className="ask">
          <input autoFocus value={text} onChange={e => setText(e.target.value)} placeholder={`Ask ${me?.name ?? 'him'}… (e.g. have Basira look at Florida roles only)`} onKeyDown={e => { if (e.key === 'Enter') send(); }} />
          <button className="btn" disabled={!text.trim() || !me?.sessionAgentId} onClick={send}>Send</button>
          {planRoutine && <button className="btn o" onClick={planAgain}>Plan again</button>}
        </div>
        <div className="foot"><button onClick={onMore}>More…</button><button onClick={onRoster}>Team in roster</button><button onClick={onClose}>Esc ✕</button></div>
      </div>
    </div>
  );
}
