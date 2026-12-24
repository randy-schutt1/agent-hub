# Changelog

## 0.29.0 — 2026-12-24
- **Nasih checks every application JobPilot shows as sent and still open.** He only watched `team/applied.json`, which only Zayd fills when a run submits or confirms a job, and that never happened, so all his runs (Dec 12 to 24) checked 0 applications. The list is now synced from JobPilot at the start of each run.
- **He reads replies with Codex's Gmail connector** (the address applications use) instead of JobPilot's Apply browser, where Google refuses the sign-in. His routine must run on Codex with `maxChecks` 100 and `mailbox` set (in the local store, not in this repo).
- **JobPilot is updated by itself**: an interview, a rejection or an offer moves the job there through JobPilot's local agent route (op `outcome`: forward only, evidence kept on the timeline). Needs JobPilot with that op.
- Codex research runs now switch off connector tools that send, forward or delete.

## 0.28.2 — 2026-12-18
- **Zayd's long runs no longer fail with "fetch failed".** Node's built-in fetch gives up after 5 minutes without an answer, and JobPilot's Autopilot only answers once every form in the run is filled. Agent Hub now makes that call with `node:http`, which only stops at its own 45-minute limit. Before, a 5-job run was recorded as failed while Autopilot kept filling the forms, so the shortlist never updated.

## 0.28.1 — 2026-12-17
- **The Scout's channel registry no longer skips channels that have sermons.** A recording held back only by a limit (this run's cap of transcriptions, over the length limit, length unknown) now counts as `waiting` on its channel, never against it; such a channel stays or becomes active. Before, a new channel was skipped after one empty check instead of two, recordings over the per-run cap weren't recorded at all, and over-length ones counted as empty. Periodic searches still visit a known channel that has recordings waiting. `channels.md` shows a Waiting column.

## 0.28.0 — 2026-12-17
- **Kitab, the cover-letter writer** (routine kind `cover-letters`, Randy 2026-12-17: "read the position, read my resume, create something, and ensure it's written semi-professionally"). For each open or ready job on Basira's shortlist that has no letter yet, he reads the posting (JobPilot's job description), Randy's résumé and three of his approved letters, writes the letter, and rereads it. Agent Hub checks each letter in code (200–360 words, greeting, names the company, no clichés, bullets, long dashes or placeholders; listed jobs only; one per job) and saves it as `~/Documents/JobPilot/Cover Letters/Prepared/<applicationId>.txt`. JobPilot Autopilot (its PR "attach a cover letter written ahead of time") attaches that text instead of writing its own; with no file it writes one as before. The shortlist item records the letter; the job gets a timeline note.
- Order in the daily plan: Nura → Basira → Kitab → Zayd.

## 0.27.1 — 2026-12-12
- **The Kreyòl transcriber no longer fills the Mac's memory.** Whisper fell into repetition loops ("Let me an fè bak" dozens of times) and grew to 24 GB on the GPU, which pushed the Mac into swap and slowed every transcription to a crawl. It now runs on the processor with an output limit per 30 s window, and cuts a phrase repeated more than 3 times in a row. Measured on a 2-minute clip: 0.7 GB and 2.3 min, against 24 GB and 13 min before. `AGENT_HUB_STT_DEVICE=mps` brings back the GPU (6.7 GB, 2.0 min with the limit).

## 0.27.0 — 2026-12-12
- **Scout YouTube-first channel registry & deep / periodic discovery** (`dawah-scout`):
  - Persistent `reference/channels.json` + `.md` tracks every discovered channel (`priority`, `active`, `exhausted`, `skip`) and `queriesTried`. Channels that yield 0 usable videos move to `skip` (after 2 empty checks) and are never re-added.
  - `searchMode: 'deep'` (initial YouTube-first sweep) vs `'periodic'` (skips already-discovered non-priority channels in code and rotates new search queries/strategies to uncover newly active accounts).

