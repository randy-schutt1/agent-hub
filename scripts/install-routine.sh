#!/bin/bash
# Schedule a routine daily with launchd: install-routine.sh <routine-id> <hour 0-23> <minute 0-59>
# Writes ~/Library/LaunchAgents/com.agenthub.routine.<id>.plist and (re)loads it. launchd runs it at
# that local time; if the Mac was asleep then, it runs on wake. It does not run while the Mac is off.
set -euo pipefail
ID="${1:?routine id}"; HOUR="${2:?hour}"; MINUTE="${3:?minute}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
TZNOW="$(readlink /etc/localtime | sed 's#.*/zoneinfo/##')"
echo "This Mac's time zone: $TZNOW (launchd uses it)"
LABEL="com.agenthub.routine.$ID"; PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
mkdir -p "$HOME/.agent-hub/routines"
sed -e "s#__ID__#$ID#g" -e "s#__DIR__#$DIR#g" -e "s#__HOME__#$HOME#g" -e "s#__HOUR__#$((10#$HOUR))#g" -e "s#__MINUTE__#$((10#$MINUTE))#g" \
  "$DIR/scripts/routine.plist.template" > "$PLIST"
plutil -lint "$PLIST"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Loaded $LABEL: daily at $HOUR:$MINUTE $TZNOW → $DIR/scripts/routine-tick.sh $ID"
