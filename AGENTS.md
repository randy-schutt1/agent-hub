# Agent Hub — Agent Valley

A local web app that shows your AI agents as people in a pixel-art world. Each Forge pillar is a town (Taqwa, Jasad, Usrah, Ilm, Amanah, The Forge, Wilayah); each project is a building; your real Claude Code and Codex sessions sit at desks in the building for the folder they work in. Walk, run or bike between towns, or jump anywhere with Travel (T).

## Run
- `./start.sh` → http://localhost:3039 (binds to localhost only). Forge Portal launches it the same way.
- Local only by design: it reads `~/.claude/projects` and `~/.codex/sessions` and can start CLI agents, so it is never deployed and never listens on the network.

## How it works (verified in code)
- `lib/towns.ts` — the single source for towns, districts, buildings, lots and each building's folders (relative to `~`). To move a project, edit this file. A folder ending in `-` matches siblings by prefix.
- `lib/server/sessions.ts` — reads Claude Code (`~/.claude/projects`), Codex (`~/.codex/sessions`), Gemini CLI (`~/.gemini/tmp/<project>/chats`, folder from `.project_root`) and Antigravity logs; reads only the tail/head of each, maps `cwd` → building (longest folder match; worktrees outside a project match by folder name; else **Lost & Found** in The Forge), and infers state: working (recent activity), needs you (turn ended with a question, or a tool call left unapproved), error (API error), idle.
  - Antigravity has two stores. **Desktop app** (`~/.gemini/antigravity/conversation_summaries.db`, opened as an immutable read-only SQLite URI — a plain `-readonly` open fails with SQLITE_CANTOPEN when the app isn't holding its WAL files) — shown with `canMessage: false`, because the CLI can't resume them. **CLI `agy`** (`~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`; that store's DB won't open read-only) — folder from Agent Hub's run records, then `cache/last_conversations.json`; these can be messaged.
- `lib/server/runs.ts` — "Send a message" resumes a session headless (`claude -p --resume <id>` / `codex exec resume <id>` / `gemini -p --resume <id>` / `agy -p --conversation <id> --output-format json`; a new Gemini run gets `--session-id` so it can be resumed); the summoning terminal starts a new one in the building's folder. Runs are saved to `~/.agent-hub/runs.json` after every change and their output to `~/.agent-hub/runs/<id>.out`, so a restart loses nothing.
  - The store is `AGENT_HUB_HOME` (default `~/.agent-hub`). Every change to `runs.json` goes through `withRuns`: an in-process queue kept on `globalThis` (Next bundles each route separately, so module state isn't shared) plus a `runs.lock` file (pid + time; waits up to 5 s; a lock from a dead pid or older than 15 s is broken). A run is recorded **before** its CLI is spawned; the pid is patched in afterwards; a spawn error patches that run by id. Running runs are never trimmed. An unreadable `runs.json` is moved to `runs.json.corrupt-<ts>`, never overwritten.
  - Codex runs use `--json`. A Codex run is Done only when a turn completed with a final answer; an `error`/`turn.failed` event, an `ERROR:` log line, or no answer makes it Failed with Codex's message (`parseCodexOutput`). The session id comes from `thread.started`.
  - A run records `model` = the model Agent Hub asked for. The model that actually ran comes from the session log: for Codex, the `turn_context` of the latest turn whose `task_complete` has no error (`codexTurns` in `sessions.ts`); for Claude, the last assistant message's `model`. The Roster Book shows the run's model as “(requested)” until that confirms it (`lib/models.ts`).
  - Test hooks: `AGENT_HUB_CLAUDE_BIN`, `AGENT_HUB_CODEX_BIN`, `AGENT_HUB_GEMINI_BIN` (and `AGENT_HUB_AGY_BIN`) replace the CLI binaries.
- `lib/attribution.ts` — who a run belongs to. Agent identity = provider + session (`cc:`/`cx:`/`gm:`/`ag:` + session id). A message run carries `agentId` and shows only on that avatar (older records fall back to provider + `sessionId`). A summon belongs to no avatar: it shows as "summoning" on the building's terminal until its new session is discovered.
- `lib/server/guard.ts` — every API answers only Host `localhost`; actions also require the `x-agent-hub: 1` header (blocks other websites).
- `lib/game/engine.ts` — the canvas engine ported from the HTML mockup (`// @ts-nocheck`, excluded from ESLint). React (`components/Game.tsx`, `components/Travel.tsx`) owns the shell; the engine fills the HUD/dialog elements by id.

- **Roster** (`lib/server/roster.ts`, `app/api/roster/route.ts`, `components/RosterBook.tsx`, R key): named agents in `<store>/roster.json` (same locked store, `lib/server/store.ts`). An agent has a name, look (`lib/looks.ts`), default CLI and persona, plus **assignments**: one per project, each with its own CLI session. *Assign* reserves the assignment, then starts a summon whose first prompt is `personaPrompt` (persona + project + task); `/api/agents` and `/api/roster` bind it to the new session when the run reports it (Codex: the oldest unclaimed Codex session in that folder started after the run). *Adopt* turns a discovered session into an assignment. *End*/*Retire* keep sessions running; they show as freelancers again. `decorate` shows assigned sessions with the roster name/look; freelancers can't borrow a roster name. Messages to an assignment go to its own session (persona is in that session's context; adopted sessions never got the persona prompt).

- **Models** (`lib/models.ts` pure; `lib/server/modelpick.ts`; `components/ModelPicker.tsx`; engine `chooseModel`): every run of Claude/Codex/Gemini asks for **the run's own choice → the roster agent's default for that CLI (`models` on the agent) → Agent Hub's default (.env) → the CLI's own default**, recorded on the run as `model` + `modelSource`. The choice is only a command-line flag: it never changes the agent's default, Hub defaults or `~/.codex` / `~/.claude` / `~/.gemini` settings. What actually ran: `ranModel` from the CLI's own report (Claude `modelUsage`, Gemini `stats.models`; never for a failed run — Claude reports its Haiku helper even when the requested model is refused) and the session log (`model` on the agent). A mismatch shows as "⚠ ran X, not requested Y". Pickers (`/api/models`, cached 10 min): **Codex** offers only its account catalog (`codex debug models`, `visibility: "list"`) and the server refuses anything else; if that list can't be read, a custom id is allowed. **Claude / Gemini** can't list account models, so they offer models seen running in this Mac's logs (last 60 days) plus a custom id. Ids must match `isModelId` (no leading `-`). A rejected model fails the run with "<CLI> rejected model “X”: <CLI's error>". **Retry** (`/api/retry`) reruns a failed run (same session/text/assignment) with a model for that retry only; the failed run stays in history.
- **Guild Hall** (`forge:guild-hall`, first building in The Forge; no folder): the Guildmaster's menu deploys roster agents in-world. The line-up shows up to 8 roster agents with their `specialty`; the picker lists only buildings in `deployable` (from `/api/agents`, buildings with a folder on this Mac, cached 60 s) that the agent isn't already in; Deploy calls the roster `assign` op (same as the Roster Book). Code: the `guild hall` section of `lib/game/engine.ts`, the `#pick` panel in `components/Game.tsx`.

## Options (`.env.local`, optional)
- `AGENT_HUB_WINDOW_HOURS` — how far back sessions count as agents (default 72).
- `AGENT_HUB_PERMISSION_MODE` — passed to `claude --permission-mode` for runs started here. Unset = Claude Code's own default (tools that need approval are refused in headless runs).
- `AGENT_HUB_CODEX_MODEL` / `AGENT_HUB_CLAUDE_MODEL` / `AGENT_HUB_GEMINI_MODEL` — Agent Hub's default model per CLI (step 3 of the model order below), passed as `-m` / `--model` / `-m`. Unset = the CLI's own default (e.g. whatever `~/.codex/config.toml` says). Agent Hub never edits the global Codex config. Pick a model with a live check first (`codex exec --json --ephemeral --skip-git-repo-check -m <model> "Reply with exactly: OK"`). Newer models need a current CLI: on 2026-12-10 codex-cli 0.151 got `model_not_found` for every gpt-6.x model on this ChatGPT account, and after `npm i -g @openai/codex@latest` (0.176; `codex` is installed with npm, not Homebrew) gpt-6.2-astra, gpt-6.2-sol and gpt-6.1-terra all answered.
- `AGENT_HUB_CODEX_SANDBOX` — `read-only`, `workspace-write` or `danger-full-access`, passed as `-c sandbox_mode="…"`. Unset = the global config's sandbox.
- `GEMINI_API_KEY` — needed for Gemini agents. Gemini CLI refuses Google sign-in for individual accounts (IneligibleTierError, 2026-12-10), and its own `selectedType` setting outranks the environment, so runs started here also get `GEMINI_CLI_SYSTEM_SETTINGS_PATH` pointing at `~/.agent-hub/gemini-system-settings.json` (API-key auth for these runs only; `~/.gemini/settings.json` is never edited).
- `AGENT_HUB_GEMINI_APPROVAL_MODE` — passed to `gemini --approval-mode`. Unset = Gemini's own default.
- `AGENT_HUB_AGY_BIN` — path to the Antigravity CLI (`agy`) binary. Unset = checks `~/.local/bin/agy`, then `agy` on `PATH`. Install `agy` via `curl -fsSL https://antigravity.google/cli/install.sh | bash` (shares OS keyring sign-in with Antigravity App).
- `AGENT_HUB_AGY_MODE` — passed to `agy --mode` (`accept-edits`, `auto`, `plan`). Unset = `agy`'s own default.
- `AGENT_HUB_AGY_MODEL` — passed to `agy --model`. Unset = `agy`'s own default.

## Checks
- `npx tsc --noEmit`, `npm run lint` and `npm test` (vitest; temp store + `tests/fake-cli.mjs`, never touches real sessions) must pass before a commit.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
