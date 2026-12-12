import type { Provider } from './attribution';
import type { Look } from './looks';
import { allBuildings } from './towns';

// Multi-project / multi-category Org navigation: turns live Roster agents & assignments into
// browsable project/category org charts alongside the Technology Director (App Development) org.
// Pure: shared by OrgChart.tsx and tests.

export type OrgRosterRoutine = {
  id: string; name: string; kind?: string; providers: Provider[]; paused?: boolean;
  schedule: string; nextRun?: string | null; lastSuccess?: string | null; reportRunId?: string | null;
  last?: {
    id: string; status: string; provider: Provider; outcome: string | null;
    counts: Record<string, number> | null; summary?: string | null; note: string | null; startedAt?: string;
  } | null;
};

export type OrgRosterAsg = {
  id: string; buildingId: string; buildingName: string; town: string; provider: Provider; agentId?: string;
  live: { state: string; title: string; last: string; ask?: string; ageSec: number; canMessage: boolean; model: string | null } | null;
  run: { id: string; kind: string; agent: Provider; status: 'running' | 'done' | 'failed'; result?: string; model: string | null; ranModel: string | null; startedAt: string; routine?: boolean } | null;
  routine: OrgRosterRoutine | null;
  routines?: OrgRosterRoutine[];
};

export type OrgRosterAgent = {
  id: string; name: string; provider: Provider; persona: string;
  specialty?: string; role?: string; reportsTo?: string;
  look: Look; assignments: OrgRosterAsg[];
};

export type ProjectMember = {
  agent: OrgRosterAgent;
  assignments: OrgRosterAsg[];
  routines: OrgRosterRoutine[];
  working: boolean;
  hasError: boolean;
  primaryCli: Provider;
  model: string | null;
  statusLine: string;
  ageSec: number | null;
  deskAgentId?: string;
  deptColor: string;
};

export type ProjectDept = {
  id: string;
  name: string;
  color: string;
  lead: ProjectMember | null;
  members: ProjectMember[];
};

export type ProjectOrg = {
  id: string;
  name: string;
  subtitle: string;
  category: 'project' | 'marketing' | 'all-roster';
  root: ProjectMember | null;
  depts: ProjectDept[];
  members: ProjectMember[];
  activeCount: number;
};

const DEPT_COLORS = ['#7c3aed', '#2563eb', '#0891b2', '#059669', '#d97706', '#db2777', '#4f46e5'];

const MARKETING_BUILDINGS = new Set(
  allBuildings()
    .filter(b => b.district === 'BrightWave' || /marketing|growth|content|outreach|threads|social/i.test(b.name))
    .map(b => b.id),
);
const MARKETING_ROLE_RE = /\b(marketing|growth|outreach|content|social|threads|brand|seo|campaign)\b/i;

export const isMarketingBuilding = (buildingId: string) => MARKETING_BUILDINGS.has(buildingId);

const asgRoutines = (s: OrgRosterAsg): OrgRosterRoutine[] =>
  s.routines ? s.routines : s.routine ? [s.routine] : [];

function toMember(agent: OrgRosterAgent, assignments: OrgRosterAsg[], deptColor: string): ProjectMember {
  const routines = assignments.flatMap(asgRoutines);
  const runningRt = routines.find(r => r.last?.status === 'running');
  const runningAsg = assignments.find(s => s.run?.status === 'running' || s.live?.state === 'working');
  const working = !!runningRt || !!runningAsg;
  const failedRt = routines.find(r => r.last?.outcome === 'failed');
  const failedAsg = assignments.find(s => s.run?.status === 'failed' || s.live?.state === 'error');
  const hasError = !working && (!!failedRt || !!failedAsg);

  const primaryCli = routines[0]?.providers[0] ?? assignments[0]?.provider ?? agent.provider;
  const primaryAsg = assignments[0];
  const model = primaryAsg?.run?.ranModel || primaryAsg?.live?.model || primaryAsg?.run?.model || null;
  const deskAgentId = assignments.find(s => s.agentId && s.live)?.agentId ?? primaryAsg?.agentId;

  let statusLine = 'Idle';
  if (runningRt) statusLine = `Running ${runningRt.name}`;
  else if (runningAsg) statusLine = runningAsg.live?.title || 'Working';
  else if (failedRt) statusLine = `Failed: ${failedRt.name}`;
  else if (failedAsg) statusLine = 'Needs attention';
  else {
    const withSummary = routines.find(r => r.last?.summary);
    if (withSummary?.last?.summary) statusLine = withSummary.last.summary;
    else if (primaryAsg?.live?.ageSec !== undefined) statusLine = primaryAsg.live.title || 'Idle';
    else if (routines.length) statusLine = `${routines.length} routine${routines.length === 1 ? '' : 's'}`;
    else if (assignments.length) statusLine = assignments.map(s => s.buildingName).join(' · ');
  }

  const ages = assignments.map(s => s.live?.ageSec).filter((x): x is number => typeof x === 'number');
  const ageSec = ages.length ? Math.min(...ages) : null;

  return { agent, assignments, routines, working, hasError, primaryCli, model, statusLine, ageSec, deskAgentId, deptColor };
}

