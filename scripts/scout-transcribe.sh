#!/usr/bin/env bash
# Download one recording's audio and transcribe it with the Kreyòl Whisper model (infrastructure/creole-stt).
# Usage: scout-transcribe.sh <url> <dir>
# Writes <dir>/transcript.json (through a temp file, so it is complete or absent) and deletes the audio after.
# Started by Agent Hub's Scout (lib/server/scout.ts), one at a time. A rerun reuses a finished download and the
# transcriber resumes after the last block it saved (<dir>/transcript.json.partial.json), so a stopped run loses at most one block.
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
url=$1; dir=$2
PY=${AGENT_HUB_STT_PYTHON:-$HOME/projects/infrastructure/creole-stt/.venv/bin/python}
YTDLP=${AGENT_HUB_YTDLP_BIN:-yt-dlp}
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$dir"

done_audio() { ls "$dir"/audio.* 2>/dev/null | grep -v -E '\.(part|ytdl)$' | head -1; }
if [[ -z "$(done_audio)" ]]; then
  echo "[scout] downloading audio $(date '+%F %T')"
  "$YTDLP" --no-update -q --no-playlist -f "bestaudio[ext=m4a]/bestaudio" -o "$dir/audio.%(ext)s" "$url"
fi
audio=$(done_audio)
[[ -n "$audio" ]] || { echo "[scout] no audio after download" >&2; exit 1; }
echo "[scout] transcribing $(basename "$audio") $(date '+%F %T')"
# the model is cached by creole-stt; offline keeps a slow network from hanging the load
HF_HUB_OFFLINE=1 "$PY" "$here/transcribe-kreyol.py" "$audio" "$dir/transcript.json"
rm -f "$dir"/audio.*
echo "[scout] done $(date '+%F %T')"