## 0.26.1 — 2026-12-12
- **The Scout's Kreyòl transcriber saves as it goes.** It works in blocks of about 2 minutes of audio, each cut at a quiet moment, and saves after every block. A transcription stopped for time (the Mac short on memory) resumes from its last saved block instead of starting over, so a stop loses at most one block. Before, nothing was saved until the end: the first Scout job lost three attempts of 111 minutes each on one sermon.
- An attempt that saved new blocks no longer counts against the 3 tries. While a transcription runs, the job shows how many minutes are saved.

## 0.26.0 — 2026-12-12
- **Unified Roster & Org UI** (press `R`, or open Org from the Guild Hall):
  - **Consistent professional look & dark mode**: Agents, Team, Balance, and Org now share one cohesive modal shell with Org's clean system-font light/dark design language.
  - **Persistent navigation from Org**: Org renders inside the same modal with the fixed **Agents · Team · Balance · Org** header bar, so you can switch back to any tab from Org without closing it.
  - **Profile pictures everywhere** (`components/AgentAvatar.tsx`, `lib/avatars.ts`): circular ringed headshots replace pixel sprites across Agents, Team, Balance, and Org, with 20 new matching studio portraits in `public/org/` covering every active roster agent (plus automatic ringed monogram fallback for new agents).
  - **Multi-project / category Org explorer** (`lib/org-projects.ts`): navigate between **App Development** (Technology Director), **Haitian Dawah** (Qayyim → Research, Strategy, Validation & Quality), **JobPilot**, **Marketing & Growth**, **All Roster**, and any other active project org — keeping overlapping agents visible in every category they belong to.

## 0.25.0 — 2026-12-11
- **Qayyim, the Dawah Director** (`dawah-director`, Claude), completing the 13-agent Haitian dawah curriculum team as lead of Naqib (Research Manager), Mudabbir (Strategy Manager), and Mushrif (Validation Manager):
  - Reads end-to-end Meccan 4-theme coverage (`who-god-is`, `unseen`, `afterlife`, `prophets`), research/strategy/validation status, human-scholar holds, and escalations (`summarizeCurriculum`).
  - Pre-dispatch gate (`filterDirectorPlan`) enforces chain of command (dispatches only `naqib-plan`, `mudabbir-plan`, `mushrif-plan` or messages to the three managers) and module readiness (blocks idle Strategy or scholar-held Validation).

## 0.24.0 — 2026-12-11
- **Mushrif, the Validation Manager** (`dawah-validation-lead`, Gemini / Antigravity `gemini-4-neon-high`), lead of Mutqin, Baligh and Adib:
  - Reads the live validation board (`validationStates`) across the series, separating actionable queues from human-scholar holds (`awaiting-scholar`, `needs-scholar`), escalations (`validation-revise`, `needs-owner`), and published lessons (`lessons/`).
  - Pre-dispatch gate (`filterValidationPlan`) blocks dispatching any validation routine whose input queue is empty (cannot jump the human scholar gate or skip back-check) before passing tasks to `team.ts` dispatch.

## 0.23.0 — 2026-12-11
- **Adib, the Peer Reviewer** (`dawah-peer-review`, Claude): final Kreyòl review after Mutqin's Kreyòl back-check passes (`ready-for-peer-review`).
  - Auto-starts 2 s after a passing back-check; enforces the 6-item checklist (`natural_kreyol`, `pastoral_tone`, `audience_fit`, `glossary_ok`, `spoken_flow`, `scripture_untouched`) in code, refuses Qur'an/hadith quotes from memory, validates section names/quotes on requested changes, and escalates to `needs-owner` after `maxRevisions`.
  - On `approve`, writes `<draft>.peer.json/.md` and publishes the final Kreyòl lesson to `lessons/<id>-<slug>.md/.json` with full provenance (draft, validation, human scholar sign-off, Kreyòl, back-check, peer review). On `revise-creole`, loops back to Baligh and then Mutqin's back-check before reviewing again.