function deptLabelForLead(a: OrgRosterAgent): string {
  const src = `${a.specialty ?? ''} ${a.role ?? ''}`.trim();
  if (/research/i.test(src)) return 'Research';
  if (/strateg/i.test(src)) return 'Strategy';
  if (/validat|quran|scholar/i.test(src)) return 'Validation & Quality';
  if (/hunt|outreach|acquis/i.test(src)) return 'Acquisition & Outreach';
  if (/market|growth|content/i.test(src)) return 'Marketing & Growth';
  if (a.specialty) return a.specialty.replace(/\s*(lead|manager)\s*$/i, '').trim() || a.name;
  return `${a.name}’s Team`;
}

function buildOrgTree(
  id: string,
  name: string,
  subtitle: string,
  category: ProjectOrg['category'],
  scoped: { agent: OrgRosterAgent; assignments: OrgRosterAsg[] }[],
): ProjectOrg {
  const byId = new Map(scoped.map(x => [x.agent.id, x]));
  const kidsOf = (pid: string) => scoped.filter(x => x.agent.reportsTo === pid);
  const roots = scoped.filter(x => !x.agent.reportsTo || !byId.has(x.agent.reportsTo));
  const rootsWithKids = roots.filter(r => kidsOf(r.agent.id).length > 0);
  const soloRoots = roots.filter(r => kidsOf(r.agent.id).length === 0);

  const allMembers: ProjectMember[] = [];
  const depts: ProjectDept[] = [];
  let root: ProjectMember | null = null;

  // Flatten all descendants under a manager in BFS order so deep trees stay readable inside a department column
  const descendantsOf = (pid: string): { agent: OrgRosterAgent; assignments: OrgRosterAsg[] }[] => {
    const out: { agent: OrgRosterAgent; assignments: OrgRosterAsg[] }[] = [];
    const seen = new Set<string>([pid]);
    const queue = [...kidsOf(pid)];
    while (queue.length) {
      const cur = queue.shift()!;
      if (seen.has(cur.agent.id)) continue;
      seen.add(cur.agent.id);
      out.push(cur);
      queue.push(...kidsOf(cur.agent.id));
    }
    return out;
  };

  if (rootsWithKids.length === 1) {
    // Single top leader (e.g. Rashid in JobPilot): place at root, then sub-leads become department columns
    const top = rootsWithKids[0];
    root = toMember(top.agent, top.assignments, '#334155');
    allMembers.push(root);

    const directKids = kidsOf(top.agent.id);
    const subLeads = directKids.filter(k => kidsOf(k.agent.id).length > 0);
    const directICs = directKids.filter(k => kidsOf(k.agent.id).length === 0);

    subLeads.forEach((sl, i) => {
      const color = DEPT_COLORS[i % DEPT_COLORS.length];
      const lead = toMember(sl.agent, sl.assignments, color);
      const members = descendantsOf(sl.agent.id).map(d => toMember(d.agent, d.assignments, color));
      allMembers.push(lead, ...members);
      depts.push({ id: sl.agent.id, name: deptLabelForLead(sl.agent), color, lead, members });
    });

    if (directICs.length) {
      const color = DEPT_COLORS[subLeads.length % DEPT_COLORS.length];
      const members = directICs.map(d => toMember(d.agent, d.assignments, color));
      allMembers.push(...members);
      depts.push({ id: 'direct', name: subLeads.length ? 'Direct Reports' : deptLabelForLead(top.agent), color, lead: null, members });
    }

    if (soloRoots.length) {
      const color = DEPT_COLORS[(subLeads.length + 1) % DEPT_COLORS.length];
      const members = soloRoots.map(s => toMember(s.agent, s.assignments, color));
      allMembers.push(...members);
      depts.push({ id: 'contributors', name: 'Contributors', color, lead: null, members });
    }
  } else if (rootsWithKids.length > 1) {
    // Multiple parallel managers (e.g. Haitian Dawah: Naqib, Mudabbir, Mushrif)
    rootsWithKids.forEach((r, i) => {
      const color = DEPT_COLORS[i % DEPT_COLORS.length];
      const lead = toMember(r.agent, r.assignments, color);
      const members = descendantsOf(r.agent.id).map(d => toMember(d.agent, d.assignments, color));
      allMembers.push(lead, ...members);
      depts.push({ id: r.agent.id, name: deptLabelForLead(r.agent), color, lead, members });
    });
    if (soloRoots.length) {
      const color = DEPT_COLORS[rootsWithKids.length % DEPT_COLORS.length];
      const members = soloRoots.map(s => toMember(s.agent, s.assignments, color));
      allMembers.push(...members);
      depts.push({ id: 'contributors', name: 'Contributors', color, lead: null, members });
    }
  } else if (soloRoots.length) {
    // Flat team (no reporting hierarchy yet)
    const color = DEPT_COLORS[0];
    const members = soloRoots.map(s => toMember(s.agent, s.assignments, color));
    allMembers.push(...members);
    depts.push({ id: 'team', name: 'Team', color, lead: null, members });
  }

  return {
    id,
    name,
    subtitle,
    category,
    root,
    depts,
    members: allMembers,
    activeCount: allMembers.filter(m => m.working).length,
  };
}

