'use client';
import { useEffect, useMemo, useState } from 'react';
import { byPerson, DEPT_COLOR, DEPTS, deptName, PEOPLE, personByKey, shortModel, span, type OrgWork } from '@/lib/org';
import { buildProjectOrgs, type OrgRosterAgent, type ProjectDept, type ProjectMember, type ProjectOrg } from '@/lib/org-projects';
import { PROVIDER_SHORT } from '@/lib/balance';
import AgentAvatar from './AgentAvatar';

// Org Explorer: navigate the Technology Director org (App Development, live from Claude Code logs)
// AND every active project/category org (Haitian Dawah, JobPilot, Marketing & Growth, All Roster, etc.),
// even when agents overlap across categories. Light/dark follows the Mac.

type Filter = 'active' | 'idle' | 'all';
const ago = (iso: string, now: number) => span((now - Date.parse(iso)) / 1000);

export default function OrgChart({
  onClose,
  onGoDesk,
  onSelectAgent,
  onOpenBalance,
  rosterAgents = [],
  embedded = false,
}: {
  onClose(): void;
  onGoDesk(agentId: string): void;
  onSelectAgent?(agentId: string): void;
  onOpenBalance?(): void;
  rosterAgents?: OrgRosterAgent[];
  embedded?: boolean;
}) {
  const [work, setWork] = useState<OrgWork[] | null>(null);
  const [at, setAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [view, setView] = useState<string>('app-dev');
  const [filter, setFilter] = useState<Filter>('all');
  const [sel, setSel] = useState<string | null>(null);

  useEffect(() => {
    let dead = false;
    const tick = () => fetch('/api/org', { cache: 'no-store' }).then(r => r.json()).then((d: { work: OrgWork[]; at: string }) => { if (!dead) { setWork(d.work); setAt(Date.parse(d.at)); } }).catch(() => { /* next tick */ });
    tick(); const t = setInterval(tick, 4000); const c = setInterval(() => setNow(Date.now()), 1000);
    return () => { dead = true; clearInterval(t); clearInterval(c); };
  }, []);
  useEffect(() => {
    if (embedded) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [onClose, embedded]);

  const projectOrgs = useMemo(() => buildProjectOrgs(rosterAgents), [rosterAgents]);
  const activeProjectOrg: ProjectOrg | null = view === 'app-dev' ? null : (projectOrgs.find(p => p.id === view) ?? null);

  /* ---------- App Development (Technology Director) data ---------- */
  const by = useMemo(() => byPerson(work ?? []), [work]);
  const live = (k: string) => by.get(k)?.active ?? [];
  const last = (k: string) => by.get(k)?.recent[0];
  const nAppAct = PEOPLE.filter(p => live(p.key).length).length;
  const activeWork = (work ?? []).filter(w => w.state === 'working').sort((a, b) => a.startedAt.localeCompare(b.startedAt));

  const switchView = (next: string) => {
    setView(next);
    setSel(null);
  };

  /* ---------- App Development cards & sidebar ---------- */
  const appCard = (k: string, big = false) => {
    const p = personByKey(k)!, L = live(k), act = L.length > 0, l = last(k);
    const faded = (filter === 'active' && !act) || (filter === 'idle' && act);
    return (
      <button key={k} className={'card' + (big ? ' big' : '') + (sel === k ? ' sel' : '') + (faded ? ' faded' : '')} onClick={() => setSel(k)}>
        <AgentAvatar name={p.name} photo={p.photo} ring={DEPT_COLOR[p.dept]} size={36} />
        <div className="who">
          <div className="nm"><span className="n1">{p.name}</span>{act && <span className="pulse" />}<span className="pill">{p.model}</span></div>
          <div className="rl">{p.title}</div>
          {act ? <div className="st work">● {[...new Set(L.map(x => x.project))].join(' · ')}{L.length === 1 ? ` · ${ago(L[0].startedAt, now)}` : ''}</div>
            : <div className="st idle">{l ? `Last: ${ago(l.updatedAt, now)} ago` : 'No runs in 72 h'}</div>}
        </div>
      </button>
    );
  };
  const appDept = (d: (typeof DEPTS)[number]) => {
    const a = d.people.filter(k => live(k).length).length + (d.id === 'eng' && live('sahil').length ? 1 : 0);
    return (
      <div key={d.id} className={`dept ${d.id}${d.id === 'grow' ? ' later' : ''}`}>
        <h3>{d.name}{a > 0 && <span className="c">· {a} active</span>}</h3>
        <div className="stack">
          {d.id === 'eng' && <div className="lead-row">{appCard('sahil', true)}</div>}
          {d.people.length ? d.people.map(k => appCard(k)) : <div className="empty">Until a product has users</div>}
        </div>
      </div>
    );
  };
  const workItem = (w: OrgWork) => {
    const p = personByKey(w.person)!;
    return (
      <button key={w.id} className="item" onClick={() => setSel(w.person)}>
        <div className="t"><AgentAvatar name={p.name} photo={p.photo} ring={DEPT_COLOR[p.dept]} size={26} />{p.name}<span className="rl">{p.title}</span></div>
        <div className="task">{w.task}</div>
        <div className="meta"><span>{ago(w.startedAt, now)}</span><span>sent by {w.sentBy}</span>{w.model && <span>{shortModel(w.model)}</span>}</div>
      </button>
    );
  };

  const appSide = () => {
    if (sel) {
      const p = personByKey(sel);
      if (p) {
        const L = live(sel), R = by.get(sel)?.recent ?? [];
        const model = shortModel((L[0] ?? R[0])?.model) || p.model;
        const desk = L.find(x => x.agentId);
        return (<>
          <button className="back" onClick={() => setSel(null)}>← {filter === 'active' ? 'Active work' : filter === 'idle' ? 'Idle' : 'Overview'}</button>
          <div className="hd"><AgentAvatar name={p.name} photo={p.photo} ring={DEPT_COLOR[p.dept]} size={64} /><div><b>{p.name}</b><div className="rl">{p.title}</div></div></div>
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
    }
    if (filter === 'idle') {
      const idle = PEOPLE.filter(p => !live(p.key).length);
      return (<>
        <h2>Idle · {idle.length}</h2>
        {idle.map(p => { const l = last(p.key); return (
          <button key={p.key} className="item" onClick={() => setSel(p.key)}>
            <div className="t"><AgentAvatar name={p.name} photo={p.photo} ring={DEPT_COLOR[p.dept]} size={26} />{p.name}<span className="pill">{p.model}</span></div>
            <div className="meta">{l ? <><span>Last: {ago(l.updatedAt, now)} ago</span><span>{l.project}</span>{l.result && <span>{l.result}</span>}</> : <span>No runs in 72 h</span>}</div>
          </button>); })}
      </>);
    }
    const groups = new Map<string, OrgWork[]>();
    activeWork.forEach(w => (groups.get(w.project) ?? groups.set(w.project, []).get(w.project)!).push(w));
    return (<>
      <h2>Active work · {activeWork.length}{groups.size > 1 ? ` in ${groups.size} projects` : ''}</h2>
      {!work ? <p className="none">Reading Claude Code sessions…</p> : !activeWork.length ? <p className="none">Nobody is working right now.</p>
        : [...groups].map(([proj, xs]) => <div key={proj}><div className="proj">{proj}</div>{xs.map(workItem)}</div>)}
    </>);
  };

  /* ---------- Project / Category org cards & sidebar ---------- */
  const projCard = (m: ProjectMember, big = false) => {
    const a = m.agent;
    const faded = (filter === 'active' && !m.working) || (filter === 'idle' && m.working);
    const title = a.specialty || (a.role ? a.role.split(':')[0] : 'Roster agent');
    return (
      <button key={a.id} className={'card' + (big ? ' big' : '') + (sel === a.id ? ' sel' : '') + (faded ? ' faded' : '')} onClick={() => setSel(a.id)}>
        <AgentAvatar name={a.name} look={a.look} ring={m.deptColor} size={36} />
        <div className="who">
          <div className="nm"><span className="n1">{a.name}</span>{m.working && <span className="pulse" />}<span className="pill">{PROVIDER_SHORT[m.primaryCli]}</span></div>
          <div className="rl">{title}</div>
          <div className={'st ' + (m.working ? 'work' : m.hasError ? 'bad' : 'idle')}>
            {m.working ? `● ${m.statusLine}` : m.statusLine}
          </div>
        </div>
      </button>
    );
  };

  const projDept = (d: ProjectDept) => {
    const deptActive = (d.lead?.working ? 1 : 0) + d.members.filter(m => m.working).length;
    return (
      <div key={d.id} className="dept">
        <h3>{d.name}{deptActive > 0 && <span className="c">· {deptActive} active</span>}</h3>
        <div className="stack">
          {d.lead && <div className="lead-row">{projCard(d.lead, true)}</div>}
          {d.members.map(m => projCard(m))}
        </div>
      </div>
    );
  };

  const projSide = (org: ProjectOrg) => {
    const member = sel ? org.members.find(m => m.agent.id === sel) : undefined;
    if (member) {
      const a = member.agent;
      const boss = a.reportsTo ? rosterAgents.find(x => x.id === a.reportsTo)?.name : null;
      const otherProjects = a.assignments
        .map(s => s.buildingName)
        .filter((n, i, xs) => xs.indexOf(n) === i);
      return (<>
        <button className="back" onClick={() => setSel(null)}>← {org.name} overview</button>
        <div className="hd">
          <AgentAvatar name={a.name} look={a.look} ring={member.deptColor} size={64} />
          <div><b>{a.name}</b><div className="rl">{a.specialty || (a.role ? a.role.split(':')[0] : 'Roster agent')}</div></div>
        </div>
        <div className={'status' + (member.working ? ' work' : '')}>
          <b>{member.working ? 'Working' : member.hasError ? 'Needs attention' : 'Idle'}</b>
          {' · '}{member.statusLine}
          {member.ageSec !== null && <div className="m">Last activity {span(member.ageSec)} ago</div>}
        </div>
        {a.role && <p>{a.role}</p>}
        {a.persona && <p className="org-persona">{a.persona}</p>}
        <div className="kv">
          <span>CLI</span><span>{PROVIDER_SHORT[member.primaryCli]}{member.model ? ` · ${shortModel(member.model)}` : ''}</span>
          <span>Reports to</span><span>{boss ?? 'You'}</span>
          <span>Projects</span><span>{otherProjects.length ? otherProjects.join(', ') : 'Unassigned'}</span>
        </div>
        <h2>Routines ({member.routines.length})</h2>
        {member.routines.length ? (
          <table><thead><tr><th>Routine</th><th>CLIs</th><th>Last</th></tr></thead><tbody>
            {member.routines.map(rt => (
              <tr key={rt.id}>
                <td>{rt.name}{rt.paused ? ' (paused)' : ''}</td>
                <td>{rt.providers.map(p => PROVIDER_SHORT[p]).join(' → ')}</td>
                <td className={rt.last?.status === 'running' ? 'ok' : ''}>{rt.last?.status === 'running' ? 'running' : rt.last?.summary ?? rt.last?.outcome ?? '—'}</td>
              </tr>
            ))}
          </tbody></table>
        ) : <p className="none">No routines in this view.</p>}
        <div className="org-acts">
          {member.deskAgentId && <button className="go" onClick={() => onGoDesk(member.deskAgentId!)}>Go to desk</button>}
          {onSelectAgent && <button className="go sec" onClick={() => onSelectAgent(a.id)}>Open in Agents</button>}
          {onOpenBalance && <button className="go sec" onClick={onOpenBalance}>Balance CLIs</button>}
        </div>
      </>);
    }

    const list = filter === 'active'
      ? org.members.filter(m => m.working)
      : filter === 'idle'
        ? org.members.filter(m => !m.working)
        : org.members;

    return (<>
      <h2>{org.name} · {list.length} {filter === 'all' ? 'people' : filter}</h2>
      {!org.members.length ? (
        <p className="none">{org.subtitle}</p>
      ) : !list.length ? (
        <p className="none">No {filter} agents in {org.name} right now.</p>
      ) : (
        list.map(m => (
          <button key={m.agent.id} className="item" onClick={() => setSel(m.agent.id)}>
            <div className="t">
              <AgentAvatar name={m.agent.name} look={m.agent.look} ring={m.deptColor} size={26} />
              {m.agent.name}
              <span className="pill">{PROVIDER_SHORT[m.primaryCli]}</span>
            </div>
            <div className="task">{m.agent.specialty || (m.agent.role ? m.agent.role.split(':')[0] : 'Roster agent')}</div>
            <div className="meta">
              <span>{m.statusLine}</span>
              {m.routines.length > 0 && <span>{m.routines.length} routine{m.routines.length === 1 ? '' : 's'}</span>}
            </div>
          </button>
        ))
      )}
    </>);
  };

  /* ---------- Header counts for currently selected org category ---------- */
  const totalCount = activeProjectOrg ? activeProjectOrg.members.length : PEOPLE.length;
  const activeCount = activeProjectOrg ? activeProjectOrg.activeCount : nAppAct;
  const row1 = DEPTS.filter(d => d.row === 1), row2 = DEPTS.filter(d => d.row === 2);

  const content = (
    <>
      <div className="org-cats" role="tablist" aria-label="Org categories and projects">
        <button
          role="tab"
          aria-selected={view === 'app-dev'}
          className={'org-cat' + (view === 'app-dev' ? ' on' : '')}
          onClick={() => switchView('app-dev')}
        >
          App Development <span className="n">{PEOPLE.length}</span>
          {nAppAct > 0 && <span className="pulse" />}
        </button>
        {projectOrgs.map(po => (
          <button
            key={po.id}
            role="tab"
            aria-selected={view === po.id}
            className={'org-cat' + (view === po.id ? ' on' : '')}
            onClick={() => switchView(po.id)}
          >
            {po.name} <span className="n">{po.members.length}</span>
            {po.activeCount > 0 && <span className="pulse" />}
          </button>
        ))}
      </div>

      <header className={embedded ? 'org-subhd' : undefined}>
        <div>
          {embedded
            ? <h2>{activeProjectOrg ? activeProjectOrg.name : 'App Development — Technology Director'}</h2>
            : <h1>{activeProjectOrg ? activeProjectOrg.name : 'App Development — Technology Director'}</h1>}
          <div className="sub">
            {activeProjectOrg
              ? activeProjectOrg.subtitle
              : `${PEOPLE.length} people · ${DEPTS.length} departments · Claude Code sessions on this Mac`}
          </div>
        </div>
        <div className="seg">
          <button className={filter === 'active' ? 'on' : ''} onClick={() => { setFilter('active'); setSel(null); }}><span className="pulse" />Active now <span className="n ok">{activeCount}</span></button>
          <button className={filter === 'idle' ? 'on' : ''} onClick={() => { setFilter('idle'); setSel(null); }}>Idle <span className="n">{Math.max(0, totalCount - activeCount)}</span></button>
          <button className={filter === 'all' ? 'on' : ''} onClick={() => { setFilter('all'); setSel(null); }}>All <span className="n">{totalCount}</span></button>
        </div>
        {!activeProjectOrg && <div className="upd">{at ? `Updated ${span((now - at) / 1000)} ago` : ''}</div>}
        {!embedded && <button className="close" aria-label="Close" onClick={onClose}>✕</button>}
      </header>

      <div className="body">
        <div className="chart">
          {!activeProjectOrg ? (
            <div className="tree">
              <div className="root">{appCard('director', true)}</div>
              <div className="stem" /><div className="rail" style={{ margin: '0 9%' }} />
              <div className="depts">{row1.map(appDept)}</div>
              <div className="tier2"><div className="stem" style={{ height: 22 }} /><div className="rail" style={{ margin: '0 26%' }} /><div className="depts">{row2.map(appDept)}</div></div>
            </div>
          ) : !activeProjectOrg.members.length ? (
            <div className="org-empty">
              <h3>{activeProjectOrg.name}</h3>
              <p>{activeProjectOrg.subtitle}</p>
            </div>
          ) : (
            <div className="tree">
              {activeProjectOrg.root && (
                <>
                  <div className="root">{projCard(activeProjectOrg.root, true)}</div>
                  {activeProjectOrg.depts.length > 0 && <div className="stem" />}
                </>
              )}
              {activeProjectOrg.depts.length > 1 && <div className="rail" style={{ margin: '0 10%' }} />}
              <div className="depts">{activeProjectOrg.depts.map(projDept)}</div>
            </div>
          )}
        </div>
        <aside className="side">{activeProjectOrg ? projSide(activeProjectOrg) : appSide()}</aside>
      </div>
    </>
  );

  if (embedded) return <div id="org" className="org-emb">{content}</div>;
  return (
    <div id="org" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="app">{content}</div>
    </div>
  );
}
