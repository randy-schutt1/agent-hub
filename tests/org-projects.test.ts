import { describe, expect, it } from 'vitest';
import { avatarInitials, avatarRing, avatarSlug } from '@/lib/avatars';
import { buildProjectOrgs, type OrgRosterAgent } from '@/lib/org-projects';

const look = ['#f1c27d', '#222', '#2563eb', '#1e293b'] as [string, string, string, string];

const mkAgent = (p: Partial<OrgRosterAgent> & { id: string; name: string }): OrgRosterAgent => ({
  provider: 'claude',
  persona: '',
  look,
  assignments: [],
  ...p,
});

describe('avatar helpers', () => {
  it('normalizes names and aliases to headshot slugs', () => {
    expect(avatarSlug("Ra'id")).toBe('raid');
    expect(avatarSlug('Release')).toBe('release-engineer');
    expect(avatarSlug('UI designer')).toBe('ui-designer');
    expect(avatarSlug('Mudabbir')).toBe('mudabbir');
    expect(avatarSlug('Baligh', 'custom-photo')).toBe('custom-photo');
  });

  it('produces clean initials and ring colors', () => {
    expect(avatarInitials("Ra'id")).toBe('RA');
    expect(avatarInitials('UI designer')).toBe('UD');
    expect(avatarRing('Salma', look)).toBe('#2563eb');
    expect(avatarRing('Salma', look, '#7c3aed')).toBe('#7c3aed');
  });
});

