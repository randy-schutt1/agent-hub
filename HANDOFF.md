# HANDOFF — Agent Hub

## Where things stand (2026-12-17, v0.28.1): first full dawah run, channel registry fixed
- **First end-to-end research round (2026-12-13):** Scout job `a79e0960` → `research/inbox/2026-12-13-scout-0498151e.json` (17 sources, 21 excerpts) → Fahim 26 insights, Munsif 28, Lisan 37 glossary terms → Naqib's dossier (17 findings) → Murshid's series of 9 lessons → Khatib drafted L1–L6, Mudabbir reviewed, Mutqin validated: **L1–L6 wait at `awaiting-scholar`**; L7–L9 not drafted yet. Outputs are uncommitted in the curriculum repo (pipeline data).
- **Transcriber 0.26.1/0.27.1 verified live:** all 8 queued sermons finished; `youtube:pQkEIXzEVjU` (69 min) failed after 3 tries with 34 min saved.
- **Channel registry (PR #38, v0.28.1):** limits (per-run cap, length) count as `waiting`, never against a channel; new channels need 2 empty checks to skip. `reference/channels.json` repaired and merged (curriculum `38ec03c`): 155 channels (5 priority, 150 active) incl. 134 from an Antigravity app search (`reference/channel-candidates.json`, every URL and channel id checked with yt-dlp; 3 dropped) and its 110 searches in `queriesTried`.
- **Known gap:** in `searchMode: 'periodic'`, `fetchCandidates` drops every known non-priority channel with nothing waiting, including the 134 never-mined ones. The Scout runs in `deep` (default), where this doesn't apply.
- **Google Drive** (`Haitian Dawah Curriculum`, brightwaveai@gmail.com): today's outputs uploaded by hand on 2026-12-13 (research/inbox, research/dossiers, glossary, series, drafts/L1–L6 `.md`); registry as `reference/channels-2026-12-17.*` (the Drive connector can't overwrite files it didn't create). Nothing syncs automatically.

### External blockers
- **Scholar sign-off for L1–L6:** write `<draft>.scholar.json` or `POST /api/dawah/scholar` (see AGENTS.md); Baligh's Kreyòl starts by itself after.
- **Antigravity CLI sign-in:** the 2026-12-13 15:36 excerpt run failed with "authentication failed or timed out" (agy printed a Google sign-in link). The next run worked; if it recurs, run `agy` once in a terminal and sign in.

## Where things stand (2026-12-12, v0.27.0): Scout YouTube-first channel registry + deep / periodic discovery
- **Built (`v0.27.0`, PR #35):** `dawah-scout` now maintains `reference/channels.json` + `.md` in the curriculum folder (`mergeChannels` / `formatChannelsMd` in `lib/scout.ts`, `fetchCandidates` in `lib/server/scout.ts`). Tracks `priority`, `active`, `exhausted`, and `skip` channels plus `queriesTried`; channels yielding 0 usable recordings move to `skip` after 2 empty checks and are never re-added. `searchMode: 'deep'` (default) sweeps YouTube broadly; `'periodic'` skips already-discovered non-priority accounts in code and rotates fresh Kreyòl/French/diaspora queries.
- **Seeded:** `~/projects/writing/haitian-dawah-curriculum/reference/channels.json` + `.md` (`5d2e69b`) with 21 channels (5 priority, 8 active, 8 skip from batch `a79e0960`). `reference/` in Google Drive (`1r-e-UBMKS4mzmbMQnHzWhAzSoQj95bp1`) has the other 5 standard reference files; `channels.md`/`.json` hit the Drive plugin's per-minute project quota during upload (upload with `gdrive mutate upload` once quota resets).

## Where things stand (2026-12-12, v0.26.0+): Haitian Dawah live test + centralized Google Drive folder
- **Live orchestration test passed:** Retried persona runs for Baligh (`7e556197`), Adib (`f0e94ac0`), and Qayyim (`e9b34200`) — all 13 agents now have bound chat sessions. Ran `qayyim-plan` (`03fb8060`) → dispatched `naqib-plan` (`9a9e73e7`) → dispatched `rahhal-scout` + `fahim-ethnography`/`munsif-theology`/`lisan-glossary` (`after: 0`), where `rahhal-scout` cleanly held because batch `a79e0960` is still transcribing. Fixed Claude trailing `SessionEnd` hook log parsing in `runs.ts` (PR #33).
- **Centralized Google Drive folder (`brightwaveai@gmail.com`):** `Haitian Dawah Curriculum` (`1waMQNwqlJyCWj9Cwt6rlEDHMVlJZwYtF`) with subfolders `lessons` (`1Gf6B6BGnrlDcNl82fFsGRaJK1yxgFZUO`), `research` (`1qfnggdYtYEPXovC_vzY5bieVXMykvWMl`), `strategy` (`1Pv3EAflALLw6H0nKp9qmrrLJ3JA2CMdR`), and `drafts` (`1pSccLN9W9RcHh8KXpxgqUVZDs0thZ1Gc`). Note: the `gdrive` CLI is an Antigravity plugin shim (not available to the standalone `next dev` server outside Antigravity), so Drive uploads run from Antigravity sessions (or `/schedule`) unless Google Drive for Desktop / standalone credentials are added later.

## Where things stand (2026-12-12 morning, v0.26.0): Unified Roster & Org UI, profile pictures everywhere, multi-project Org navigation
- **Built**: Unified the `R` Roster modal (`components/RosterBook.tsx`, `components/OrgChart.tsx`, `components/TeamView.tsx`, `components/BalanceView.tsx`, `app/globals.css`) to match Org's clean light/dark professional look with a persistent **Agents · Team · Balance · Org** header bar (fixing navigation back from Org).
  - **Profile pictures everywhere** (`components/AgentAvatar.tsx`, `lib/avatars.ts`): circular ringed headshots across all four tabs; added 20 matching 256×256 studio portraits in `public/org/` so all 24 roster agents and 20 Technology Director org people have studio headshots (with cached ringed-monogram fallback for future agents).
  - **Multi-project Org switcher** (`lib/org-projects.ts`): switch inside **Org** between **App Development**, **Haitian Dawah** (Qayyim at root over Naqib / Mudabbir / Mushrif), **JobPilot**, **Marketing & Growth**, **All Roster**, and any active project — supporting overlapping agents cleanly.
- **Verified**: `tsc`, `eslint`, all Vitest suites (including `tests/org-projects.test.ts`), and live browser verification across all 4 tabs and Org categories.

## Where things stand (2026-12-11 night, v0.25.0): Dawah Director (Qayyim) — 13-agent Haitian Dawah team complete
- **Qayyim** `e2dc6b13` (roster, Claude, default `claude-opus-5-5`; owner's pick), assignment `4803856a` in Haitian Dawah. Top of the 13-agent org (`reportsTo: (none)`); **Naqib** (`234111d6`), **Mudabbir** (`4b25c41b`), and **Mushrif** (`867b356f`) now report to him (`reportsTo: e2dc6b13`).
  - Routine `qayyim-plan` (`dawah-director`, `maxTasks` 4, `maxCreoleRevisions` 2): reads Scout records, dossiers, Murshid's unread dossiers, and `validationStates()` across `strategy/series.json`; reports Meccan 4-theme coverage (`who-god-is`, `unseen`, `afterlife`, `prophets`), module readiness, human-scholar holds, and owner escalations.
  - Pre-dispatch gate (`filterDirectorPlan`): enforces chain of command (routine tasks may target only `naqib-plan`, `mudabbir-plan`, `mushrif-plan`; messages only the three managers) and module readiness (blocks idle Strategy or scholar-held Validation).
  - **Not verified live yet:** persona run `27523ce2` hit Claude's 5-hour usage limit (`resets 11pm (America/New_York)`), so Qayyim's chat session isn't bound yet (same as Baligh `a052e78f` and Adib `9673761f` — Retry those three runs after 11 PM ET; all routines use `freshSession: true`). `qayyim-plan` has not run live on real drafts yet (covered by `tests/dawah-director.test.ts`).

## Where things stand (2026-12-11 night, v0.24.0): Validation Manager (Mushrif)
- **Mushrif** `867b356f` (roster, Antigravity `gemini-4-neon-high`; owner's pick), assignment `fda3425c` in Haitian Dawah. Persona run `9a1dab3c` (`gemini-4-neon-high`) answered in character and edited no files. **Mutqin** (`d7d49c2f`), **Baligh** (`0fe1c988`), and **Adib** (`e1bf3397`) now report to him (`reportsTo: 867b356f`). Mushrif's `reportsTo` will be set once the Director (Agent #13) is built.
  - Routine `mushrif-plan` (`dawah-validation-lead`, `maxTasks` 6, `maxCreoleRevisions` 2): reads the live validation board via `validationStates()`, separates actionable queues from human-scholar holds (`awaiting-scholar`, `needs-scholar`) and escalations, and blocks dispatching any validation routine whose input queue is empty (`filterValidationPlan`, enforced in code before `team.ts` `dispatch` so no plan can bypass the human scholar gate).
  - **Not verified live yet:** `mushrif-plan` on real drafts (no drafts yet; covered by `tests/dawah-validation-lead.test.ts`).

## Where things stand (2026-12-11 night, v0.23.0): Peer Reviewer (Adib)
- **Adib** `e1bf3397` (roster, Claude, default `claude-opus-5-5`), assignment `006cabd7` in Haitian Dawah. `reportsTo` will be set once the Validation Manager is built.
  - Routine `adib-peer-review` (`dawah-peer-review`, `maxRevisions` 2): starts by itself 2 s after Mutqin's Kreyòl back-check passes (`ready-for-peer-review`). Enforces the 6-item checklist (`natural_kreyol`, `pastoral_tone`, `audience_fit`, `glossary_ok`, `spoken_flow`, `scripture_untouched`), refuses Qur'an/hadith quotes from memory, validates change section names/quotes, writes `<draft>.peer.json/.md`, and publishes approved lessons into `lessons/<id>-<slug>.md/.json` with full provenance. On `revise-creole`, loops back to Baligh and then Mutqin's back-check (escalates to `needs-owner` at `maxRevisions`).
  - **Not verified live yet:** persona run `9673761f` failed with Claude's 5-hour usage limit (`resets 11pm (America/New_York)`), so Adib's chat session isn't bound yet (Retry `9673761f` after 11 PM ET; his routine uses `freshSession: true`). `adib-peer-review` has not run live on a real back-checked lesson yet (covered by `tests/dawah-peer.test.ts`).

## Where things stand (2026-12-11 night, v0.22.0): Provider Balance tab (Claude, Codex, Antigravity)
- **Built**: Roster Book → **Balance** tab (`components/BalanceView.tsx`, `lib/balance.ts`) to balance roster agents, assignments and routines across Claude Code, Codex, and Antigravity (plus Gemini CLI).
  - Top subscription cards show active routine share, fallbacks, assignments, and agent defaults; click any card or project to filter.
  - Inline controls save immediately: agent default CLI + per-CLI model, assignment CLI (`POST /api/roster { op: 'set-provider' }`, preserving prior sessions in `alt`), routine primary CLI + fallback order + pause switch + model (`POST /api/routines { op: 'configure' }`, enforcing `inline` before allowing Antigravity), plus one-click **Sync**.
  - `/api/models` now includes Antigravity (`agy models`), and `ModelPicker` works across all 4 CLIs.
- **Verified**: `tsc`, `eslint`, all Vitest suites (including `tests/balance.test.ts`), and browser check on a scratch copy of `~/.agent-hub` (filtering, `no Agy` guard, inline primary/fallback/model edits updating live counts).

## Where things stand (2026-12-11 night, v0.21.0): Haitian Creole Linguist (Baligh)
- **Baligh** `0fe1c988` (roster, Claude, default `claude-opus-5-5`), assignment `7d50ba52` in Haitian Dawah. `reportsTo` will be set once the Validation Manager is built.
  - Routine `baligh-creole` (`dawah-creole`, `maxRevisions` 2): starts by itself 2 s after `POST /api/dawah/scholar` sign-off or a `revise-creole` back-check from Mutqin. Never starts without a passing `checkScholarApproval` on `<draft>.scholar.json`; refuses to run if `quran_ht` is unreachable for lessons with Qur'an refs.
  - Reads `research/glossary.json` and `reference/vokabile-seed.tsv`, splices verbatim imam-approved `quran_ht` Kreyòl (or scholar `creole_overrides`) into `[QURAN …]` placeholders in code, keeps unapproved ayahs as `[QURAN …]` placeholders, approves real glossary entries in `research/glossary.json`, writes `<draft>.ht.json/.md`, and schedules `mutqin-backcheck` 2 s later.
  - **Not verified live yet:** persona run `a052e78f` failed with Claude's 5-hour usage limit (`resets 11pm (America/New_York)`), so Baligh's chat session isn't bound yet (Retry `a052e78f` after 11 PM ET; his routine uses `freshSession: true`). `baligh-creole` has not run live on a real scholar-approved draft yet (covered by `tests/dawah-creole.test.ts`).

## Where things stand (2026-12-11 night, v0.20.0): Quranic Validator (Mutqin) + human scholar gate
- **Mutqin** `d7d49c2f` (roster, Claude, default `claude-opus-5-5`; owner's pick), assignment `dad9e584` in Haitian Dawah. Persona run `54efff9a` (`claude-opus-5-5`) answered in character and edited no files. `reportsTo` will be set once the Validation Manager is built.
  - `mutqin-validate` (`dawah-validate`, mode `english`): starts by itself 2 s after Mudabbir marks a draft `ready-for-validation`. Code fetches Saheeh International English (`quran-creole-translation-platform/lib/reference/en-saheeh.json`) and Uthmani Arabic + imam-approved Kreyòl status (`quran_ht`, `GET` only, approved statuses only), checks Mutqin's report (refuses any Qur'an/hadith wording quoted from memory), splices approved English Qur'an text in code into `<draft>.validated.json/.md`, keeps unresolved Qur'an refs and all `[HADITH …]` placeholders intact and flagged, and stops at `awaiting-scholar`.
  - **Human scholar gate**: `<draft>.scholar.json` beside the draft (never written by any agent). Owner records sign-off directly or via `POST /api/dawah/scholar` (`Host: localhost:3039`, `x-agent-hub: 1`); `GET /api/dawah/scholar` lists every lesson's validation stage. Requires `approved: true`, exact `draft` filename + `validationRun` match, and every unresolved ref handled in `resolved_refs` or `removed_refs`.
  - `mutqin-backcheck` (`dawah-validate`, mode `back-check`): runs only after the human scholar gate is open and a Kreyòl transcreation (`<draft>.ht.json`) exists; checks verbatim match against imam-approved Kreyòl in `quran_ht` (or scholar `creole_overrides`), rejects unapproved Kreyòl Qur'an paraphrases (`revise-creole`), and holds unapproved ayahs with intact placeholders at `needs-scholar`.
  - **Not run live yet**: `mutqin-validate` on a real `ready-for-validation` draft (no drafts yet), `POST /api/dawah/scholar` on a real draft (`GET /api/dawah/scholar` verified live returning `{"lessons":[]}`), and `mutqin-backcheck` on a real Kreyòl transcreation (waiting on Agent #10, Haitian Creole Linguist).

## Where things stand (2026-12-11 night, v0.19.0, branch `feat/org-chart`): org chart + desk visitors
- **Built** (Phase 5 of the Technology Director org): org chart panel (Roster Book → Org, Guild Hall board, Guildmaster menu) and desk visitors, from round 2 of the mockup (`docs/mockups/org-chart-mockup-2.html`) and round 1's screens 2–3.
- **Verified** on a worktree dev server (port 3041, scratch `AGENT_HUB_HOME`) with this Mac's real logs: Active/Idle filters, light and dark, a profile with real results, Go to the desk, the Guild Hall board, visitors (Hakam, Ammar, Imad) with hover cards. tsc, lint and all 145 tests pass.
- **Not verified**: a visitor walking in or out while you watch (seen only already standing, and gone after finishing); the board on a phone.
- **Known limits**: a dispatch with no `finished` flag that goes quiet for 15 min (a long tool call) shows as stopped until it writes again. "Sent by" falls back to the session's name when the Sahil/Ra'id skill call is older than the last 2 MB of a long log.
- **Open**: persona refresh for Bayan, Imad, Ammar and Mizan in claude-skills (separate branch, owner sees it before merge).

## Where things stand (2026-12-11 night, v0.18.0): dawah research team (Naqib), Strategy team (Mudabbir, Murshid, Khatib)
- **Mudabbir** `4b25c41b` (roster, Claude, default `claude-opus-5-5`; owner's pick), assignment `5b732c4b` in Haitian Dawah. Murshid and Khatib report to him. His persona run answered correctly: nothing to hand out until the first dossier.
  - `mudabbir-plan` (mode plan): Run now to hand out the Strategy team's work.
  - `mudabbir-review` (mode review, `maxRevisions` 1, `nextDraft` on): starts by itself when a draft lands. Writes `<draft>.review.json/.md` beside it, then hands Khatib the next lesson that needs work. So once Khatib's first run starts (the watcher below), drafting and reviews continue through the whole series without anyone: about one Codex draft and one Claude review per lesson, plus a redraft for each lesson sent back. A draft still not ready after 1 revision becomes `needs-owner`. To stop the chain: pause `mudabbir-review` or set `nextDraft: false`.
  - Not run live yet on a real draft.
- **Khatib** `fe65dde6` (roster, Codex, Hub default model), assignment `bf032622` in Haitian Dawah.
  - Routine `khatib-scripts` (`dawah-script`, 12 minutes): one lesson per run, the first in series order that has no draft or was sent back. Writes curriculum `drafts/<lesson>/`.
  - Not run live yet: a watcher in this session runs him once Murshid's first series exists.
- **Murshid** `62a2d0ab` (roster, Claude, default `claude-opus-5-5`), assignment `3aa92850` in Haitian Dawah. Reports to Mudabbir.
  - Routine `murshid-strategy` (`dawah-strategy`): reads all dossiers, the team glossary and the current series. Writes curriculum `strategy/series.json` plus versions in `strategy/series/`.
  - Not run live yet: a watcher in this session runs him after Naqib's first dossier.
- **Naqib** `234111d6` (roster, Antigravity, `gemini-4-neon-high` — owner's pick over Claude), assignment `16937de8` in Haitian Dawah. Rahhal, Fahim, Munsif and Lisan report to him.
  - `naqib-plan` (mode plan): Run now to hand out the next research round (Scout with a brief, analysts after it).
  - `naqib-dossier` (mode dossier): starts by itself when all three analysts have read a round. Writes curriculum `research/dossiers/`.
  - Neither has run live yet. The first dossier should follow the first round's three analyses; a watcher in this session reports it.
- **Antigravity locked (v0.15.1–0.15.2)**: every Antigravity run (message, summon, assignment, routine) is `--mode plan --sandbox`.
  - Verified live 2026-12-11 19:40 ET: a message asking Rahhal to run `date` was refused (`denied_actions: Bash`) and he said so. The curriculum folder was unchanged.
  - Antigravity agents can't read project files when messaged.
- **Lisan** `3e7d8820` (roster, Antigravity), assignment `ee5fde72` in Haitian Dawah.
  - Routine `lisan-glossary` (`dawah-research`, role `lexicographer`, `gemini-4-neon-high`).
  - Seed list: curriculum `reference/vokabile-seed.tsv` (246 entries from Vokabilè Islamik Ayisyen). Team glossary: curriculum `research/glossary.json` (created on his first run).
  - Not run live yet: a watcher in this session starts him (with Fahim and Munsif) when the Scout's records land.
- **Munsif** `f29f3a70` (roster, Antigravity), assignment `0046f424` in Haitian Dawah.
  - Routine `munsif-theology` (`dawah-research`, role `comparative-theologian`, `gemini-4-neon-high`). Not scheduled; not run live yet.
  - A watcher in this session starts it when the Scout's records land, next to Fahim's.
- **First Scout job (`a79e0960`) hit a network outage (about 15:00–18:00 ET; youtube.com didn't resolve)**:
  - 3 audio downloads failed.
  - Antigravity couldn't refresh its sign-in, so the excerpt run `4de4f537` failed ("authentication failed or timed out"). The sign-in worked again afterwards: checked live at 19:05.
  - One transcription ran out of MPS memory (batch 4 reached 24 GB). One hit its 153-minute limit.
  - Fixed in v0.12.1: retries for passing failures, batch size 1. The job resumed by itself after the merge: retry 1, 5 transcriptions re-queued at 19:10 ET.
  - A watcher in the session that did this work starts Fahim's first run when the Scout's records land in `research/inbox/`. If that session is gone: Roster Book → Fahim → Run now.
- **Fahim** `f891ad3d` (roster, Antigravity): Ethnographer of the Haitian dawah curriculum.
  - Assignment `e4829b9d` in Haitian Dawah. Routine `fahim-ethnography` (kind `dawah-research`, role `ethnographer`, `gemini-4-neon-high`, reads `rahhal-scout`'s records, max 2 new excerpts per source). Not scheduled.
  - Not run live yet: it needs the Scout's first file in `research/inbox/`, which waits on the first Scout job's transcriptions.
- **Rahhal** `62b61374` (roster, Antigravity): Scout of the Haitian dawah curriculum.
  - Assignment `496749f1` in the new **Haitian Dawah** building (Taqwa → `~/projects/writing/haitian-dawah-curriculum`). His persona run answered in character and changed no files.
  - Routine `rahhal-scout` (kind `dawah-scout`): model `gemini-4-neon-high`, 20 candidates, 2 per pastor, 6 transcriptions of ≤90 min, 3 excerpts per source. Not scheduled; Run now only. Run brief at `~/.agent-hub/routines/rahhal-scout/brief.md`.
- **First live job**: search run `789db959`, job `a79e0960`.
  - Gemini proposed 20 candidates; 17 opened as real recordings. 2 had usable French auto-captions; 6 Kreyòl sermons were queued for transcription; 9 were skipped (limit, length, or French without captions).
  - The first transcript (6 min sermon) took 8.5 min on MPS (≈1.4× the recording). It is readable but noisy (e.g. "bonondye" for "Bondye").
  - The rest were still transcribing at handoff. Expected ~5 h for ~3.4 h of audio, then the excerpt run starts on its own and writes `research/inbox/<date>-scout-<run>.json/.md` in the curriculum folder.
- **Found live and fixed (v0.11.1)**: after `next dev` reloaded, the old watcher interval kept running pre-reload code, so the job's transcriptions sat queued until it stopped. The interval now calls the latest tick.
- **Verified live**:
  - Antigravity in `--mode plan --sandbox` offers only `search_web` and refuses shell; it said so rather than inventing URLs.
  - Its links are Google grounding redirects that resolve to real YouTube watch URLs.
  - A Kreyòl sermon's only original YouTube caption track was auto-English, and its "ht" track a machine translation of that.
- **Not verified live yet**: the excerpt run and the quote check on real transcripts; the 3× timeout on a real stalled transcription.
  - Earlier on 2026-12-11 the transcriber could not load while Ollama's llama-server held ~13 GB and swap was full. Covered by the timeout path in tests only.

## Where things stand (2026-12-11, v0.10.0): Zayd rules, applied hand-off, follow-ups
- **JobPilot (PR #12, merged; checkout `fix/applied-date-on-status-change` fast-forwarded to it, not pushed)**:
  - **Salary**: the posting's top above `salaryMinimum` → top − $10K (range top − $15K / top − $5K), never below the minimum. The answer bank `salaryMinimum` was raised $125,000 → $140,000, and `targetSalaryRange` set to "$140,000+" (was "$130,000 - $140,000") (local `data/answer-bank.json`).
  - **Pending list**: every field left for Randy goes to the answer bank's pending list.
  - **Workday sign-in**: account per employer site; password in the macOS Keychain ("JobPilot Workday"); sheet without passwords at `~/Documents/JobPilot/Workday Accounts.csv`.
  - **`confirm` op**: a job finished by hand in a filled tab moves to Applied.
- **Agent Hub (PR #12)**:
  - `team/applied.json` hand-off: Zayd → Basira (backlog evaluator) and Nasih.
  - **Nasih** `cca60929`: follow-up agent, Claude, reports to Rashid, routine `nasih-followup` (`application-followup`; 7 days to the first follow-up; max 5 drafts, 10 checks).
  - Rashid's brief includes Nasih (earlier copy `brief.md.before-0.10.0`).
  - The tick waits for the internet; network failures retry once after 3 minutes.
- **2026-12-11 08:00**: Rashid's scheduled plan failed with ENOTFOUND right after wake (no fallback for network errors then). That is the reason for the network fix. Nothing ran this morning.
- **Live checks (10:02 ET)**:
  - Zayd on Codex failed: Codex usage limit until **Dec 17, 8:50 AM**.
  - Zayd rerun on Claude (`e1069564`): success. The `confirm` call reached JobPilot (200); DMS and GoodLeap are still open in their tabs, so still needs-you.
  - JobPilot's Apply browser is **not signed in to Gmail**; Google refused the application account on this profile (see External blockers).
- **Not verified live**:
  - Workday account creation / sign-in (no Workday job shortlisted yet).
  - The salary rule on a real form.
  - Nasih's Gmail reading (blocked, see below) and his drafts.
  - The network wait/retry at a real 8:00 wake.

## Earlier (2026-12-10 late, v0.9.2): career team
- **Team (live in `~/.agent-hub/roster.json`)**, all assigned to JobPilot (Amanah) with their own sessions:
  - **Rashid** `1af5c9a1`: Career orchestrator. Claude, session `24edcf8b…`.
  - **Fahd** `ee24f786`: Hunter lead, outreach. Claude, `c9948a87…`. Reports to Rashid.
  - **Nura** `40f174e5`: job scout. Codex, `01a261fd…`. Reports to Fahd.
  - **Basira** `2139b7d1`: job curator. Codex, `01a2632a-5802-7cf3…`. Reports to Fahd.
  - **Zayd** `1a979f96`: application specialist. Codex, `01a2632a-5802-7b21…`. Reports to Fahd.
- **Routines** (briefs in `~/.agent-hub/routines/<id>/brief.md`):
  - `rashid-plan` (orchestrator-plan): Claude → Codex.
  - `nura-jobpilot` (unchanged search).
  - `basira-curate` (max 5 picks): Codex → Claude.
  - `zayd-apply` (max 5 per run, cap 5 submits a day, **`submit: false`, prepare only**): Codex → Claude.
  - `fahd-outreach` (max 5 drafts, last 7 days): Claude → Codex.
- **Nura's brief**: no longer asks her to pick for Zayd (the earlier copy is `brief.md.before-0.9.0`).
- **Schedule**: only `com.agenthub.routine.rashid-plan` runs, daily at 08:00 ET. Rashid hands out Nura → Basira → Zayd → Fahd with `after`. Nura's own plist was booted out and moved to the Trash; her routine shows schedule disabled.
- **Verified live (2026-12-10 22:35 ET)**: a message to Rashid ("hand Basira her shortlist only") came back with a dispatch block. The plan (source: message) started Basira's `basira-curate`; run `18c47c20` (gpt-6.2-astra) shortlisted 2 of 682 Saved jobs:
  - Digital Media Solutions, AI Enablement Lead
  - GoodLeap, Director, Servicing AI & Strategic Projects

  It wrote 2/2 JobPilot timeline notes and a report with reasons, résumé angles and the jobs it passed over. The inbox and digest were written; the digest showed the task as still "started", which is fixed in 0.9.1.
- **Zayd live (run `5b19d28a`, prepare only)**: both postings checked live; Autopilot filled both and stopped; nothing submitted. Both **need Randy**:
  - DMS (Paylocity): address, county, state and a job end date are missing from JobPilot's answer bank (Autopilot added them to its pending list).
  - GoodLeap (Lever): Autopilot couldn't find the application form.

  The tabs stay open in JobPilot's Apply browser while JobPilot keeps running.
- **Not verified live**:
  - Rashid's scheduled 8:00 plan.
  - Nura dispatched by a plan.
  - A Zayd submit (off).
  - Fahd's drafts.

  All are covered by `tests/career-team.test.ts` (fake CLI, fake JobPilot DB, fake Autopilot).

- **Codex model (2026-12-11): gpt-6.1-terra everywhere, never gpt-6.2-astra** (Randy's rule). `.env.local` `AGENT_HUB_CODEX_MODEL=gpt-6.1-terra` (running server's /api/models confirms hubDefault terra), and every roster agent with a Codex default (Nura, Rashid, Fahd, Basira, Zayd, Nasih) has `models.codex = gpt-6.1-terra`; no agent or routine names astra. Codex hit the ChatGPT usage limit on 12-11; Randy is resetting it. Terra answered a live check on 12-10; re-check after the reset with `codex exec --json --ephemeral --skip-git-repo-check -m gpt-6.1-terra "Reply with exactly: OK"`.
- Run `6e14bf68` (12-11, 14 days, new reference inputs): 7 added, all UnitedHealth Group/Optum (mostly product director/VP), 15 skipped, 9 held (4 strong matches held only for unstated employment type: EnergyHub, McKesson, 2× Sanofi). Nura: 32 JobPilot records.
- **Nura, late 2026-12-10 (v0.9.3)**: 14-day reruns under the new scope. Run `641baf6b` (strict brief) added 3; run `d45f021a` (loosened brief: wider role titles, gaps flagged not skipped) added 18 (11 of them banks: Citi ×6, Capital One ×4, SMBC, against `avoidIndustries` in JobPilot's answer bank). Nura has 25 JobPilot records. After that: her brief skips the answer bank's avoid industries (incl. banking), clearance and AI-sales roles, and pure engineering roles; each run now also gets `jobpilot-companies.tsv` (tracked companies with careers URLs) and `reference-jobpilot-search-notes.md` (from `~/.agent-hub/routines/nura-jobpilot/reference/`: preferences, past search rules, model roles, search segments, verification tips from JobPilot's apply log and docs). Metro Elevator's benchmark now reads the full JD (`benchmarks/metro-elevator.txt`, from ~/Downloads/AI Business Solutions Lead (1).docx). Not yet run with these inputs (next: Rashid's 8:00 plan). The 11 bank leads are still Saved in JobPilot.

## Earlier state (2026-12-10, v0.8.0)
- **Nura** (roster id `40f174e5`, Job search, default CLI Codex; defaults Codex gpt-6.2-astra, Claude claude-sonnet-5-5) is assigned to JobPilot (assignment `2f3f5bff`, Codex session `01a261fd…`). Her routine `nura-jobpilot` (Daily job search) has the full standing brief at `~/.agent-hub/routines/nura-jobpilot/brief.md`; ledger, reports and per-run inputs are in the same folder. Fallback order Codex → Claude → Gemini (automatic only for scheduled runs that fail on usage/rate limits).
- First run `03dc366b` (started 17:06 ET by `launchctl kickstart` of the daily job, so trigger "schedule"; finished 21:21 ET, ~4 h 15 m, ~3.9 M input tokens mostly cached): success, window Nov 26 00:00 → Dec 10 17:06 ET. 4 added to JobPilot as Saved/source Nura (Softdocs AI Enablement Manager, Digital Media Solutions AI Enablement Lead, NextEra Strategic Projects Lead, InStride Director AI Capability Solutions), 13 skipped, 5 held (American Express Sunrise hybrid, Opensity, WAI, AmTrust, Oracle). Read back 4/4; JobPilot went 772 → 776 records, all four `created_at == updated_at`; they show on the hosted Pipeline and record pages. Session confirmed gpt-6.2-astra. Verified in her Codex session: web_search (search + open_page on Lever/Greenhouse/Paylocity/Workday/Oracle portals), reads of the JobPilot snapshot, ledger, résumé and benchmark files; shell network is blocked by the read-only sandbox (curl failed), so only Agent Hub writes to JobPilot.
- Scope change (v0.8.1, 2026-12-10 evening): up to 50 leads per run (another agent curates the backlog); locations = U.S. remote open to, or hybrid/on-site in, MA, NC, TN, SC, GA, FL, VA, WV, KY, CT, TX, IL, OH; pay minimum $140k/yr base or $70/hr (below-minimum ranges skipped by Agent Hub, Undisclosed kept); full-time, or contract / contract-to-hire with ≥6 months before conversion. Routine: `maxLeads: 50`, `payTargetHourly: 70`. Previous brief kept nowhere else (diff in the session); JobPilot's answer bank still says salaryMinimum $125,000 / hourly $85 (used by Autopilot forms, not by Nura).
- Daily schedule: launchd `com.agenthub.routine.nura-jobpilot` at 08:00 local (Mac is America/New_York) → `scripts/routine-tick.sh` (starts Agent Hub if :3039 is down). Next run Fri Dec 11, 8:00 AM EST. The Mac must be on and logged in; asleep at 8:00 → runs on wake; off → skipped, and the next run catches up from the last successful search.
- Roster Book → Nura → JobPilot row: routine line (schedule, next run, last counts), **Report** (latest report), **Run now** (CLI + model for that run only).
- Not verified live: a real Claude or Gemini fallback run of the routine (Claude's web fetch worked in a separate headless test; fallback logic covered by tests with fake CLIs); a run at the actual 8:00 trigger time.
- App runs locally at http://localhost:3039 via `./start.sh`; registered in Forge Portal (launcher `agent-hub`, card under Amanah).
- Codex (v0.5.x), live: `.env.local` sets `AGENT_HUB_CODEX_MODEL` (gpt-6.1-terra since 2026-12-11; was gpt-6.2-astra) and `AGENT_HUB_CODEX_SANDBOX=read-only` (Agent Hub only; `~/.codex/config.toml` untouched). codex-cli upgraded 0.151 → 0.176 with npm on 2026-12-10; before that every gpt-6.x model was refused (`model_not_found`) and only gpt-5.6-sol answered. Live check after the upgrade: gpt-6.2-astra, gpt-6.2-sol, gpt-6.1-terra → "OK".
- Salma (roster, Codex) keeps her JobPilot assignment and session `01a26179…`. Her first run (gpt-6.2-astra on the old CLI, refused) shows Failed; the audit retry (run `08cf7746`, gpt-5.6-sol, read-only sandbox) completed the five-record audit; a follow-up message (run `6fdf0741`) ran on gpt-6.2-astra, confirmed by the session and shown as such in the Roster Book. JobPilot folder hashed before/after the audit: all 97,345 files identical, git status unchanged.
- Guild Hall (v0.6.0), live in the browser: Travel → Guild Hall → talk to the Guildmaster → Deploy → roster line-up walked in from the back door with specialty tags → → selected Tester → picker (towns with places; Guild Hall and Lost & Found excluded) → The Forge → Agent Hub → typed the task → toast "Tester deployed to Agent Hub", Tester walked out; server: assignment bound to its new session, run started with the persona prompt, reply "deployed". Tester retired afterwards (your agent Salma untouched).
- Verified earlier: world loads; Travel; bike; Claude/Antigravity summon + message; Roster (Scout test, retired); non-localhost Host and header-less POST get 403.
- Models (v0.7.0), live: test agent Picker (Claude, default claude-sonnet-5-5) → assign with per-run claude-haiku-5-5 → ran haiku (source run) → message with no choice → ran sonnet (source agent) → message with claude-nope-9 → Failed "Claude rejected model “claude-nope-9”: There's an issue with the selected model…" → Retry with haiku → done; agent default still sonnet. Codex: gpt-5.6-sol refused before starting (not on the account list); gpt-6-luna ran, session confirmed gpt-6-luna. ~/.claude/settings.json and ~/.gemini/settings.json untouched; ~/.codex/config.toml last changed 15:15, before these runs. Picker retired. Gemini still can't run (no API key), so its picker is custom-id only.
- `npm test`: 53 tests (13 run/attribution + 12 roster + 13 Codex + 15 models: order run→agent→Hub→CLI, safe ids, flags on the command line, what ran vs requested, silent-switch shown, rejected model, failed run confirms nothing, per-run pick leaves the agent default untouched, Retry, Codex catalog only, custom id when the catalog can't be read).
- Not verified: Gemini/Antigravity confirmed model (not read; they show the requested model or "CLI default"); phone/touch controls; >6 agents per building.

## External blockers
- **Scout transcription needs free memory**: the Kreyòl Whisper model (~3 GB on MPS) did not load while Ollama's llama-server was holding ~13 GB. If a Scout job's transcriptions fail with "stopped after N min", quit Ollama and Run now again. Verify: the job's report lists "machine-transcript" sources.
- **Gmail isn't signed in in JobPilot's Apply browser** (Randy retries in a few days, decided 2026-12-11). Nasih can't read replies, and Workday sites that confirm accounts by email stop for Randy.
  - Why: Google refuses sign-in inside the automated Apply browser. In a normal Chrome on the same profile, the application account (answer bank `email`) got Google's "Couldn't sign you in … a device Google doesn't recognize" (2026-12-11 19:20 ET). brightwaveai@gmail.com did sign in there but is not the application address; Randy then signed out of all accounts, so the profile has no Google account now.
  - Steps: quit Autopilot's Chrome (only its pid: `pgrep -fl "user-data-dir=$HOME/.jobpilot/browser-profile"`, the one with `--disable-field-trial-config`), then open a normal Chrome on the same profile with the same keychain flags (without them Autopilot can't read the cookies): `open -na "Google Chrome" --args --user-data-dir="$HOME/.jobpilot/browser-profile" --use-mock-keychain --password-store=basic https://mail.google.com`. Randy signs in with the application address, waits for the inbox, quits with ⌘Q. Never change Autopilot's automation flags to get past Google.
  - Fallback if Google keeps refusing: Randy forwards the application address to brightwaveai@gmail.com (Gmail settings, his own step) and signs brightwaveai into the profile; forwarded mail keeps the original sender.
  - Verify: `curl -s -H 'x-agent-hub: 1' "http://127.0.0.1:3004/api/autopilot/inbox?q=newer_than:1d"` returns `"signedIn":true` and `account` names the application address. Note: the inbox route and the Workday verification step open `/mail/u/0/` (the first signed-in account).
- **Codex usage limit until Dec 17, 8:50 AM.** Nura, Basira and Zayd start on Codex. Dispatched/scheduled runs fall back to Claude on the quota error; runs started by hand need "Run now → Claude". Nothing to do; verify after Dec 17 that runs start on Codex again.
- (Resolved 2026-12-10 22:40 ET) JobPilot's checkout (`fix/applied-date-on-status-change`) was fast-forwarded to `main` (0 own commits; 3 new from main incl. the route; not pushed; its uncommitted `.claude/` edits and untracked HANDOFF.md untouched). JobPilot lint + 345 tests pass; started with `./start.sh` on 127.0.0.1:3004; `status` op → `{"ok":true}`, no header → 403.
- **Turning on Zayd's submitting** (after one good prepare-only report): set `submit: true` on `zayd-apply` (`POST /api/routines {op:'save', routine:{…, submit:true}}`, or edit `~/.agent-hub/routines.json`).
- **Gemini fallback for Nura needs `GEMINI_API_KEY`** (same steps as below). Until then a fallback chain stops after Claude. Antigravity is deliberately not a fallback: its CLI's plan mode refuses to read files and its default mode runs shell commands without asking (tested 2026-12-10), so it can't run read-only. Verify after adding the key: Roster Book → Nura → Run now → Gemini.
- **Codex runs from Agent Hub are read-only** (`AGENT_HUB_CODEX_SANDBOX=read-only` in `.env.local`) because of the JobPilot audit. Remove that line for Codex agents that should edit files.
- **Gemini agents need an API key.** Gemini CLI 0.42 refuses this Google account's sign-in (IneligibleTierError: "migrate to Antigravity"). To enable: create a key at https://aistudio.google.com/apikey, add `GEMINI_API_KEY=...` to `apps/agent-hub/.env.local`, restart Agent Hub. Verify: summon a Gemini agent in any building; the toast should show its reply (not "refused your Google sign-in"). Verified so far: with a fake key the run reaches "API key not valid", proving the override switches auth. Portal checkout runs from branch `codex/forge-resource-os` (42 commits ahead of `main`); the Agent Hub registration was committed there, matching earlier registrations.

## Next
0. Roster follow-ups: skills per agent; persona for adopted sessions (send it as a first message on adopt?). Orchestration shipped in 0.9.0 (career team).
0a. Career team later phases: Strategist (Hakim: market + salary scan into JobPilot Market Intel, skill gap), Coach (Nasih: interview prep packs, follow-up chaser, weekly scorecard), Librarian (Hafiz: proof of work, impact, content). "Identity Manager" still needs Randy's definition.
1. Persist built lots server-side and let a built lot point at a new project folder.
2. Show run output inline in the dialog (today it arrives as a toast).
3. Optional phone access over Tailscale with auth before anything else is exposed.