/**
 * Build all navigable project/category org views from live roster agents.
 * Overlapping agents appear cleanly in every project/category they belong to.
 */
export function buildProjectOrgs(agents: OrgRosterAgent[]): ProjectOrg[] {
  const byBuilding = new Map<string, { name: string; town: string; scoped: { agent: OrgRosterAgent; assignments: OrgRosterAsg[] }[] }>();

  for (const a of agents) {
    for (const s of a.assignments) {
      const entry = byBuilding.get(s.buildingId) ?? { name: s.buildingName, town: s.town, scoped: [] };
      const existing = entry.scoped.find(x => x.agent.id === a.id);
      if (existing) existing.assignments.push(s);
      else entry.scoped.push({ agent: a, assignments: [s] });
      byBuilding.set(s.buildingId, entry);
    }
  }

  const projectOrgs: ProjectOrg[] = [...byBuilding.entries()]
    .sort((a, b) => b[1].scoped.length - a[1].scoped.length || a[1].name.localeCompare(b[1].name))
    .map(([buildingId, info]) => {
      const count = info.scoped.length;
      const routines = info.scoped.reduce((n, x) => n + x.assignments.reduce((m, s) => m + asgRoutines(s).length, 0), 0);
      const sub = `${count} ${count === 1 ? 'person' : 'people'} · ${routines} routine${routines === 1 ? '' : 's'}${info.town ? ` · ${info.town}` : ''}`;
      return buildOrgTree(`proj:${buildingId}`, info.name, sub, 'project', info.scoped);
    });

  // Marketing & Growth category: gathers agents assigned to marketing/BrightWave buildings OR with marketing/growth/outreach roles
  const mktScoped: { agent: OrgRosterAgent; assignments: OrgRosterAsg[] }[] = [];
  for (const a of agents) {
    const mktAsgs = a.assignments.filter(s => isMarketingBuilding(s.buildingId));
    const roleMatch = MARKETING_ROLE_RE.test(`${a.specialty ?? ''} ${a.role ?? ''}`);
    if (mktAsgs.length) {
      mktScoped.push({ agent: a, assignments: mktAsgs });
    } else if (roleMatch) {
      mktScoped.push({ agent: a, assignments: a.assignments });
    }
  }
  const mktCount = mktScoped.length;
  const marketingOrg = buildOrgTree(
    'cat:marketing',
    'Marketing & Growth',
    mktCount
      ? `${mktCount} ${mktCount === 1 ? 'person' : 'people'} · BrightWave, content & outreach (includes overlapping agents)`
      : 'No marketing agents assigned yet — assign agents to Marketing Studio or BrightWave',
    'marketing',
    mktScoped,
  );

  // All Roster overview (everyone on the roster, across every project)
  const allScoped = agents.map(a => ({ agent: a, assignments: a.assignments }));
  const allRosterOrg = buildOrgTree(
    'cat:all-roster',
    'All Roster',
    `${agents.length} roster ${agents.length === 1 ? 'agent' : 'agents'} across ${byBuilding.size} active project${byBuilding.size === 1 ? '' : 's'}`,
    'all-roster',
    allScoped,
  );

  return [...projectOrgs, marketingOrg, allRosterOrg];
}
