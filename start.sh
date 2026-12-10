#!/usr/bin/env bash
# Agent Hub — local launcher (Forge Portal entry point).
# Local-only by design: it reads Claude Code / Codex session logs on this Mac and can start agents,
# so the server binds to this computer (localhost) and is never deployed.
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-3039}"
if [ ! -d node_modules ]; then
  echo "Installing dependencies from the lockfile…"
  npm ci
fi
echo "Agent Hub → http://localhost:${PORT}"
exec npx next dev --hostname localhost --port "${PORT}"
