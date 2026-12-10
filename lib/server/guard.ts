import 'server-only';

// Agent Hub can start real agents on this Mac, so it only answers requests made from this computer,
// and every action must carry a custom header. Browsers refuse to send custom headers cross-site
// without a CORS preflight, which this app never grants — so other websites cannot trigger runs.
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export function guard(req: Request, action = false): Response | null {
  const host = req.headers.get('host') || '';
  if (!LOCAL.test(host)) return Response.json({ error: 'Agent Hub only answers on this computer.' }, { status: 403 });
  if (action && req.headers.get('x-agent-hub') !== '1') return Response.json({ error: 'Missing x-agent-hub header.' }, { status: 403 });
  return null;
}
