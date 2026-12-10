# Changelog

## 0.2.0 — 2026-12-10
- Gemini CLI agents: Gemini sessions appear in their buildings; the summoning terminal can start a Gemini agent; messages resume a Gemini session.
- Gemini runs use GEMINI_API_KEY from .env.local through a run-only settings override (the CLI no longer accepts Google sign-in for individual accounts).
- Clear messages when Gemini refuses sign-in, rejects the key, or doesn't trust a folder.

## 0.1.0 — 2026-12-10
- Agent Valley: 7 towns built from the Forge pillars with every project as a building, joined by 6 routes; region map; mailbox inbox.
- Real agents: Claude Code and Codex sessions from the last 72 hours, placed by working folder, with live state.
- Talk: answer or message an agent (resumes its session headless); summon a new Claude Code or Codex agent from any building's terminal.
- Bike (B), run (Shift), and Travel (T): type a place, town or agent and go straight there.
- Local only: binds to localhost, API refuses other hosts and header-less actions.