describe('multi-project and category orgs', () => {
  it('builds multi-pillar project orgs (like Haitian Dawah) and single-root orgs (like JobPilot)', () => {
    const agents: OrgRosterAgent[] = [
      // JobPilot: Rashid -> Fahd -> Nura, plus Nasih and standalone Salma
      mkAgent({
        id: 'rashid', name: 'Rashid', role: 'Career orchestrator', specialty: 'Orchestrator',
        assignments: [{ id: 'a1', buildingId: 'amanah:jobpilot', buildingName: 'JobPilot', town: 'Amanah', provider: 'claude', live: null, run: null, routine: null }],
      }),
      mkAgent({
        id: 'fahd', name: 'Fahd', role: 'Hunter lead: outreach', specialty: 'Hunter lead', reportsTo: 'rashid',
        assignments: [{ id: 'a2', buildingId: 'amanah:jobpilot', buildingName: 'JobPilot', town: 'Amanah', provider: 'claude', live: null, run: null, routine: null }],
      }),
      mkAgent({
        id: 'nura', name: 'Nura', role: 'Job scout', reportsTo: 'fahd',
        assignments: [{
          id: 'a3', buildingId: 'amanah:jobpilot', buildingName: 'JobPilot', town: 'Amanah', provider: 'codex', live: null,
          run: { id: 'r1', kind: 'message', agent: 'codex', status: 'running', model: 'gpt-6.1-terra', ranModel: null, startedAt: '2026-12-11T00:00:00Z', routine: true },
          routine: null,
          routines: [{ id: 'nura-jobpilot', name: 'Daily job search', providers: ['codex', 'claude'], schedule: 'Daily 08:00 ET', last: { id: 'r1', status: 'running', provider: 'codex', outcome: null, counts: null, note: null } }],
        }],
      }),
      mkAgent({
        id: 'nasih', name: 'Nasih', role: 'Follow-ups', reportsTo: 'rashid',
        assignments: [{ id: 'a4', buildingId: 'amanah:jobpilot', buildingName: 'JobPilot', town: 'Amanah', provider: 'claude', live: null, run: null, routine: null }],
      }),
      mkAgent({
        id: 'salma', name: 'Salma',
        assignments: [{ id: 'a5', buildingId: 'amanah:jobpilot', buildingName: 'JobPilot', town: 'Amanah', provider: 'codex', live: null, run: null, routine: null }],
      }),
      // Haitian Dawah: Naqib -> Rahhal, Mudabbir -> Murshid
      mkAgent({
        id: 'naqib', name: 'Naqib', specialty: 'Research lead',
        assignments: [{ id: 'd1', buildingId: 'taqwa:haitian-dawah', buildingName: 'Haitian Dawah', town: 'Taqwa', provider: 'antigravity', live: null, run: null, routine: null }],
      }),
      mkAgent({
        id: 'rahhal', name: 'Rahhal', specialty: 'Scout', reportsTo: 'naqib',
        assignments: [{ id: 'd2', buildingId: 'taqwa:haitian-dawah', buildingName: 'Haitian Dawah', town: 'Taqwa', provider: 'antigravity', live: null, run: null, routine: null }],
      }),
      mkAgent({
        id: 'mudabbir', name: 'Mudabbir', specialty: 'Strategy Manager',
        assignments: [{ id: 'd3', buildingId: 'taqwa:haitian-dawah', buildingName: 'Haitian Dawah', town: 'Taqwa', provider: 'claude', live: null, run: null, routine: null }],
      }),
      mkAgent({
        id: 'murshid', name: 'Murshid', specialty: 'Strategist', reportsTo: 'mudabbir',
        assignments: [{ id: 'd4', buildingId: 'taqwa:haitian-dawah', buildingName: 'Haitian Dawah', town: 'Taqwa', provider: 'claude', live: null, run: null, routine: null }],
      }),
    ];

    const orgs = buildProjectOrgs(agents);
    const jp = orgs.find(o => o.id === 'proj:amanah:jobpilot')!;
    expect(jp.root?.agent.name).toBe('Rashid');
    expect(jp.depts.map(d => d.name)).toEqual(['Acquisition & Outreach', 'Direct Reports', 'Contributors']);
    expect(jp.members).toHaveLength(5);
    expect(jp.activeCount).toBe(1);

    const hd = orgs.find(o => o.id === 'proj:taqwa:haitian-dawah')!;
    expect(hd.root).toBeNull();
    expect(hd.depts.map(d => d.name)).toEqual(['Research', 'Strategy']);
    expect(hd.depts[0].lead?.agent.name).toBe('Naqib');
    expect(hd.depts[0].members.map(m => m.agent.name)).toEqual(['Rahhal']);
    expect(hd.depts[1].lead?.agent.name).toBe('Mudabbir');
    expect(hd.depts[1].members.map(m => m.agent.name)).toEqual(['Murshid']);

    // Marketing & Growth includes overlapping agents (Fahd has "outreach" in his role!)
    const mkt = orgs.find(o => o.id === 'cat:marketing')!;
    expect(mkt.members.map(m => m.agent.name)).toEqual(['Fahd']);
  });

  it('keeps overlapping agents visible in every project they are assigned to', () => {
    const shared = mkAgent({
      id: 'ammar', name: 'Ammar', specialty: 'Builder',
      assignments: [
        { id: 'x1', buildingId: 'taqwa:haitian-dawah', buildingName: 'Haitian Dawah', town: 'Taqwa', provider: 'claude', live: null, run: null, routine: null },
        { id: 'x2', buildingId: 'amanah:marketing-studio', buildingName: 'Marketing Studio', town: 'Amanah', provider: 'codex', live: null, run: null, routine: null },
      ],
    });
    const orgs = buildProjectOrgs([shared]);
    expect(orgs.find(o => o.id === 'proj:taqwa:haitian-dawah')?.members.map(m => m.agent.name)).toEqual(['Ammar']);
    expect(orgs.find(o => o.id === 'proj:amanah:marketing-studio')?.members.map(m => m.agent.name)).toEqual(['Ammar']);
    expect(orgs.find(o => o.id === 'cat:marketing')?.members.map(m => m.agent.name)).toEqual(['Ammar']);
    expect(orgs.find(o => o.id === 'cat:all-roster')?.members.map(m => m.agent.name)).toEqual(['Ammar']);
  });
});
