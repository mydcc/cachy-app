# AGENTS.md

Cachy is a local-first web app for crypto traders (position size calculator, risk management, trade journal, real-time market data via Bitunix/Bitget). Code flows into a trading engine managing real money: precision and verification before speed. This file is the single source of truth for all coding agents.

## Setup

```bash
npm install
npx playwright install   # required before npm run test:e2e
npm run dev              # builds WASM via scripts/build_wasm.sh
npm run build            # production build incl. WASM
npm run check            # svelte-check (on demand; CI verifies PRs)
npm test                 # Vitest unit + component tests
npm run test:e2e         # Playwright E2E
```

- **WASM:** `technicals-wasm/` via `scripts/build_wasm.sh`. Without Rust, committed `static/wasm/` artifacts are kept and the build still succeeds. Include the script in cloud sandbox setup; it rebuilds when a toolchain is present.
- **Component tests:** mounting a Svelte component requires a `*.component.test.ts` file. It runs in the `components` Vitest project — the only place `svelte` resolves to its browser build (`mount()` throws from the server entry). Never set `resolve.conditions: ["browser"]` globally: it flips `$app/env`'s `browser` to true, sends `technicalsService` down its Worker path and fails two passing tests. `npm test` runs both projects. Example: `src/components/shared/TpSlList.refusal.component.test.ts`.
- **Playwright E2E:** robust selectors (`getByRole`, `getByText`); `expect(locator).toBeVisible()` instead of fixed timeouts.

## Testing

Implement first, then verify — no test loops mid-task. Test changed behavior with the cheapest run covering it, always through `scripts/run-lowpri.sh` (`taskset` affinity ≤ half cores, `ionice -c 3`, `nice -n 19`; Vitest workers default max 2 in `vite.config.ts`):

```bash
bash scripts/run-lowpri.sh npx vitest run --project=unit src/services/tradeService_placeOrder.test.ts  # one file (~10s cold)
bash scripts/run-lowpri.sh npx vitest run src/components/<path>/<name>.component.test.ts              # one component test
bash scripts/run-lowpri.sh npx vitest run --project=unit src/services/tradeService                    # folder/pattern
npm run test:changed   # changed files only (git-based)
npm run test:unit      # pure-logic unit project only
```

Rules:
- Full suite (`npm test`, 300+ files) and project-wide `npm run check` are delegated to GitHub Actions CI; run locally only when explicitly requested. At most 2 parallel Vitest processes, each via `run-lowpri.sh`.
- Non-code changes (docs, markdown, shell scripts, root configs): no tests, no `npm run check`.
- Money/exchange/risk paths (position size, risk calculations, signature/crypto logic, `decimal.js` precision, Local-First boundary): always test + human review + green CI before merge.
- Reuse existing test suites; add tests only for genuinely new behavior.
- Mutation tests and experimental copies stay outside the indexed tree (`/tmp/opencode`): mutate in batches on a scratch copy, never rewrite tracked files in `src/` iteration by iteration.
- Prove a new RED test fails for the reason you mean: green-before-fix means a typo, a selector nothing carries, or an assertion that cannot fail (the last two look like real guards). Check the failure message names the code path; before shipping, confirm it turns red without the fix. Optional-chained queries (`host.querySelector(sel)?.click()`) hide this best. Add a test-only anchor first, watch it fail, then rely on it.

Before every push:

```bash
bash scripts/sync-develop.sh   # fetch + rebase onto origin/develop; exit 1 = conflicts, 2 = commit/stash first (only when behind), 3 = on base branch
# resolve conflicts, run relevant targeted tests
git push --force-with-lease
```

Task complete = targeted tests for changed code pass; CI checks the full suite. Push review fixes to the same PR; never open a new PR without instruction.

## Repository structure

