# HANDOFF — Agent Hub

## Where things stand (2026-12-10, v0.6.0)
- App runs locally at http://localhost:3039 via `./start.sh`; registered in Forge Portal (launcher `agent-hub`, card under Amanah).
- Codex (v0.5.x), live: `.env.local` sets `AGENT_HUB_CODEX_MODEL=gpt-6.2-astra` and `AGENT_HUB_CODEX_SANDBOX=read-only` (Agent Hub only; `~/.codex/config.toml` untouched). codex-cli upgraded 0.151 → 0.176 with npm on 2026-12-10; before that every gpt-6.x model was refused (`model_not_found`) and only gpt-5.6-sol answered. Live check after the upgrade: gpt-6.2-astra, gpt-6.2-sol, gpt-6.1-terra → "OK".
- Salma (roster, Codex) keeps her JobPilot assignment and session `01a26179…`. Her first run (gpt-6.2-astra on the old CLI, refused) shows Failed; the audit retry (run `08cf7746`, gpt-5.6-sol, read-only sandbox) completed the five-record audit; a follow-up message (run `6fdf0741`) ran on gpt-6.2-astra, confirmed by the session and shown as such in the Roster Book. JobPilot folder hashed before/after the audit: all 97,345 files identical, git status unchanged.
- Guild Hall (v0.6.0), live in the browser: Travel → Guild Hall → talk to the Guildmaster → Deploy → roster line-up walked in from the back door with specialty tags → → selected Tester → picker (towns with places; Guild Hall and Lost & Found excluded) → The Forge → Agent Hub → typed the task → toast "Tester deployed to Agent Hub", Tester walked out; server: assignment bound to its new session, run started with the persona prompt, reply "deployed". Tester retired afterwards (your agent Salma untouched).
- Verified earlier: world loads; Travel; bike; Claude/Antigravity summon + message; Roster (Scout test, retired); non-localhost Host and header-less POST get 403.
- `npm test`: 38 tests (13 run/attribution + 12 roster + 13 Codex: model flags on new/resume runs, model rejected via events, error only in the log with no answer, no final answer, the real 2026-12-10 log, old Done records re-checked, confirmed-model logic, Roster label). The failure tests fail against the pre-0.5 `runs.ts`.
- Not verified: Gemini/Antigravity confirmed model (not read; they show the requested model or "CLI default"); phone/touch controls; >6 agents per building.

## External blockers
- **Codex runs from Agent Hub are read-only** (`AGENT_HUB_CODEX_SANDBOX=read-only` in `.env.local`) because of the JobPilot audit. Remove that line for Codex agents that should edit files.
- **Gemini agents need an API key.** Gemini CLI 0.42 refuses this Google account's sign-in (IneligibleTierError: "migrate to Antigravity"). To enable: create a key at https://aistudio.google.com/apikey, add `GEMINI_API_KEY=...` to `apps/agent-hub/.env.local`, restart Agent Hub. Verify: summon a Gemini agent in any building; the toast should show its reply (not "refused your Google sign-in"). Verified so far: with a fake key the run reaches "API key not valid", proving the override switches auth. Portal checkout runs from branch `codex/forge-resource-os` (42 commits ahead of `main`); the Agent Hub registration was committed there, matching earlier registrations.

## Next
0. Roster follow-ups: skills per agent; orchestration (agents handing work to each other); persona for adopted sessions (send it as a first message on adopt?).
1. Persist built lots server-side and let a built lot point at a new project folder.
2. Show run output inline in the dialog (today it arrives as a toast).
3. Optional phone access over Tailscale with auth before anything else is exposed.
