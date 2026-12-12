'use client';
import { useEffect, useRef, useState } from 'react';
import Travel from './Travel';
import RosterBook from './RosterBook';
import TeamToday from './TeamToday';
import OrgChart from './OrgChart';

type Engine = {
  places(): Place[]; towns(): { id: string; name: string }[]; agents(): AgentRow[];
  warpTo(id: string): void; warpToAgent(id: string): void; flyTo(id: string): void; talk(id: string): void;
  toggleBike(): void; openMap(): void; openInbox(): void; refresh(): void; destroy(): void;
};
export type Place = { id: string; name: string; town: string; district?: string; agents: number; needs: number };
export type AgentRow = { id: string; name: string; role: string; title: string; state: string; place?: string; town?: string };

const H = { 'content-type': 'application/json', 'x-agent-hub': '1' };
async function post(url: string, body: unknown) {
  const r = await fetch(url, { method: 'POST', headers: H, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

export default function Game({ fonts }: { fonts: { pixel: string; text: string } }) {
  const eng = useRef<Engine | null>(null);
  type Snap = { places: Place[]; towns: { id: string; name: string }[]; agents: AgentRow[] };
  const [travel, setTravel] = useState<Snap | null>(null);
  const [roster, setRoster] = useState<{ focus: string | null } | null>(null);
  const [team, setTeam] = useState<{ leadId: string; agentKey: string } | null>(null);
  const [org, setOrg] = useState(false);
  const travelRef = useRef(false); // true while a React overlay owns the keyboard
  useEffect(() => { travelRef.current = !!travel || !!roster || !!team || org; }, [travel, roster, team, org]);
  const teamRef = useRef((leadId: string, agentKey: string) => { travelRef.current = true; setTeam({ leadId, agentKey }); });
  const openOrg = () => { travelRef.current = true; setRoster(null); setOrg(true); };
  const orgRef = useRef(openOrg);
  useEffect(() => { orgRef.current = openOrg; });
  const openRoster = (focus?: string | null) => { travelRef.current = true; setRoster({ focus: focus ?? null }); };
  const rosterRef = useRef(openRoster);
  useEffect(() => { rosterRef.current = openRoster; });
  const openTravel = () => { const e = eng.current; if (e) { travelRef.current = true; setTravel({ places: e.places(), towns: e.towns(), agents: e.agents() }); } };
  const openRef = useRef(openTravel);
  useEffect(() => { openRef.current = openTravel; });

  useEffect(() => {
    let dead = false;
    import('@/lib/game/engine').then(({ startGame }) => {
      if (dead) return;
      eng.current = startGame({
        fonts,
        isBlocked: () => travelRef.current,
        onTravel: () => openRef.current(),
        onRoster: (id?: string) => rosterRef.current(id),
        onTeam: (leadId: string, agentKey: string) => teamRef.current(leadId, agentKey),
        onOrg: () => orgRef.current(),
        api: {
          getAgents: () => fetch('/api/agents', { cache: 'no-store' }).then(r => r.json()),
          send: (agentId: string, text: string, model?: string) => post('/api/message', { agentId, text, model: model || undefined }),
          summon: (buildingId: string, task: string, agent: string, model?: string) => post('/api/summon', { buildingId, task, agent, model: model || undefined }),
          assign: (agentId: string, buildingId: string, task: string, model?: string) => post('/api/roster', { op: 'assign', agentId, buildingId, task, model: model || undefined }),
          retry: (runId: string, model?: string) => post('/api/retry', { runId, model: model || undefined }),
          models: () => fetch('/api/models', { cache: 'no-store' }).then(r => r.json()),
          reply: (agentId: string) => fetch(`/api/reply?agentId=${encodeURIComponent(agentId)}`, { cache: 'no-store', headers: { 'x-agent-hub': '1' } }).then(r => r.json()),
        },
      }) as Engine;
    });
    return () => { dead = true; eng.current?.destroy(); eng.current = null; };
  }, [fonts]);

  return (
    <>
      <canvas id="cv" />
      <div id="hudL"><div className="chip" id="where">Agent Valley</div></div>
      <div id="hudR">
        <button className="chip" onClick={openTravel}>✈ Travel (T)</button>
        <button className="chip" onClick={() => openRoster()}>👥 Roster (R)</button>
        <button className="chip" id="bikeBtn" onClick={() => eng.current?.toggleBike()}>🚲 Bike (B)</button>
        <button className="chip" onClick={() => eng.current?.openMap()}>🗺 Map (M)</button>
        <button className="chip" id="bell" onClick={() => eng.current?.openInbox()}>🔔 0</button>
      </div>
      <div id="banner" />
      <div id="toast" />
      <div id="hint">Arrows / WASD walk · Shift run · B bike · T travel · R roster · Space talk · M map</div>
      <div id="hov" />
      <div id="dlg"><div id="dName" /><div id="dText" /><input id="dIn" autoComplete="off" /><div id="dOpts" /><div id="dMore">▼</div></div>
      <div id="pick"><h3 id="pickT" /><ul id="pickL" /></div>
      <div id="map"><div id="mapBox"><h2><span>THE REGION</span><span className="sub">click a town to fly there · Esc</span></h2><canvas id="mapCv" /></div></div>
      <div id="pad">
        <button data-d="up" style={{ left: 44, top: 0 }}>▲</button>
        <button data-d="left" style={{ left: 0, top: 44 }}>◀</button>
        <button data-d="right" style={{ left: 88, top: 44 }}>▶</button>
        <button data-d="down" style={{ left: 44, top: 88 }}>▼</button>
      </div>
      <div id="ab"><button id="bA" style={{ right: 0, top: 0 }}>A</button><button id="bB" style={{ left: 0, bottom: 0 }}>B</button></div>
      {roster && (
        <RosterBook
          focus={roster.focus}
          onClose={() => setRoster(null)}
          onGoAgent={id => { setRoster(null); eng.current?.warpToAgent(id); }}
          onGoBuilding={id => { setRoster(null); eng.current?.warpTo(id); }}
          onChanged={() => eng.current?.refresh()}
          onOrg={openOrg}
        />
      )}
      {org && <OrgChart onClose={() => setOrg(false)} onGoDesk={id => { setOrg(false); eng.current?.warpToAgent(id); }} />}
      {team && (
        <TeamToday
          leadId={team.leadId}
          onClose={() => setTeam(null)}
          onMore={() => { const k = team.agentKey; setTeam(null); travelRef.current = false; eng.current?.talk(k); }}
          onRoster={() => { const id = team.leadId; setTeam(null); openRoster(`team:${id}`); }}
        />
      )}
      {travel && (
        <Travel
          places={travel.places} towns={travel.towns} agents={travel.agents}
          onClose={() => setTravel(null)}
          onPlace={id => { setTravel(null); eng.current?.warpTo(id); }}
          onTown={id => { setTravel(null); eng.current?.flyTo(id); }}
          onAgent={id => { setTravel(null); eng.current?.warpToAgent(id); }}
        />
      )}
    </>
  );
}