- `src/services/` — API/WebSocket services (Bitunix/Bitget), calculation logic; tests alongside (`*.test.ts`).
- `src/stores/` — Svelte 5 rune stores (`*.svelte.ts`); tests alongside.
- `src/components/` — UI components (alerts, inputs, layout, results, settings, shared).
- `src/lib/` — calculator core (`calculator.ts`), utilities, types.
- `src/routes/` — app shell (`+page.svelte`/`+layout.svelte`) and `[[lang]]/(seo)/` pages (academy, changelog, guide, privacy, whitepaper). New UI strings always in both `src/locales/locales/{de,en}.json`.
- `server/` — SpacetimeDB module.
- `technicals-wasm/` — WASM module for indicator calculations.

## Architecture boundaries

Local-First Data Classes (see `docs/adr/0001-local-first-boundary.md`):
- **Class A (never leaves device):** Journal, Settings, API keys/secrets, presets, private notes, trade drafts. Stored in `localStorage`, plus IndexedDB for the journal and the device key with the credentials encrypted under it — both on-device; do not claim "localStorage only" about secrets. Never send to a server, not even telemetry, crash reports or debug logs. Exception: API keys as credentials of user-initiated exchange requests via proxy.
- **Class B (may reside server-side):** currently only Global Chat (SpacetimeDB, `server/spacetimedb/`), and only if all four hold: opt-in and default off; authenticated (no anonymous access); minimal (no Class A data, not even as metadata); non-essential (Calculator, Journal, Risk Management work completely without server). Every new Class B feature needs its own ADR. Moving a field from Class A to B is a `BREAKING CHANGE:`.
- **Class C (public market data & derived analytics):** prices, klines, news, sentiment. May reside anywhere but never next to a user identity; what symbols someone watches is user data. See `docs/adr/0004-spacetimedb-data-scope.md`.
- **Core runs without server** (`docs/adr/0003-edition-boundary.md`): core code (Calculator, Risk Engine, Journal, Presets, Notes, Settings, exchange integrations, indicators and their UI) never imports from `src/lib/spacetimedb/` or `src/services/cloudService.ts` — not behind a flag, not in a try/catch. Server features are modules behind an interface.

Planning & documentation:
- `docs/README.md` is the map: why (`docs/VISION.md`), where (`docs/ARCHITECTURE.md`), when (`docs/MILESTONES.md` → `docs/ROADMAP.md`), what is worked on (`docs/backlog/INDEX.md`), what cannot change (`docs/adr/`), what needs a human decision (`docs/TODO.md`).
- Link, never duplicate: one fact lives in exactly one file.
- New task → backlog entry from `docs/backlog/templates/`; `npm run backlog:check` validates front matter. `docs/backlog/INDEX.md` (`backlog.generated.*`) is generated on demand and untracked — run `node scripts/backlog-index.mjs` to read it; never commit it.
- New decision constraining future work → ADR (`docs/adr/template.md`), not a paragraph elsewhere.
- Architecture overview: `docs/architecture/cachy-architecture.dataflow.html` (JSON next to it is the source of truth; regenerate with `npm run arch`). Read it before touching services, exchange integrations or data flows, and update the diagram in the same PR when your change moves data between device, cloud or exchanges.

## Coding standards