## 0.22.0 — 2026-12-11
- **Provider Balance tab** (Roster Book → **Balance**): view live workload distribution across **Claude Code**, **Codex**, and **Antigravity** (plus **Gemini CLI** when used) with active routine counts, share bars, fallbacks, assignments, and agent defaults.
  - Click any subscription card or project filter to focus the matrix, then edit each agent's default CLI, chat assignment CLI, routine primary CLI, fallback chain (`+ Fallback`, reorder, remove), pause switch, and model inline.
  - One-click **Sync** aligns an agent's assignments and eligible routines to its default CLI.
  - Switching an assignment's chat CLI (`POST /api/roster { op: 'set-provider' }`) preserves prior sessions in `alt` and restores them if you switch back.
  - Configuring a routine (`POST /api/routines { op: 'configure' }`) enforces the `inline` rule in both UI and API: non-inline routines (like JobPilot) block Antigravity (`no Agy`), while inline dawah routines can freely move across all three subscriptions.
- **Antigravity model picker**: `/api/models` now reads `agy models`, and agents support per-CLI Antigravity default models alongside routine-level overrides (`routine → agent default → AGENT_HUB_AGY_MODEL → CLI default`).

## 0.21.0 — 2026-12-11
- **Baligh, the Haitian Creole Linguist** (`dawah-creole`, Claude): transcreates scholar-approved English scripts into spoken Haitian Creole (Kreyòl), using `research/glossary.json` and `reference/vokabile-seed.tsv`.
  - **Human scholar gate enforced:** never starts without a valid `<draft>.scholar.json` matching the draft and validation run; auto-starts 2 s after `POST /api/dawah/scholar` sign-off or a `revise-creole` back-check (up to `maxRevisions`).
  - **Imam-approved Qur'an spliced in code:** verbatim `quran_ht` approved Kreyòl (or scholar `creole_overrides`) is spliced into `[QURAN …]` placeholders by code; unapproved ayahs must stay as placeholders (paraphrasing them or quoting scripture from memory is refused).
  - **Glossary approval:** validates `glossary_reviews` against `research/glossary.json` and marks approved proposals `approved`.
  - Writes `<draft>.ht.json/.md` and auto-triggers Mutqin's Kreyòl back-check 2 s later.

## 0.20.0 — 2026-12-11
- **Mutqin, the Quranic Validator** (`dawah-validate`, Claude): checks every `ready-for-validation` English draft before the human scholar, and back-checks the Kreyòl transcreation after the Creole Linguist.
  - **Approved text from code, never memory:** English Qur'an ayahs are read from `quran-creole-translation-platform/lib/reference/en-saheeh.json` (Saheeh International) and spliced into `<draft>.validated.json/.md` in code. Imam-approved Kreyòl and Uthmani Arabic are read (`GET` only) from Supabase `quran_ht`, strictly filtering to approved statuses (`ai_drafted` and `awaiting_review` are never treated as approved). Any unresolved Qur'an reference and every `[HADITH …]` placeholder stays untouched and flagged. Any Validator output quoting Qur'an or hadith wording not supplied by code is refused.
  - **Human scholar gate:** passing English validation stops at `awaiting-scholar`. No agent writes `<draft>.scholar.json`; sign-off is recorded by the owner (directly or via localhost `POST /api/dawah/scholar` with `x-agent-hub: 1`), requiring exact draft + validation run match and every unresolved reference handled.
  - **Kreyòl back-check:** verifies verbatim match against imam-approved Kreyòl (or scholar `creole_overrides`), rejects unapproved Kreyòl Qur'an paraphrases (`revise-creole`), and holds unapproved ayahs with intact placeholders at `needs-scholar`.

