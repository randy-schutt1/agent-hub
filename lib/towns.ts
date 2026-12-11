// Towns of Agent Valley. Shared by the server (to place agents) and the client (to draw the world).
// Each building lists the folders (relative to the home folder) whose agents work there.
// A folder ending in "-" matches any sibling that starts with it (e.g. "Masterclass/wdw-").

export type Building = { name: string; folders: string[] };
export type Group = { district?: string; items: Building[]; lots: string[] };
export type Town = {
  id: string; name: string; short: string; color: string; pos: [number, number]; cols?: number;
  desc: string; roofs: string[]; groups: Group[];
};

const b = (name: string, ...folders: string[]): Building => ({ name, folders });
const P = 'projects/';
const AA = 'projects/AI Automation Agency/';
const IA = 'projects/apps/Islamic Apps/';

export const TOWNS: Town[] = [
  {
    id: 'taqwa', name: 'Taqwa Town', short: 'Taqwa', color: '#7c6fcf', pos: [1, 1], cols: 5,
    desc: 'Continuous submission to Allah. All ambition passes through here first.',
    roofs: ['#6b5ccf', '#3f8f86', '#2f6fb0', '#8a5ac4'],
    groups: [{
      items: [
        b('99 Names', P + 'apps/99-names-memorization', 'Documents/99-names-voice-pilot'),
        b('Hifdh Platform', P + 'apps/hifdh'),
        b('Quran Class Mastery', P + 'apps/quran-class-mastery'),
        b('Quran 85 Mastery', IA + 'quran-85-mastery'),
        b('Quran Translation', IA + 'quran-creole-translation-platform'),
        b('Quran Pipeline', P + 'infrastructure/quran-pipeline'),
        b('Arabic Learning', P + 'apps/arabic-learning'),
        b('Maktabah', IA + 'Maktabah'),
        b('Creator Through History', IA + 'The-Creator-Through-Human-History'),
        b('Limye Islayik', IA + 'limye-islayik'),
        b('Islam Limye Ayiti', IA + 'islam-limye-ayiti'),
        b('Islamik Dawah Site', P + 'clients/Islamik Dawah Website'),
        b('Haitian Dawah', P + 'writing/haitian-dawah-curriculum'),
        b('Dua Cards', P + 'apps/Dua Cards', 'Documents/Dua cards'),
        b('SFL Masjid Events', P + 'clients/sfl-masjid-events'),
        b('Masjid Calendar', P + 'apps/masjid-calendar'),
        b('Masjid Jeopardy', P + 'apps/masjid-jeopardy'),
        b('Islamic Game Lab', IA + 'Islamic_Game_Lab'),
      ],
      lots: ['Muhasabah Journal', 'Action Gate Checker', 'Failure Signal Monitor'],
    }],
  },
  {
    id: 'jasad', name: 'Jasad Town', short: 'Jasad', color: '#4ca87a', pos: [1, 2],
    desc: 'The body as amanah. Strength, restraint, consistency.', roofs: ['#3c8d4f', '#2f7a6a', '#5aa045'],
    groups: [{
      items: [
        b('Jasad Command Center', P + 'apps/jasad-command-center', P + 'apps/jcc-meal-switch', P + 'apps/jasad-integrity-worktree', P + 'forge/Jasad_Command_Center'),
        b('Jasad Tracker', P + 'apps/jasad-tracker'),
      ],
      lots: ['Weekly Protocol Tracker', 'MVP Mode Activator'],
    }],
  },
  {
    id: 'usrah', name: 'Usrah Town', short: 'Usrah', color: '#c47a4a', pos: [0, 2],
    desc: 'The household as amanah. Sakinah, rahmah and adab.', roofs: ['#c47a4a', '#b0603a'],
    groups: [{ items: [], lots: ['Presence Floor Monitor', 'Marriage Check-In'] }],
  },
  {
    id: 'ilm', name: 'Ilm Town', short: 'Ilm', color: '#4a8fc4', pos: [0, 1], cols: 4,
    desc: 'Knowledge as amanah. Depth over breadth.', roofs: ['#2f6fb0', '#3d86c8', '#4a5fb0'],
    groups: [{
      items: [
        b('ISO NE Interview Prep', P + 'apps/ISO NE Study Material', 'Documents/ChatGPT/ISO NE Prep'),
        b('LLM Engineering Course', 'Documents/llm_engineering'),
        b('LLM Engineering Lab', 'Documents/llm-engineering-lab'),
        b('Brainstormer OS', P + 'study-platforms/brainstormer'),
        b('AI Education', 'AI Education'),
        b('Claude Masterclass', AA + 'Claude Masterclass Materials', AA + 'Build Personal Agent Materials'),
        b('Study Platforms', AA + 'study-platforms'),
        b('JavaScript Course', P + '1. complete-javascript-course-master'),
        b('Writing', P + 'apps/writing'),
      ],
      lots: ['Reality Loop', 'Learning Pipeline', 'Mastery Tracker'],
    }],
  },
  {
    id: 'amanah', name: 'Amanah City', short: 'Amanah', color: '#c4a24a', pos: [2, 1], cols: 5,
    desc: 'Capital and work, governed as a trust.', roofs: ['#c4a24a', '#c46a2a', '#b8862a', '#a8553a'],
    groups: [
      { district: 'Finance', items: [
        b('Amanah Capital CC', P + 'forge/Amanah-Capital-Command-Center'),
        b('Amanah Ledger', P + 'apps/amanah-ledger'),
        b('Halal Stock Watch', P + 'apps/halal-stock-watch'),
        b('Trading Research', P + 'apps/Trading', 'Desktop/Trading'),
      ], lots: ['Capital Plan Dashboard', 'SBA Payoff Projector', 'Decision Gate'] },
      { district: 'BrightWave', items: [
        b('BrightWave HQ', P + 'forge/Brightwave-AI-Command-Center'),
        b('BrightWave Strategy', AA + 'BrightWave AI', AA + 'docs-and-planning', AA + '100 days of Business AI'),
        b('Call Tracker', P + 'apps/brightwave-call-tracker'),
        b('DM Outreach', P + 'apps/dm-outreach-tracker'),
        b('Threads Scheduler', P + 'apps/threads-scheduler'),
        b('Threads Growth Op', AA + 'brightwave-threads-growth-operator'),
        b('Content Forge', P + 'apps/content-forge'),
        b('Open Carrusel', P + 'apps/open-carrusel'),
        b('Hermes Research', P + 'apps/Hermes'),
        b('Marketing Studio', AA + 'Marketing', AA + 'Short form content', AA + 'design-system', P + 'apps/Sahil - OpenClaw/brightwave content', P + 'apps/Sahil - OpenClaw/email marketing'),
        b('Med Spa Outreach', 'med-spa-outreach'),
        b('Elite Quality Receptionist', P + 'clients/elite-quality-insurance-ai-receptionist'),
        b('The Librarian', P + 'clients/librarian-research-agent'),
        b('Creole STT', P + 'infrastructure/creole-stt'),
        b('Handyman Site', P + 'clients/Handyman'),
      ], lots: [] },
      { district: 'Real Estate', items: [
        b('WDW Acquisition', P + 'Masterclass/wdw-'),
        b('Wholesaling Automation', P + 'apps/Sahil - OpenClaw/Wholesaling Automation', P + 'Sahil - OpenClaw', P + 'Masterclass/Wholesaling'),
        b('Lead Campaigns', P + 'Masterclass/South_Florida_Land_Motivated_Seller_Campaign', 'Palm_Beach_Wholesale_Campaign_01_Code_Violations', P + 'Masterclass/Subject-To-NotebookLM', P + 'Masterclass'),
        b('Caller ID Audit', P + 'caller-id-audit'),
      ], lots: [] },
      { district: 'Career', items: [
        b('JobPilot', P + 'apps/job-search-app'),
        b('Ticket Portal', P + 'apps/ticket-portal'),
        b('Abdar Portfolio', P + 'apps/abdar-portfolio'),
        b('Maya Voice Agent', P + 'apps/maya-voice-agent'),
      ], lots: [] },
      { district: 'Media', items: [
        b('Video Studio', P + 'apps/video-studio'),
        b('Greenscreen Studio', P + 'apps/greenscreen-studio'),
        b('Remotion Studio', P + 'apps/remotion-studio'),
      ], lots: [] },
    ],
  },
  {
    id: 'forge', name: 'The Forge', short: 'Forge', color: '#c44a2e', pos: [1, 0], cols: 5,
    desc: 'Where the tools that build and run your agents are made.', roofs: ['#a8442e', '#6a6a78', '#8a3a2a'],
    groups: [{
      items: [
        b('Guild Hall'), // no folder: the Guildmaster deploys roster agents from here
        b('Forge Portal', P + 'forge/portfolio/forge-portal', P + 'forge'),
        b('Agent Hub', P + 'apps/agent-hub'),
        b('Claude Skills', P + 'forge/claude-skills', '.claude/skills'),
        b('AI Gov Dashboard', P + 'apps/ai-gov-dashboard'),
        b('Model Forge', P + 'apps/model-forge'),
        b('BlindBench', P + 'apps/blindbench'),
        b('Requirement Forge', P + 'apps/requirements-app', P + 'apps/Requirements App'),
        b('AppShelf', P + 'apps/appshelf', P + 'apps/appshelf-cursor'),
        b('Personal OS', 'personal-os'),
        b('Hermes Agent', '.hermes'),
        b('OpenClaw', '.openclaw'),
        b('Local AI Stack', 'docker-ai-stack', 'self-hosted-ai-starter-kit', 'gemini'),
        b('Vendor Repos', P + '_vendor'),
        b('Image to PDF', P + 'Image to PDF converter'),
        b('Lost & Found'),
      ],
      lots: [],
    }],
  },
  {
    id: 'wilayah', name: 'Wilayah Town', short: 'Wilayah', color: '#c44a6a', pos: [2, 2],
    desc: 'Stewardship over others. High-risk, so it is gated.', roofs: ['#c44a6a'],
    groups: [{ items: [], lots: ['Wilayah Intake Gate', 'Stewardship Decision Log'] }],
  },
];

export const EDGES: [string, 'N' | 'S' | 'E' | 'W', string][] = [
  ['taqwa', 'N', 'forge'], ['taqwa', 'W', 'ilm'], ['taqwa', 'E', 'amanah'],
  ['taqwa', 'S', 'jasad'], ['jasad', 'W', 'usrah'], ['amanah', 'S', 'wilayah'],
];

export const LOST_AND_FOUND = 'forge:lost-found';
export const GUILD_HALL = 'forge:guild-hall';
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const buildingId = (townId: string, name: string) => `${townId}:${slug(name)}`;

/** Every building with its id and town, flattened. */
export function allBuildings() {
  return TOWNS.flatMap(t => t.groups.flatMap(g => g.items.map(it => ({ ...it, id: buildingId(t.id, it.name), town: t.id, district: g.district }))));
}