- **Svelte 5 runes only** (legacy syntax forbidden): `export let x` → `let { x } = $props()`; `$: x = …` → `$derived(…)`/`$effect(…)`; `createEventDispatcher` → callback props (`onclick`); `<slot>` → snippets (`{#snippet …}`). Every `$effect` registering listeners/subscriptions must return a cleanup function.
- **Financial data:** `decimal.js` for all prices, amounts and balances; native `number` forbidden for financial values. Boundary and rationale (indicator/display math stays f64): `docs/adr/0021-decimal-money-boundary-display-stays-f64.md`.
- **Theming:** no hardcoded colors (`#ffffff`, …); use CSS variables (`var(--bg-primary)`, …) or paired classes from `src/themes.css` (`.bg-accent-paired`, `.bg-success-paired`, `.bg-danger-paired`, `.bg-warning-paired`, `.hover-bg-accent-paired`).
- **Performance:** no heavy computations (sort/filter/map) directly in template `{#each}`; prepare with `$derived`.
- **Iframe & 3D metaverse protection (non-negotiable):**
  - Never set `Cross-Origin-Embedder-Policy` (COEP), neither `credentialless` nor `require-corp` — it breaks cross-origin iframes (Unity Metaverse `space.cachy.app`, embedded news articles, …).
  - `Permissions-Policy` must delegate permissions needed by the 3D Metaverse (`space.cachy.app`) and embedded views (camera, microphone, xr-spatial-tracking, display-capture, fullscreen, autoplay, accelerometer, gyroscope, clipboard-write, encrypted-media, picture-in-picture, web-share, geolocation). Never restrict them to empty `()`.
  - `Content-Security-Policy` `frame-src` must allow `'self'`, `https://space.cachy.app`, `https://s.cachy.app`, `https:`, `blob:`, `data:`.
- Do not delete code of unclear purpose. Leave copyright headers and metadata untouched. Remove `console.log` debug statements only on explicit instruction.

## Tools & MCP

Gortex and jCodeMunch are required MCP servers — both mandatory for every agent. If one cannot answer, that is an integration failure to report, not a route to a workaround. (`opencode.json` also registers the `svelte` docs server; useful, not mandatory.)

**Server start failures are environment problems, not config changes.** MCP servers inherit PATH from the OpenCode server process (under systemd often `/usr/local/bin:/usr/bin`). `NotFound: ChildProcess.spawn` means the binary is missing there: fix the launch environment (drop-in with `Environment="PATH=%h/.local/bin:%h/.npm-global/bin:/usr/local/bin:/usr/bin"`, `daemon-reload`, restart). Keep bare commands in `opencode.json` — absolute paths move the failure to other machines and publish a contributor's home layout (#4569). Verify via `PATH` in `/proc/<server-pid>/environ`, not your own shell.

**Gortex** — all code navigation, exploration, impact analysis and graph queries.
- Session start: `gortex__onboarding` (or `/gortex-guide`).
- Use `gortex__explore`, `search`, `read`, `relations`, `trace`, `analyze` for navigation; `gortex__change(operation:"impact")` before any mutation. Slash commands: `/gortex-explore`, `/gortex-debug`, `/gortex-impact`, `/gortex-refactor`, `/gortex-pr-review`, …
- After switching branches, re-orient before the next call; never wait on a stale generation. On the first edit in a fresh worktree, verify the `files[].path` prefix in the Edit response. Abort a freshness-guaranteed call that waits > 5 minutes; drop the wait, not the exactness.
- **Substituted answers:** `read`, `explore` and `search` have returned payloads from an earlier task (including unrelated alert/chart symbols in two worktrees, 2026-09-28) that look authoritative. Refuse the substitution, do not route around the tool:
  - Re-issue asking for an exact match. `require_exact: true` is documented in freshness options but not exposed in current tool schemas — a schema rejection means a missing field, not a broken tool; check whether your version accepts it.
  - For worktrees, pass `view: {kind: "worktree", checkout_id}` and check the response names the view you asked for. No exactness field in the envelope = unverified; report it rather than reading meaning into it (envelope keys move between versions).
  - A re-issued `localize` after a completed contract replays the same payload; repetition is not confirmation.
  - Still unanswered → Gortex integration failure: report it. A bypass is forbidden.
