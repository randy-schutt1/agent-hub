'use client';
import { useEffect, useMemo, useState } from 'react';
import Image from 'next/image';
import { byPerson, DEPT_COLOR, DEPTS, deptName, PEOPLE, personByKey, shortModel, span, type OrgPerson, type OrgWork } from '@/lib/org';

// The Technology Director org chart: who is working (from Claude Code's subagent logs), where and on what.
// Design: docs/mockups/org-chart-mockup-2.html (round 2). Light/dark follows the Mac.

type Filter = 'active' | 'idle' | 'all';
const ago = (iso: string, now: number) => span((now - Date.parse(iso)) / 1000);

function Avatar({ p, size = 36 }: { p: OrgPerson; size?: number }) {
  const [bad, setBad] = useState(false);
  const style = { '--ring': DEPT_COLOR[p.dept], background: DEPT_COLOR[p.dept] } as React.CSSProperties;
  if (bad) return <span className="av" style={style}>{p.name.replace("'", '').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase()}</span>;
  return <Image className="av" style={style} src={`/org/${p.photo}.jpg`} alt={p.name} width={size} height={size} unoptimized onError={() => setBad(true)} />;
}

export default function OrgChart({ onClose, onGoDesk }: { onClose(): void; onGoDesk(agentId: string): void }) {
  const [work, setWork] = useState<OrgWork[] | null>(null);
  const [at, setAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [filter, setFilter] = useState<Filter>('active');
  const [sel, setSel] = useState<string | null>(null);

  useEffect(() => {
    let dead = false;
    const tick = () => fetch('/api/org', { cache: 'no-store' }).then(r => r.json()).then((d: { work: OrgWork[]; at: string }) => { if (!dead) { setWork(d.work); setAt(Date.parse(d.at)); } }).catch(() => { /* next tick */ });
    tick(); const t = setInterval(tick, 4000); const c = setInterval(() => setNow(Date.now()), 1000);
    return () => { dead = true; clearInterval(t); clearInterval(c); };
  }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);

  const by = useMemo(() => byPerson(work ?? []), [work]);
  const live = (k: string) => by.get(k)?.active ?? [];
  const last = (k: string) => by.get(k)?.recent[0];
  const nAct = PEOPLE.filter(p => live(p.key).length).length;
  const active = (work ?? []).filter(w => w.state === 'working').sort((a, b) => a.startedAt.localeCompare(b.startedAt));

  const card = (k: string, big = false) => {
    const p = personByKey(k)!, L = live(k), act = L.length > 0, l = last(k);
    const faded = (filter === 'active' && !act) || (filter === 'idle' && act);
    return (
      <button key={k} className={'card' + (big ? ' big' : '') + (sel === k ? ' sel' : '') + (faded ? ' faded' : '')} onClick={() => setSel(k)}>
        <Avatar p={p} />
        <div className="who">
          <div className="nm"><span className="n1">{p.name}</span>{act && <span className="pulse" />}<span className="pill">{p.model}</span></div>
          <div className="rl">{p.title}</div>
          {act ? <div className="st work">● {[...new Set(L.map(x => x.project))].join(' · ')}{L.length === 1 ? ` · ${ago(L[0].startedAt, now)}` : ''}</div>
            : <div className="st idle">{l ? `Last: ${ago(l.updatedAt, now)} ago` : 'No runs in 72 h'}</div>}
        </div>
      </button>
    );
  };
  const dept = (d: (typeof DEPTS)[number]) => {
    const a = d.people.filter(k => live(k).length).length + (d.id === 'eng' && live('sahil').length ? 1 : 0);
    return (
      <div key={d.id} className={`dept ${d.id}${d.id === 'grow' ? ' later' : ''}`}>
        <h3>{d.name}{a > 0 && <span className="c">· {a} active</span>}</h3>
        <div className="stack">
          {d.id === 'eng' && <div className="lead-row">{card('sahil', true)}</div>}
          {d.people.length ? d.people.map(k => card(k)) : <div className="empty">Until a product has users</div>}
        </div>
      </div>
    );
  };

  const workItem = (w: OrgWork) => {
    const p = personByKey(w.person)!;
    return (
      <button key={w.id} className="item" onClick={() => setSel(w.person)}>
        <div className="t"><Avatar p={p} size={26} />{p.name}<span className="rl">{p.title}</span></div>
        <div className="task">{w.task}</div>
        <div className="meta"><span>{ago(w.startedAt, now)}</span><span>sent by {w.sentBy}</span>{w.model && <span>{shortModel(w.model)}</span>}</div>
      </button>
    );
  };

  const side = () => {
    if (sel) {
      const p = personByKey(sel)!, L = live(sel), R = by.get(sel)?.recent ?? [];
      const model = shortModel((L[0] ?? R[0])?.model) || p.model;
      const desk = L.find(x => x.agentId);
      return (<>
        <button className="back" onClick={() => setSel(null)}>← {filter === 'active' ? 'Active work' : filter === 'idle' ? 'Idle' : 'Overview'}</button>
        <div className="hd"><Avatar p={p} size={64} /><div><b>{p.name}</b><div className="rl">{p.title}</div></div></div>
        {L.length ? L.map(x => (
          <div key={x.id} className="status work"><b>Working</b> in {x.project} · {ago(x.startedAt, now)}<br />{x.task}<br /><span className="m">Sent by {x.sentBy}</span></div>
        )) : <div className="status"><b>Idle</b>{R[0] ? ` · last run ${ago(R[0].updatedAt, now)} ago` : ''}</div>}
        <p>{p.job}</p>
        <div className="kv"><span>Model</span><span>{model}</span><span>Writes</span><span>{p.writes}</span><span>Department</span><span>{deptName(sel)}</span></div>
        <h2>Recent work</h2>
        {L.length + R.length ? (
          <table><thead><tr><th>When</th><th>Project</th><th>Task</th><th>Result</th></tr></thead><tbody>
            {L.map(x => <tr key={x.id}><td>now</td><td>{x.project}</td><td>{x.task}</td><td className="ok">running</td></tr>)}
            {R.slice(0, 8).map(x => <tr key={x.id}><td>{ago(x.updatedAt, now)}</td><td>{x.project}</td><td>{x.task}</td><td>{x.result ?? (x.state === 'stopped' ? 'stopped' : 'done')}</td></tr>)}
          </tbody></table>
        ) : <p className="none">No runs in 72 h</p>}
        {desk && <button className="go" onClick={() => onGoDesk(desk.agentId)}>Go to the desk</button>}
      </>);
    }
    if (filter === 'idle') {
      const idle = PEOPLE.filter(p => !live(p.key).length);
      return (<>
        <h2>Idle · {idle.length}</h2>
        {idle.map(p => { const l = last(p.key); return (
          <button key={p.key} className="item" onClick={() => setSel(p.key)}>
            <div className="t"><Avatar p={p} size={26} />{p.name}<span className="pill">{p.model}</span></div>
            <div className="meta">{l ? <><span>Last: {ago(l.updatedAt, now)} ago</span><span>{l.project}</span>{l.result && <span>{l.result}</span>}</> : <span>No runs in 72 h</span>}</div>
          </button>); })}
      </>);
    }
    const groups = new Map<string, OrgWork[]>();
    active.forEach(w => (groups.get(w.project) ?? groups.set(w.project, []).get(w.project)!).push(w));
    return (<>
      <h2>Active work · {active.length}{groups.size > 1 ? ` in ${groups.size} projects` : ''}</h2>
      {!work ? <p className="none">Reading Claude Code sessions…</p> : !active.length ? <p className="none">Nobody is working right now.</p>
        : [...groups].map(([proj, xs]) => <div key={proj}><div className="proj">{proj}</div>{xs.map(workItem)}</div>)}
    </>);
  };

  const row1 = DEPTS.filter(d => d.row === 1), row2 = DEPTS.filter(d => d.row === 2);
  return (
    <div id="org" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="app">
        <header>
          <div><h1>Technology Director</h1><div className="sub">{PEOPLE.length} people · {DEPTS.length} departments · Claude Code sessions on this Mac</div></div>
          <div className="seg">
            <button className={filter === 'active' ? 'on' : ''} onClick={() => { setFilter('active'); setSel(null); }}><span className="pulse" />Active now <span className="n ok">{nAct}</span></button>
            <button className={filter === 'idle' ? 'on' : ''} onClick={() => { setFilter('idle'); setSel(null); }}>Idle <span className="n">{PEOPLE.length - nAct}</span></button>
            <button className={filter === 'all' ? 'on' : ''} onClick={() => { setFilter('all'); setSel(null); }}>All <span className="n">{PEOPLE.length}</span></button>
          </div>
          <div className="upd">{at ? `Updated ${span((now - at) / 1000)} ago` : ''}</div>
          <button className="close" aria-label="Close" onClick={onClose}>✕</button>
        </header>
        <div className="body">
          <div className="chart"><div className="tree">
            <div className="root">{card('director', true)}</div>
            <div className="stem" /><div className="rail" style={{ margin: '0 9%' }} />
            <div className="depts">{row1.map(dept)}</div>
            <div className="tier2"><div className="stem" style={{ height: 22 }} /><div className="rail" style={{ margin: '0 26%' }} /><div className="depts">{row2.map(dept)}</div></div>
          </div></div>
          <aside className="side">{side()}</aside>
        </div>
      </div>
    </div>
  );
}
