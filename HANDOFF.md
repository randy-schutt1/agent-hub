# HANDOFF — Agent Hub

## Where things stand (2026-12-10, v0.3.0)
- App runs locally at http://localhost:3039 via `./start.sh`; registered in Forge Portal (launcher `agent-hub`, card under Amanah).
- Verified: world loads; Travel menu warps into buildings; bike works outdoors; `/api/agents` lists real Claude Code, Codex, Gemini, and Antigravity sessions; summon (`claude -p`) and message (`--resume`, same session) both returned replies; non-localhost Host and header-less POST get 403.
- Not verified: Codex message/summon runs (flags checked against `codex exec --help`, no live run); Antigravity live summon/message runs (`agy` CLI not installed on this Mac yet — flags and JSON envelope verified against official Antigravity CLI headless docs); phone/touch controls; long sessions (>6 agents in one building show only the 6 most recent).

## External blockers
- **Antigravity summon/message needs the Antigravity CLI (`agy`).** Install with `curl -fsSL https://antigravity.google/cli/install.sh | bash` (installs to `~/.local/bin/agy`; shares OS keyring sign-in with Antigravity App, or run `agy` once interactively if prompted). Listing existing Antigravity App conversations already works without `agy`.
- **Gemini agents need an API key.** Gemini CLI 0.42 refuses this Google account's sign-in (IneligibleTierError: "migrate to Antigravity"). To enable: create a key at https://aistudio.google.com/apikey, add `GEMINI_API_KEY=...` to `apps/agent-hub/.env.local`, restart Agent Hub. Verify: summon a Gemini agent in any building; the toast should show its reply (not "refused your Google sign-in"). Verified so far: with a fake key the run reaches "API key not valid", proving the override switches auth. Portal checkout runs from branch `codex/forge-resource-os` (42 commits ahead of `main`); the Agent Hub registration was committed there, matching earlier registrations.

## Next
1. Persist built lots server-side and let a built lot point at a new project folder.
2. Show run output inline in the dialog (today it arrives as a toast).
3. Optional phone access over Tailscale with auth before anything else is exposed.