- **A known path is not a bypass:** direct reads of an exact path are correct. The refusal applies only when a graph tool answers a navigation question with someone else's neighbourhood. Verify graph-tool claims about code before acting on them.
- **Store hygiene** — keeps generations and store growth bounded. The store file never shrinks (freed pages are reused); there is no reset routine:
  - Linked worktrees are automatic checkouts: never `gortex track` them. After `git worktree add`, run `gortex repos reconcile <abs-main-checkout>` and `gortex repos explain-view <abs-worktree>`. Gortex CLI resolves relative paths against the daemon's cwd, not yours — pass absolute paths.
  - Edit in batches; wait for the write receipt before the next batch. Do not edit a checkout while its generation is building.
  - Before an edit batch, if WAL is at/over the 256 MB mark, new `failed` generations appeared, or the build lane has been held > 5 min: stop stacking edits, poll drain ≤ 10 min (60 s), then report a blocker.
  - Fast interactive answers with queueing background builds are the pause signal, not a cue to add more edits.
  - Hand off and close the session between major tasks; a day-long session holding leases blocks retirement for everyone.
  - Open MCP sessions hold generations. Close sessions you no longer use. If `retiring` in `gortex daemon status` does not fall after that, report it; restarting the OpenCode server or the daemon is a human decision.
  - After work stops, `retiring` must drain to 0 within minutes. If it does not, check in this order: WAL size (`store.sqlite-wal`, over the 256 MB retirement mark pauses deletion), `leases`, open sessions (close unused ones).
  - Before changing Gortex config, check the key's scope in Gortex `docs/configuration.md`. Daemon-only keys (`views.*`, `semantic.*`) in the repo `.gortex.yaml` are ignored; an unknown-key warning means the change did nothing — revert it. Daemon settings live on the machine, not in this repo.
  - On failed generations or `file changed while index mutation`: stop editing, read `gortex daemon status`, then `gortex repos reconcile <abs-main-checkout>`.
  - Never delete, reset or vacuum the store; `gortex store` only offers `cleanup-backup`.

**jCodeMunch** — code analysis, action routing, semantic understanding.
- Session start: `order { "action": "resolve_repo", "args": { "path": "." } }` to confirm the index; if unindexed: `order { "action": "index_folder", "args": { "path": "." } }`.
- `route { "query": "your task in a sentence" }` picks the action; `menu { "query": "…" }` discovers actions; `jcodemunch_guide` is the full catalogue.
- Prefer `route`/`order` over grep/Glob/find for code understanding; never fall back to raw file search (integration failure, same as Gortex).
- After editing files: `order { "action": "register_edit", "args": { "paths": ["<edited-file>"] } }` (skip when PostToolUse hooks reindex automatically).

**Subagent models:** start review subagents explicitly with model `opencode/muse-ember-1.1-free#high`, and every other subagent with `opencode-go/muse-ember-1.1#xhigh`, in every harness (OpenCode native and Claude/other agents spawning through MCP subagent tools), also when continuing an existing session. Never omit the model parameter: omitted means the calling session's model, not the agent's configured model — OpenCode agent definitions (`opencode.jsonc` `agent`/`agents`, `~/.config/opencode/agents/*.md`) only default OpenCode-native spawning and are bypassed by MCP-bridge calls. This replaces `opencode-go/deepseek-v4.1-flash#max`. Verify by sampling recent transcripts: any subagent call without an explicit model is a rule violation, no matter what the agent config says.

## Decision rule: protect the money first

Whenever deciding an approach, default, failure mode or trade-off, ask first which option protects the user's money best — it wins. Speed, convenience, simplicity, UX and smaller diffs are subordinate and only break ties between equally money-safe options.
- When a failure could mean trading on or refusing to act, refuse (fail closed). Never guess a fill, cancel, balance or price; never place against a book that is not current.
- Never book, drop or replace money-relevant data by default. Where data cannot settle the question, the trader decides explicitly and the data is kept until then.
- State the money consequence of each option in the plan or ADR. An option costing possible double booking / lost fill / unprotected exposure needs a human decision, not an agent default.

## Autonomy & scope