## 0.19.0 — 2026-12-11
- **Org chart of the Technology Director** (Roster Book → **Org**, or the new **Org chart** board in the Guild Hall, or the Guildmaster's menu): Ra'id, Sahil and the 18 roles of the claude-skills org in their departments, each with a headshot.
  - **Active now / Idle / All**: who is working, in which project, for how long and who sent them; everyone else fades back. Click a person for their job, model, what they write and their recent work with each run's result; **Go to the desk** takes you to the session they work for.
  - Read from Claude Code's own logs on this Mac (subagent dispatches and skill calls), last 72 h. Follows the Mac's light or dark setting.
- **Desk visitors**: a dispatched role (Kashif, Mizan…) stands beside the desk of the session that sent it while it works, two at a time (more show as +N), and walks out when it returns. Hover one for its task, time, project, model and what it writes.

## 0.18.0 — 2026-12-11
- **Mudabbir, the Strategy Manager** (`dawah-strategy-lead`, Claude), lead of Murshid and Khatib:
  - **plan**: sees which dossiers the Strategist hasn't read and where each lesson stands (not drafted, awaiting review, revise, ready for validation, needs you), and hands out the Strategy team's work.
  - **review**: starts by itself when a draft lands and judges it against its lesson plan: bridge, every step of the path, the closing question, the Meccan scope, tone, scripture as placeholders. Verdict: ready for the Quranic Validator, or back to the Scriptwriter with changes that name the section and quote it.
  - Agent Hub turns a "ready" into a revise when his own checklist or path says otherwise. After the revisions allowed (1, set in his routine), a draft that still isn't ready goes to you.
  - After each review Agent Hub hands Khatib the next lesson that needs work, so drafting runs on its own until every lesson is ready or waiting on you.
- Khatib redrafts a lesson sent back for revision, with his last draft and the changes asked in his prompt. New drafts now say "awaiting the Strategy Manager's review".

## 0.17.0 — 2026-12-11
- **Khatib, the Scriptwriter** (`dawah-script`, ChatGPT/Codex): drafts the next lesson of the series as an English spoken-word script, from the lesson plan, the findings it rests on and the real sermon excerpts behind them.
  - Scripture goes in only as placeholders (`[QURAN 112:1-4]`, `[HADITH …]`, `[BIBLE …]`); a draft that quotes Qur'an or hadith wording is refused.
  - Agent Hub notes for the Quranic Validator and the Creole Linguist: extra or missing references, avoid-words, length and a missing closing question.
  - Drafts go to the curriculum's `drafts/` folder.

## 0.16.0 — 2026-12-11
- **Murshid, the Dawah Strategist** (`dawah-strategy`, Claude): turns the research dossiers and the team glossary into the series of lessons. Each lesson has its theme, goal, opening bridge, path, Qur'an references (to verify), Bible bridges, friction, cautions, words to use and avoid, the question it leaves, and the findings it rests on.
  - Agent Hub keeps only lessons inside the Meccan Master Plan that rest on real findings, strips words the glossary says to avoid, and keeps every version of the series.

## 0.15.2 — 2026-12-11
- When a locked Antigravity agent tries a shell command or a file edit, it is refused and may answer nothing. The reply now says what was refused instead of coming back blank (seen live: a message asking Rahhal to run `date`).

## 0.15.1 — 2026-12-11
- **Antigravity is locked to search-only**: every Antigravity run Agent Hub starts now runs in plan mode in its sandbox (web search only, no shell, no file edits), whatever starts it: a chat message, a summon, an assignment or a routine. Before, messages and summons ran in Antigravity's default mode, which runs shell commands without asking. `AGENT_HUB_AGY_MODE` is gone. Antigravity agents can't read project files when messaged.

## 0.15.0 — 2026-12-11
- **Naqib, the Research Manager** (`dawah-research-lead`), lead of the dawah research team:
  - His **plan** run reads where research stands and hands out the next round: the Scout with this round's brief, then the analysts after it.
  - His **dossier** starts by itself once every analyst has read a round. It assembles one dossier for the Strategy team: findings by theme with what each rests on, conflicts, gaps and the next Scout brief.
  - Agent Hub drops findings that rest on nothing real, and keeps "strong" only for findings backed by two sources or two analysts.

## 0.14.0 — 2026-12-11
- **Lisan, the Lexicographer** (`dawah-research`, role `lexicographer`): reads the Scout's records and transcripts, with the Vokabilè Islamik Ayisyen seed list and the team glossary so far. He proposes Glossary Entries: what each Kreyòl religious word means to this audience, and whether a dawah lesson should use it, use it with care, or avoid it (and what to use instead).
  - Code keeps evidence only when the quote really contains the word, and checks every seed match against the list.
  - New terms go into the team glossary `research/glossary.json`. Every entry is "proposed" until the Creole Linguist approves it.

## 0.13.0 — 2026-12-11
- **Munsif, the Comparative Theologian** (`dawah-research`, role `comparative-theologian`): reads the Scout's records and transcripts and maps shared ground, divergences, the strongest Christian case, tensions in the text, arguments to avoid and Qur'anic themes.
  - Qur'an and hadith appear as references only, marked "(to verify)" for the Quranic Validator. An Insight that quotes their wording is dropped.
  - A Bible quote must name its translation, or its confidence drops to low.
  - Divergences left without a strongest case are reported.

## 0.12.1 — 2026-12-11
- **Scout retries passing failures**. The first live job lost its records to a 3-hour network outage. Now:
  - A transcription that fails on the network, on memory or by running too long is tried again (3 attempts, 3 minutes apart).
  - An excerpt run that fails for such a reason (including Antigravity's sign-in not refreshing offline) puts the job back to work and runs again, at most twice. Before, the job stayed stuck.
- Transcription works one 30-second window at a time: batches of four reached 24 GB of GPU memory on a 37-minute sermon.
- The Scout's state folder is created before its first lock, so the watcher no longer fails on a fresh store.

## 0.12.0 — 2026-12-11
- **Fahim, the Ethnographer** (`dawah-research`, role `ethnographer`): reads the Scout's newest records and the transcripts behind them (Gemini through Antigravity, everything in the prompt) and writes Insights in the curriculum's format: felt needs, beliefs, rhetorical patterns, bridge points, friction points and sensitivity flags.
  - Agent Hub keeps an Insight only if its evidence exists, and marks it one-source when all its evidence comes from one sermon.
  - New quotes are kept only if they are in a transcript.
  - Each Scout file is read once.

## 0.11.1 — 2026-12-11
- The routine watcher always runs the latest code: after `next dev` reloaded, a watcher started before the reload kept running old code, and the first Scout job's transcriptions waited until it stopped.

## 0.11.0 — 2026-12-11
- **Dawah Scout** (`dawah-scout`, building **Haitian Dawah** in Taqwa): the Haitian dawah curriculum's research Scout. One job is two runs on one conversation:
  - Gemini searches for Haitian sermons through the Antigravity CLI in plan mode and its sandbox (web search only, no files, no shell; your Google sign-in, no API key).
  - Agent Hub opens every link itself with yt-dlp. It reads title, channel, date, length and captions, and transcribes Kreyòl audio with the Kreyòl Whisper model from `creole-stt`, one recording at a time in the background.
  - Gemini then picks excerpts from the transcripts. Code keeps an excerpt only if its words are in the transcript, and saves the transcript's own words and times.
  - Records go to the curriculum's `research/inbox/`. A sermon is never logged twice.
- Routine engine: staged runs (a later stage reports to the team and moves the last-success date), kinds whose prompt carries all inputs can run on Antigravity, and kinds can start every job in a new conversation.

## 0.10.0 — 2026-12-11
- **Applied hand-off**: every application that goes out (Autopilot, or you finishing a filled tab by hand, confirmed by JobPilot from the tab) is recorded once. Basira, the backlog evaluator, is told on her next run, reports JobPilot's status for each and never picks them again.
- **Nasih, follow-ups** (`application-followup`): reads replies from each company in Gmail (JobPilot's Apply browser), says what each means (interview, rejection, assessment, offer), notes replies on the job's timeline and lists what you should change in JobPilot; drafts a follow-up for quiet applications after 7 days (saved to JobPilot, never sent). Replies that need you show in Rashid's Today panel.
- **Scheduled runs and the network**: the daily tick waits up to 5 minutes for the internet; a scheduled or dispatched run that fails on a network error is retried once, 3 minutes later (the 2026-12-11 08:00 plan failed with ENOTFOUND right after the Mac woke).

## 0.9.3 — 2026-12-10
- Nura's runs also get `jobpilot-companies.tsv` (every company tracked in JobPilot with careers URL, industry, location, priority) and every `.md/.txt/.tsv/.json` file in `<store>/routines/<id>/reference/` as `reference-<name>`.
- A benchmark can read its job description from a text file (`file`), used when it has no JobPilot record (for example, a posting saved as a file).

## 0.9.2 — 2026-12-10
- Zayd's report: an item Autopilot lists twice is shown once.

## 0.9.1 — 2026-12-10
- Team digest: a finished task shows as done (its state is saved before the inbox line rebuilds the digest).

## 0.9.0 — 2026-12-10
- **Career team**: agents have a role and a lead (`reportsTo`). A lead hands out work with a JSON block at the end of a planning run or of a reply; Agent Hub checks every task in code (own team only, that agent's routines, not paused, ordered with `after`, limits) and starts only what passes. Plans, an inbox of finished work and a daily digest live in `~/.agent-hub/team/`.
- Routines are now split by kind (`lib/server/kinds/`): `jobpilot-leads` (unchanged), and new `orchestrator-plan` (Rashid), `jobpilot-curate` (Basira shortlists from the Saved backlog), `jobpilot-apply` (Zayd applies through JobPilot Autopilot and submits only what Autopilot reports ready, within a daily cap; can be prepare-only), `outreach-drafts` (Fahd saves drafts to JobPilot Materials; nothing is sent). Routines can be paused.
- Nura only finds jobs: her prompt no longer asks for picks for Zayd.
- UI: hover card on agents (role, lead, last run); Roster Book **Team** tab (org chart, pause switch, the applier's day); talking to a lead opens **Today** (numbers, plan chain, what needs you, ask box). Role and Reports-to fields in the agent form.

## 0.8.1 — 2026-12-10
- Routines: pay minimum can be annual base or hourly (`payTarget`, `payTargetHourly`). Leads whose posted range tops out below it are skipped (were only flagged); Undisclosed pay is kept.
- Leads carry an employment type (full-time, contract with length, contract-to-hire with months to conversion), saved in the JobPilot notes.
- Nura: up to 50 leads per run; search states and contract rules in her brief.

## 0.8.0 — 2026-12-10
- **Routines**: a roster assignment can have a repeatable job with a standing brief (`<store>/routines/<id>/brief.md`, loaded fresh into every run), a run ledger, reports, and a daily schedule. First kind: `jobpilot-leads` (Nura, the JobPilot job search analyst).
- Routine runs are research runs: web search and page reading, file reading, no writes. Codex gets `--search` and a read-only sandbox (whatever `.env.local` says); Claude gets only WebSearch/WebFetch/Read/Glob/Grep; Gemini only its web and read tools. Antigravity is refused (its CLI has no read-only mode that can read files).
- The agent only proposes leads (a JSON block after its report). Agent Hub saves them to JobPilot create-only (GET and POST only; never PATCH/DELETE) as “Saved” records with every brief field in the notes, re-checks duplicates first (requisition ID, then URL, then title), holds LinkedIn/job-board links and unverified leads, reads the records back, and appends the JobPilot links to the report.
- Search window: first successful run looks back 14 days (America/New_York); later runs start 24 h before the last successful search. A failed run (CLI error, no usable lead list, JobPilot unreachable) never moves that date; leads held because JobPilot couldn't be reached are retried next run.
- Fallback CLIs: a scheduled run that fails because its CLI is out of tokens (usage/rate limit) reruns on the next CLI in the routine's list (Codex → Claude → Gemini), in a session kept on the same assignment. Manual runs never switch by themselves.
- Daily schedule: `scripts/install-routine.sh <id> <hour> <minute>` installs a launchd job that runs `scripts/routine-tick.sh` (starts Agent Hub if it isn't running, then starts the run).
- Roster Book: an assignment with a routine shows its schedule, next run and last counts, a **Report** button (latest report) and **Run now** (pick the CLI and model for that run only). Retrying a failed routine run reruns the routine, never the raw prompt.
## 0.7.0 — 2026-12-10
- Model picker for Claude Code, Codex and Gemini when assigning, messaging, summoning, deploying from the Guild Hall, and the new **Retry** of a failed run — in the Roster Book and in the world. Order: this run's choice → the agent's default for that CLI → Agent Hub's default → the CLI's own. A run's choice never changes a default or any CLI's own settings.
- Agents have default models per CLI (Roster Book → Edit). Agent Hub defaults: `AGENT_HUB_CLAUDE_MODEL`, `AGENT_HUB_GEMINI_MODEL` (and the existing `AGENT_HUB_CODEX_MODEL`).
- Codex offers only your account's catalog (`codex debug models`); Claude and Gemini offer models that ran on this Mac plus a custom id.
- Each run shows the model requested (and where that came from) and, once confirmed, the model that ran; a different model shows as “⚠ ran X, not requested Y”. A rejected model fails the run with the CLI's error — nothing switches silently.

## 0.6.0 — 2026-12-10
- Guild Hall in The Forge: talk to the Guildmaster to deploy an agent — your roster lines up with their specialties, you pick one, pick a town and a place, give them their prompt, and they head out (the target's terminal shows “<NAME> ARRIVING”). Also: Recruit (opens the Roster Book's new-agent form) and Who's where.
- Agents have a short specialty, editable in the Roster Book.

## 0.5.1 — 2026-12-10
- Fix: the model a Codex session ran is confirmed even after a long turn (its `turn_context` can sit far before the end of the log; the whole log is read in that case, once per change).
- Fix: the Roster Book message box uses the full row width (it was squeezed to ~35 px).

## 0.5.0 — 2026-12-10
- Codex model setting for Agent Hub only: `AGENT_HUB_CODEX_MODEL` (and optional `AGENT_HUB_CODEX_SANDBOX`) in `.env.local` are passed to `codex exec` and `codex exec resume`; `~/.codex/config.toml` is not touched.
- Fix: a Codex run whose request failed (e.g. the model is refused for a ChatGPT account) or that ended without a final answer is now Failed with Codex's error, not Done. Codex runs use `--json`, and the session id comes from `thread.started`.
- A Codex session whose last turn failed shows as stuck, with the error, in the world and the Roster Book.
- Roster Book: each assignment shows its platform and model, labelled “requested” until the session confirms which model actually ran; a failed run shows “Failed: <error>”; “Read” opens the full last reply.
- In the world: the agent's dialog title shows the model; “Last thing I said” shows the full reply (new `/api/reply`).

## 0.4.0 — 2026-12-10
- Shared roster: named agents with a look, default CLI and persona. One agent can work several projects at once — each assignment has its own CLI session and project context, and appears at a desk in its building under the agent's name.
- Roster Book (R or 👥): create, edit, change look, retire; assign to a project (optional first task); message, go to or end an assignment; adopt a freelancer session.
- A pending assignment shows “<NAME> ARRIVING” on the building's terminal.
- Locked JSON store shared by runs and roster (`lib/server/store.ts`).

## 0.3.0 — 2026-12-10
- Antigravity agents: recent Antigravity conversations appear in their buildings (read-only from `~/.gemini/antigravity/conversation_summaries.db` and `brain/<id>/.system_generated/logs/transcript.jsonl`).
- Summoning terminal can start an Antigravity agent, and messages resume an Antigravity conversation via the supported Antigravity CLI (`agy -p --output-format json [--conversation <id>]`).
- Clear messages when `agy` is not installed yet or needs one-time sign-in.
- Agents summoned through `agy` now appear at a desk (the CLI keeps its own store in `~/.gemini/antigravity-cli`). Desktop-app conversations are shown but answered in the app.
- Fix: a message's progress shows only on the exact agent (provider + session) it was sent to; a summon shows as "summoning" on the building's terminal, never on another avatar.
- Fix: run records can no longer be lost when runs start, finish or fail at the same moment; a run is saved before its CLI starts; an immediate CLI failure is recorded on that run; an unreadable run file is set aside, not overwritten.
- Tests: `npm test` (vitest) with a temporary store and a fake CLI.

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
