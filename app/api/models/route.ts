import { guard } from '@/lib/server/guard';
import { listModels } from '@/lib/server/modelpick';

// What the model pickers offer per CLI (verified account list for Codex; models seen running here for
// Claude/Gemini, plus a custom id). ?fresh=1 re-checks instead of using the 10-minute cache.
export async function GET(req: Request) {
  const blocked = guard(req); if (blocked) return blocked;
  return Response.json(await listModels(new URL(req.url).searchParams.get('fresh') === '1'));
}