Default: act. Reversible and cheap → do it, then report. Research, analysis, drafts, refactors inside scope, testing an API: execute first. Ask first only for what reaches an audience (publish, send, post, share), cannot be undone (delete, force-push, schema migration, breaking changes), or is expensive (infrastructure, project-wide refactors).
- Done means done: deliver everything asked; if one part is blocked, finish the rest and name the specific blocker in one sentence.
- When unsure: follow existing code patterns; ask if it affects money paths, public API or migrations; prefer reversible decisions.
- Suited to autonomous cloud sessions: tests, i18n parity (DE/EN), docs/backlog maintenance, isolated behavior-preserving refactors, dependency updates, accessibility fixes.
- Never merge autonomously without thorough human review: position size/risk calculations, signature/crypto logic for exchange requests, `decimal.js` precision, Local-First boundary. Such PRs need human review + green CI + tests before merging to `develop`.

## Git, worktrees & lifecycle

Every agent works in its own session worktree — never directly in the shared checkout (parallel agents otherwise collide on branches, uncommitted changes and reindex-on-edit hooks). One worktree per session; per-task worktrees are harmful (stale dirs, testing in the wrong tree). Max ~5 session worktrees; `git worktree prune` after every removal.

Once per session:

```bash
git fetch origin develop
git worktree add .worktrees/<session> -b <first-branch> origin/develop
# work exclusively in .worktrees/<session>/
```

Per task inside the worktree: clean tree first; create a dedicated branch (`git fetch origin develop && git checkout -b <branch> origin/develop`) — one branch per task, one PR per branch; never carry uncommitted changes between tasks. `prepare` runs `svelte-kit sync` on every `npm ci`, creating `node_modules/$app/tsconfig.json` (BUG-0944); run `npm ci` in the worktree (`npx svelte-kit sync` one-off for older `package.json`).

Worktree routine (~5 s, mandatory):
- `bash scripts/agent-workspace.sh status` before `git worktree add` and at session end — lists worktrees, processes and Gortex checkouts; read-only apart from `clean`; reports other sessions' orphan catalog entries without removing them; degrades to git when Gortex is busy/down.
- `... check` exits non-zero for a registered worktree missing on disk or left behind idle; run it before the first edit and at session end. `... clean` runs `git worktree prune`.

Lifecycle:
- **Ownership:** touch only your own work — your session worktree, task branch, claimed items. Never edit/delete/retire another agent's worktree, branch or claim, even if stale, unless explicitly instructed naming that exact work. When in doubt, `git worktree list` and item `assignee` decide; otherwise hands off and report.
- **Conflict check before starting:** `git fetch origin develop && git worktree list` and coordinate if covered; read `docs/backlog/INDEX.md` — if the item is `in-progress` with another `assignee`, stop; check open PRs (`gh pr list`) touching the same `area:` and mention overlap.
- **Claim before first commit:** set item front matter `status: in-progress`, `assignee: <agent-name>` (`codex`, `cursor`, `claude`, `opencode`, `human`, …), note branch name. `npm run backlog:check` fails if an `in-progress` item has no assignee — intentional.
- **Finish (also when abandoning):** retire your worktree with `git worktree remove .worktrees/<session>` from the main checkout. After every merge, re-scan `git worktree list` against open PRs: remove your own merged trees, report others' stale trees by name. Before creating a session worktree and after every merge, fast-forward the shared checkout (`git fetch origin develop && git merge --ff-only origin/develop`) — never force; report failures. The code index builds its base from that checkout; while it lags, every worktree commit re-resolves the develop delta.
- Update the item: `status: done` (+ shipped version) when merged, else a short state note (what exists, what is open). Never leave uncommitted changes — commit or save a patch.
- **Remote branches:** GitHub deletes them on merge; never `git push origin --delete <branch>` — report stale remote branches and leave them to the user.

## Commits & PRs

