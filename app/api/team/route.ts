import { guard } from '@/lib/server/guard';
import { teamOverview } from '@/lib/server/team';
import { finishRoutineRuns } from '@/lib/server/routines';

// GET → the career team today: members (role, lead, last run), today's numbers, the latest plan,
// the inbox, the shortlist and each applier's daily submit count. Read-only.
export async function GET(req: Request) {
  const blocked = guard(req); if (blocked) return blocked;
  await finishRoutineRuns();
  return Response.json(await teamOverview());
}
