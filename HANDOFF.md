# HANDOFF — Agent Hub

## Where things stand (2026-12-10, v0.6.0)
- App runs locally at http://localhost:3039 via `./start.sh`; registered in Forge Portal (launcher `agent-hub`, card under Amanah).
- Verified: world loads; Travel menu warps into buildings; bike works outdoors; `/api/agents` lists real Claude Code, Gemini and Antigravity sessions (no Codex sessions in the last 72 h on 2026-12-10); Claude summon + message returned replies; Antigravity (`agy` 1.5.28) summon → reply "summoned", new conversation placed at a desk in Agent Hub, message to an existing agy conversation → reply "attributed" on that agent only; non-localhost Host and header-less POST get 403.
- Roster (v0.4.0), live: created test agent Scout → assigned to Agent Hub (Claude) → summon bound to its new session, shown in the world as Scout → message to that assignment answered "Scout" (persona kept); duplicate assign and same-project adopt refused; Scout retired afterwards (roster empty). Roster Book screenshot checked; no console errors.
- Guild Hall (v0.6.0), live in the browser: Travel → Guild Hall → talk to the Guildmaster → Deploy → roster line-up walked in from the back door with specialty tags → → selected Tester → picker (towns with places; Guild Hall and Lost & Found excluded) → The Forge → Agent Hub → typed the task → toast "Tester deployed to Agent Hub", Tester walked out; server: assignment bound to its new session, run started with the persona prompt, reply "deployed". Tester retired afterwards (your agent Salma untouched).
- `npm test`: 37 tests (12 Codex from v0.5.0 + 13 run/attribution + 12 roster) (attribution, overlapping runs, two module copies sharing the queue, immediate spawn failure, old history, unreadable file, lock wait/stale). Removing the locking makes 3 of them fail, so they do catch the bug.
- Not verified: Codex message/summon runs (flags checked against `codex exec --help`, no live run); the pending-summon marker on the terminal in the browser (summons finished in ~3 s; covered by tests); replying to desktop-app Antigravity conversations from Agent Hub (deliberately disabled: the CLI keeps a separate store); phone/touch controls; long sessions (>6 agents in one building show only the 6 most recent).

## External blockers
- **Gemini agents need an API key.** Gemini CLI 0.42 refuses this Google account's sign-in (IneligibleTierError: "migrate to Antigravity"). To enable: create a key at https://aistudio.google.com/apikey, add `GEMINI_API_KEY=...` to `apps/agent-hub/.env.local`, restart Agent Hub. Verify: summon a Gemini agent in any building; the toast should show its reply (not "refused your Google sign-in"). Verified so far: with a fake key the run reaches "API key not valid", proving the override switches auth. Portal checkout runs from branch `codex/forge-resource-os` (42 commits ahead of `main`); the Agent Hub registration was committed there, matching earlier registrations.

## Next
0. Roster follow-ups: skills per agent; orchestration (agents handing work to each other); persona for adopted sessions (send it as a first message on adopt?).
1. Persist built lots server-side and let a built lot point at a new project folder.
2. Show run output inline in the dialog (today it arrives as a toast).
3. Optional phone access over Tailscale with auth before anything else is exposed.