- Branch naming: `feature/…`, `fix/…`, `refactor/…`, `docs/…`; keep PRs small, split into reviewable stages.
- Commits, PR descriptions and PR comments always in English (German forbidden).
- Conventional Commits; subject `subsystem: imperative summary` (~≤72 chars) stating what + why; one logical change per commit, one entry per PR, squash-merge.
- Release notes are hand-curated in `CHANGELOG.md` per stable release (Added/Changed/Fixed, user language, minor fixes omitted). A release PR adds its highlights verified against the diff; no plugin writes that file.
- WIP commits on agent branches: at a logical checkpoint (sub-task complete, targeted tests pass) or every 30–60 min as `wip(<scope>): <done, open>`, whichever first. No per-edit/per-file/per-line commits: each commit costs an index rebuild and large uncommitted diffs stall the dirty overlay. Agent task branches only — never on `develop`/`main`.
- Never push directly to `develop` or `main`; every change goes through a feature branch + PR targeting `develop`.
- Push and open the PR without asking (`git push -u origin <branch>`); ask only if something is off (failing tests, unclear base, suspected secrets). Ready by default; Draft only for known-unfinished work with a one-line reason. Never merge without explicit instruction.
- Every PR description starts with `Fixes #<issue>`.
- Backlog flip rides in the fix PR (no bots): if the linked issue is a backlog mirror (`backlog-id:` label), the same PR must flip the item to `status: done` in its own file. The index is generated on demand and gitignored — never commit it. CI fails if the `+status: done` line is missing.
- Writing *about* a closing reference: GitHub parses closing keywords in commit messages too; backticks, quotes and prose do not exempt them. Keywords: `close`/`closes`/`closed`, `fix`/`fixes`/`fixed`, `resolve`/`resolves`/`resolved` (past tense counts). Only the position directly before the reference matters — break the keyword (`Fixes #<!-- -->1770`) or move it out of position.

## Code review

1. Identify the backlog item from the PR title; read `docs/backlog/` for acceptance criteria and out-of-scope.
2. Check CI status; note only failures CI misses (e.g. `decimal.js` violations outside hard-coded audit files, hardcoded strings missed by i18n checks, dead translations).
3. Verify acceptance criteria are met without scope creep.
4. Enforce non-negotiables: Svelte 5 runes, no hardcoded colors, `$effect` cleanup, `decimal.js` for financial math.
5. Plain correctness: logic errors, unhandled edge cases, swallowed exceptions, silent failures.
6. Sensitive areas (`area: execution`, `area: security`, `area: exchange` or `priority: P0`): flag gently as "👤 Human review recommended before merge" — no alarms, no uppercase shouting.
7. Chat-first: present findings with severity labels in chat and wait for per-finding confirmation (never self-fix on silence). Post one PR comment only after confirmed fixes are pushed (or stay commentless on a clean diff), marked `Code Review for <sha>`.

PR comment tone: English, relaxed, friendly, collegial ("Peer-to-Peer Agent Collaboration"); no authoritative, preachy or alarmist language. Human-review flag without red dots (no 🔴/⚠️), no shouting/uppercase titles (`NEEDS HUMAN REVIEW BEFORE MERGE` and German equivalents forbidden); use gentle notes with neutral emojis (`👤`, `👀`), e.g. "👤 Note: Human review recommended before merge" or "👀 Quick human check suggested".

## Backlog policy

`docs/backlog/` is the single source of truth for upcoming work. This governs how work originates, not which agent/tool runs it.
- No autonomous/unattended backlog selection: never pick open items to solve. Instead complete missing parts (acceptance criteria, out-of-scope, open questions in the fix proposal; see `docs/backlog/README.md`) and set `status: ready` once complete.
- A `ready` item is never picked up automatically; implementation starts only on explicit human instruction ("solve BUG-0053 now") — any capable agent, directed work, not backlog grabbing. Safety filters (`area: execution`, `security`, `exchange`, `priority: P0`) remain a manual gate: never implement without a human having inspected the item.
- An agent may read, expand, discuss backlog bugs with the user (cf. `/backlog-groom`) and set `ready` at any time — but opens a PR with the fix only when explicitly instructed for that specific item.

## References

`docs/README.md` (map) · `docs/adr/` (binding decisions) · `docs/backlog/INDEX.md` (open tasks).
