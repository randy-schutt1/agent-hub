#!/bin/bash
# Daily routine tick, started by launchd (see scripts/routine.plist.template):
# makes sure Agent Hub is up on localhost, then starts the routine as a scheduled run.
# The run itself happens inside Agent Hub, so its history, report and fallback live there.
# Usage: routine-tick.sh <routine-id>     Log: ~/.agent-hub/routines/tick.log
set -u
ID="${1:?routine id}"
PORT="${PORT:-3039}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
STORE="${AGENT_HUB_HOME:-$HOME/.agent-hub}"
LOG="$STORE/routines/tick.log"
mkdir -p "$STORE/routines"
log() { echo "$(date '+%Y-%m-%d %H:%M:%S %Z') $*" >> "$LOG"; }
up() { [ "$(curl -s -m 20 -o /dev/null -w '%{http_code}' "http://localhost:$PORT/api/routines")" = "200" ]; }

if ! up; then
  log "Agent Hub isn't answering on :$PORT; starting it from $DIR"
  (cd "$DIR" && nohup ./start.sh >> "$STORE/agent-hub.log" 2>&1 &)
  for _ in $(seq 1 60); do sleep 3; up && break; done
fi
if ! up; then log "Agent Hub did not start; $ID skipped (the next run catches up from the last successful search)"; exit 1; fi
res=$(curl -s -m 120 -X POST "http://localhost:$PORT/api/routines" -H 'content-type: application/json' -H 'x-agent-hub: 1' \
  -d "{\"op\":\"run\",\"id\":\"$ID\",\"trigger\":\"schedule\"}")
log "$ID: $res"
