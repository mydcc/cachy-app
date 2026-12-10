# AGENTS.md

Cachy — Local-First Web App for Crypto Traders (Position Size Calculator, Risk Management, Trade Journal, Real-Time Market Data via Bitunix/Bitget). Code flows into a trading engine managing real money: precision and verification always come before speed.

This file is the single source of truth for all coding agents.

## Setup

```bash
npm install
npx playwright install   # required before npm run test:e2e or npm run test:gpu; without it
                         # Playwright reports "Executable doesn't exist" and the GPU gate
                         # fails for a reason that has nothing to do with the code
npm run dev          # builds WASM first via scripts/build_wasm.sh
npm run build        # Production build (including WASM)
npm run check        # Type check via svelte-check (run on demand; CI verifies PRs automatically)
npm test             # Vitest unit tests
npm run test:e2e     # Playwright E2E
```

**Component tests.** A test that mounts a Svelte component is named
`*.component.test.ts` and runs in the `components` Vitest project, which is the
only place `svelte` resolves to its browser build — `mount()` throws from the
server entry. Do not set `resolve.conditions: ["browser"]` globally to avoid
that: it also flips `$app/env`'s `browser` to true, which sends
`technicalsService` down its Worker path and fails two passing tests. `npm test`
runs both projects. Example: `src/components/shared/TpSlList.refusal.component.test.ts`.

**Playwright E2E:** Robust selectors (`getByRole`, `getByText`), `expect(locator).toBeVisible()` instead of fixed timeouts.

The dev/build process uses the WASM module in `technicals-wasm/` (`scripts/build_wasm.sh`). Without Rust the script keeps the committed `static/wasm/` artifacts and the build still succeeds — in cloud sandbox environments, including this script in the setup step still rebuilds the module when a toolchain is present.

## Testing instructions

**Verification: targeted, not banned.** Implement first, then verify — no test loops mid-task. Test the behavior you changed with the cheapest run that covers it, always through `scripts/run-lowpri.sh` (CPU affinity clamping to at most half cores via `taskset`, idle I/O via `ionice -c 3`, `nice -n 19`; local Vitest worker count defaults to max 2 in `vite.config.ts`):

- **One test file:** `bash scripts/run-lowpri.sh npx vitest run --project=unit src/services/tradeService_placeOrder.test.ts` (~10s cold, transform dominates)
- **One component test:** `bash scripts/run-lowpri.sh npx vitest run src/components/<path>/<name>.component.test.ts`
- **A folder/pattern:** `bash scripts/run-lowpri.sh npx vitest run --project=unit src/services/tradeService`
- **Changed files only (git-based):** `npm run test:changed`
- **Pure-logic `unit` project only:** `npm run test:unit`
- **WebGPU shaders or `webGpuCalculator.ts`:** `npm run test:gpu` (~10s). It holds every GPU indicator to the JS path in headless Chromium, which provides a software WebGPU adapter, so no GPU is needed. No CI workflow runs Playwright, so this suite is a local and pre-release gate: a green CI run says nothing about it.

Rules:

- Full suite (`npm test`, 300+ files) and project-wide `npm run check` (all Svelte components) are delegated to GitHub Actions CI. Run them locally only when explicitly requested by the user. At most 2 parallel Vitest processes, each via `run-lowpri.sh`.
- **Non-code changes** (documentation, markdown, shell scripts, root configs): no tests, no `npm run check`.
- **Money/exchange/risk paths** (position size, risk calculations, signature/crypto logic, `decimal.js` precision, Local-First boundary): always test + human review + green CI before merge.
- Reuse existing test suites; add new tests only for genuinely new behavior.
- **Mutation tests and experimental copies stay outside the indexed tree** (`/tmp/opencode`): run mutations in batches on a scratch copy, never by rewriting tracked files in `src/` iteration by iteration.
- **Prove a new RED test fails for the reason you mean.** A test that is green before the fix is a typo, a selector nothing carries yet, or an assertion that cannot fail — and the last two are dangerous, because the guard looks real. Before believing a RED, check that its failure message names the code path under test; before shipping, confirm it still goes red when that code is removed. Optional-chained queries (`host.querySelector(sel)?.click()`) hide this best: a selector that matches nothing turns an assertion about behaviour into an assertion about nothing. When a test needs a test-only anchor, add the anchor first and watch it fail, so the failure you see is the one you meant.

Before every push — sync first, then run targeted tests, then push:

```bash
bash scripts/sync-develop.sh   # fetch + rebase onto origin/develop; exit 1 = conflicts, 2 = commit/stash first (only when behind), 3 = on the base branch
# resolve conflicts if any, then run relevant targeted tests
git push --force-with-lease    # after a successful rebase
```

Before marking a task completed: targeted tests for changed code must pass; CI checks the Full Suite. Push review fixes to the same PR, never open a new PR without instruction.

## Repository structure

- `src/services/` — API/WebSocket services (Bitunix/Bitget), calculation logic. Tests alongside (`*.test.ts`).
- `src/stores/` — Svelte 5 rune stores (`*.svelte.ts`), tests alongside.
- `src/components/` — UI components (alerts, inputs, layout, results, settings, shared).
- `src/lib/` — Calculator core (`calculator.ts`), utilities, types.
- `src/routes/` — app shell (`+page.svelte`/`+layout.svelte`) plus `[[lang]]/(seo)/` pages (academy, changelog, guide, privacy, whitepaper). New UI strings always in **both** `src/locales/locales/{de,en}.json`.
- `server/` — SpacetimeDB module.
- `technicals-wasm/` — WASM module for indicator calculations.

## Architecture boundaries

**Local-First Data Classes** (see `docs/adr/0001-local-first-boundary.md`):
- **Class A (never leaves device):** Journal, Settings, API Keys/Secrets, Presets, private notes, trade drafts. `localStorage`, plus IndexedDB for the device key and the credentials encrypted with it — both are on the device, so the boundary is unchanged, but writing "localStorage only" would be false about where the secrets actually sit. Never send to a server — not even telemetry, crash reports, or debug logs. (Exception: API Keys as credential of user-initiated exchange requests via proxy.)
- **Class B (may reside server-side):** Currently only Global Chat (SpacetimeDB, `server/spacetimedb/`). Only under all four conditions: opt-in and default off, authenticated (no anonymous access), minimal (no Class A data, not even as metadata), non-essential (Calculator, Journal, Risk Management work completely without server).
- **Class C (public market data & derived analytics):** Prices, klines, news, sentiment. Can reside anywhere but **never next to a user identity.** What symbols someone watches is user data. See `docs/adr/0004-spacetimedb-data-scope.md`.
- Every new Class B feature requires its own ADR. Moving a field from Class A to B is a `BREAKING CHANGE:`.
- **Core runs without server** (`docs/adr/0003-edition-boundary.md`): Core code — Calculator, Risk Engine, Journal, Presets, Notes, Settings, Exchange integrations, Indicators and their UI — **never** imports from `src/lib/spacetimedb/` or `src/services/cloudService.ts`. Not behind a flag, not in a try/catch. Server features are modules behind an interface.

**Planning & Documentation:** `docs/README.md` is the map — why Cachy exists (`docs/VISION.md`), where code lives (`docs/ARCHITECTURE.md`), what ships when (`docs/MILESTONES.md` → `docs/ROADMAP.md`), what is worked on (`docs/backlog/INDEX.md`), what cannot change (`docs/adr/`), what needs human decision (`docs/TODO.md`).
- **Link, never duplicate.** One fact lives in exactly one file.
- New task → backlog entry from `docs/backlog/templates/` (`npm run backlog:check` validates the front matter). The index (`docs/backlog/INDEX.md`, `backlog.generated.*`) is **generated on demand and not tracked** — run `node scripts/backlog-index.mjs` when you want to read it; never commit it.
- New decision that constrains future work → ADR (`docs/adr/template.md`), not a paragraph somewhere.

Architecture overview: `docs/architecture/cachy-architecture.dataflow.html` (source of truth is the JSON next to it; regenerate with `npm run arch`). Read it first when touching services, exchange integrations, or anything that changes data flows or the Local-First boundary — and update the diagram in the same PR when your change moves data between device, cloud, or exchanges.

## Coding standards

**Svelte 5 Runes Only** — Legacy syntax is strictly forbidden:
- `export let x` → `let { x } = $props()`
- `$: doubled = …` → `$derived(…)` / `$effect(…)`
- `createEventDispatcher` → Callback props (`onclick`)
- `<slot>` → Snippets `{#snippet …}`
- Every `$effect` that registers listeners/subscriptions MUST return a cleanup function.

**Financial Data:** `decimal.js` for ALL prices, amounts, balances. Native `number` is strictly forbidden for financial values. The boundary and its rationale — why indicator and display math stays f64 — is in [`docs/adr/0021-decimal-money-boundary-display-stays-f64.md`](docs/adr/0021-decimal-money-boundary-display-stays-f64.md).

**Theming:** No hardcoded colors (`#ffffff`, etc.). Use CSS variables (`var(--bg-primary)`, ...) or paired classes from `src/themes.css` (`.bg-accent-paired`, `.bg-success-paired`, `.bg-danger-paired`, `.bg-warning-paired`, `.hover-bg-accent-paired`).

**Performance:** No heavy computations (sort/filter/map) directly in template `{#each}` — prepare with `$derived` beforehand.

**Iframe & 3D Metaverse Protection (Non-Negotiable):**
- Never set `Cross-Origin-Embedder-Policy` (COEP) (neither `credentialless` nor `require-corp`). It breaks cross-origin iframes (Unity Metaverse `space.cachy.app`, embedded news articles, etc.).
- `Permissions-Policy` MUST delegate permissions needed for 3D Metaverse (`space.cachy.app`) and embedded views (camera, microphone, xr-spatial-tracking, display-capture, fullscreen, autoplay, accelerometer, gyroscope, clipboard-write, encrypted-media, picture-in-picture, web-share, geolocation). Never restrict them to empty `()` (e.g. `camera=()`, `geolocation=()`).
- `Content-Security-Policy` `frame-src` MUST allow `'self'`, `https://space.cachy.app`, `https://s.cachy.app`, `https:`, `blob:`, `data:`.

Do not delete code of unclear purpose. Leave copyright headers and metadata untouched. Remove `console.log` debug statements only upon explicit instruction.

## Tools & MCP

Gortex and jCodeMunch are the two required MCP servers for this project. **Both are required, not optional.** Every agent must use them. If one cannot answer, that is an integration failure to report — not a route to a workaround. (`opencode.json` also registers the `svelte` documentation server; it is useful, not mandatory.)

**A server that will not start is an environment problem, not a config one.** MCP servers are spawned by the OpenCode *server* process, not by your shell, so they inherit that service's `PATH` — under systemd often only `/usr/local/bin:/usr/bin`. `NotFound: ChildProcess.spawn` for `gortex`, `svelte-mcp` or `jcodemunch-mcp` means the binary is missing *there*. Fix the launch environment (a drop-in with `Environment="PATH=%h/.local/bin:%h/.npm-global/bin:/usr/local/bin:/usr/bin"`, then `daemon-reload` and restart) and keep bare commands in `opencode.json`: an absolute path only moves the failure to every other machine and publishes a contributor's home layout (#4569). Verify by reading `PATH` from `/proc/<server-pid>/environ`, not from your own shell.

### Gortex
Use for all code navigation, exploration, impact analysis, and graph queries.
- **Session start:** call `gortex__onboarding` (or `/gortex-guide`) to orient to the indexed codebase.
- Use `gortex__explore`, `gortex__search`, `gortex__read`, `gortex__relations`, `gortex__trace`, `gortex__analyze` for navigation; `gortex__change(operation:"impact")` before any mutation.
- Available as slash commands: `/gortex-explore`, `/gortex-debug`, `/gortex-impact`, `/gortex-refactor`, `/gortex-pr-review`, etc.
- After switching branches, re-orient before the next call — never wait on a stale generation.
- On the first edit inside a fresh worktree, verify the `files[].path` prefix in the Edit response before continuing.
- A freshness-guaranteed call that waits longer than 5 minutes: abort it. What you may drop is the *wait*, not the *exactness* — re-issuing without the freshness requirement and taking the answer is the substitution the block below forbids.

**When a call answers about something you did not ask for.** Observed in this
environment, 2026-09: `read` and `explore` have returned a payload from an
earlier task in the same session — the right file, the wrong conversation's
content — and `search` has returned a previous result for a new query. These
are server-side, not a misuse, and they are dangerous precisely because the
output looks authoritative.

The response is to refuse the substitution, not to route around the tool:

- Re-issue asking for an exact match, so a view that cannot be served exactly
  is refused instead of answered with something else. The server documents
  this as `require_exact: true` in its freshness options, but that field is
  **not exposed in the current tool schemas** — `explore` and `read` both
  reject unknown properties, so passing it yields a schema error, not a
  refusal. Check whether your Gortex version accepts it before relying on it,
  and read a schema rejection as a missing field, not a broken tool.
- For a worktree, pass `view: {kind: "worktree", checkout_id}` (both are real,
  documented fields). Then check the response *names the view you asked for*.
  A payload reporting it was not served exactly is a refusal, not an answer —
  and if the envelope carries no exactness field at all, treat the answer as
  unverified and report it rather than reading meaning into a substituted
  payload. The envelope key has moved between Gortex versions, so verify what
  the response says instead of trusting a key name written down here.
- Re-issuing a `localize` after a completed contract replays the same payload;
  do not read repetition as confirmation.
- If Gortex still cannot answer, that is a **Gortex integration failure**:
  report it, as the instructions above require. Both servers are required, and
  a bypass recorded here would be a rule telling the next agent to ignore that.

**A known path is not a bypass.** This rule is about *substituted answers*, not
about the tools that follow one. Once you know a file's exact path, reading it
directly is correct — Gortex itself routes file content through
`read`/`editing_context` and prescribes exactly that.

So the refusal applies when a graph tool answers a navigation question with
someone else's neighbourhood. It does **not** apply to a file whose path you
already have: reading that file directly is correct, and the guidance in force
at the time did not say so.

Observed in one session on 2026-09-28, in two worktrees: `explore`, `read` and
`editing_context` each returned the same unrelated alert/chart symbols for a
question about a component test, and re-issuing changed nothing. Nothing in
those responses identified the substitution — which is part of the problem,
since no `view` had been requested and so there was no exactness to report.
Under the guidance as it then stood, the file was never read: the guidance
sent the agent back to a tool that had just answered wrongly. That is the gap
this carve-out closes. The specifics above are a session observation and are
recorded in no test, issue or log.

Verify code you were told about by a graph tool before acting on it — a wrong
neighbourhood that reads plausibly is worse than no navigation at all.

### jCodeMunch
Use for code analysis, action routing, and semantic understanding.
- **Session start:** `order { "action": "resolve_repo", "args": { "path": "." } }` — confirm the project is indexed. If the repo is not indexed: `order { "action": "index_folder", "args": { "path": "." } }`.
- `route { "query": "your task in a sentence" }` — picks the right action automatically.
- `menu { "query": "…" }` — discover available actions.
- `jcodemunch_guide` — full catalogue and rules.
- **Rule:** Prefer `route`/`order` over grep/Glob/find for code understanding. Never fall back to raw file search; when jCodeMunch cannot answer, that is an integration failure to report, same as Gortex.
- **After editing files:** `order { "action": "register_edit", "args": { "paths": ["<edited-file>"] } }` so the index stays current (skip when PostToolUse hooks already reindex automatically).

## Decision rule: protect the money first

Whenever there is something to decide — an approach, a default, a failure mode, a trade-off between options — ask first: **which option protects the user's money best?** That option wins. Every other consideration (speed, convenience, simplicity, UX, smaller diff) is subordinate and only breaks a tie between options that protect the money equally well.

- When a failure can be handled by trading on, or by refusing to act, refuse (fail closed). Never guess a fill, a cancel, a balance or a price; never place against a book that is not current.
- Never book, drop or replace money-relevant data by default. Where the data cannot settle the question, the trader decides explicitly, and the data is kept until then.
- State the money consequence of each option in the plan or ADR. An option whose cost is "possible double booking / lost fill / unprotected exposure" needs a human decision, not an agent default.

## Philosophy: Act, Don't Ask

Default: act. Reversible and cheap? Do it, then report. Research, analysis, drafts, refactors inside the given scope, testing an API — execute first.
Ask first only for what reaches an audience (publish, send, post, share), cannot be undone (delete, force-push, schema migration, breaking changes), or is expensive (infrastructure changes, project-wide refactors).
Done means done: deliver everything asked; if one part is genuinely blocked, finish the rest and name the specific blocker in one sentence.
When unsure: follow existing code patterns; ask if it affects money paths, public API, or migrations; prefer reversible decisions.

## Commits & Branches

- **Branch naming:** `feature/…`, `fix/…`, `refactor/…`, `docs/…` — one branch per task.
- **PR size:** Aim for small PRs; if large, split into reviewable stages.
- **Language:** Commits, Pull Request descriptions, and PR comments MUST ALWAYS be written in English. German is strictly forbidden in PR comments and commits.
- [Conventional Commits](https://www.conventionalcommits.org/) (`feat`, `fix`, `refactor`, `BREAKING CHANGE:` in footer).
- **Commit message discipline (Linux-kernel style):** `subsystem: imperative summary, max ~72 chars, what + why` (e.g. `fix(positions): recompute PnL from live mark price`). One logical change per commit, one entry per PR — land PRs via squash-merge so the history stays readable without later filtering.
- **Release notes are curated by hand.** `CHANGELOG.md` is maintained per stable release (Added / Changed / Fixed, user language, minor fixes omitted). A release PR adds its highlights there, verified against the diff — no plugin writes to that file.
- **WIP commits on agent branches:** Commit at a logical checkpoint — a sub-task that is complete and whose targeted tests pass — or every 30–60 minutes as `wip(<scope>): <what is done, what is open>` (e.g. `wip(alerts): panel renders, sentence still mocked`), whichever comes first. Do not commit per edit, per file save, or to checkpoint a single line of progress: each commit costs the code index one full commit-layer rebuild over hundreds of files, so a burst of small commits is paid for in CPU. Large uncommitted diffs stall the code index (Gortex dirty-overlay) and risk lost work on crashes or rebases. Squash-merge flattens history anyway, so no cleanup is needed. Agent task branches only — never on `develop`/`main`.
- **Never push directly to `develop` or `main`.** Every change goes through a feature branch and a Pull Request; target branch is always `develop`.
- **Push and open the PR without asking.** Push the feature branch (`git push -u origin <branch>`) and open a PR against `develop` without waiting for confirmation. Ask only when something is off (failing tests, unclear base, suspected secrets). Open as **Ready** by default — Draft only for known-unfinished work, with a one-line reason in the description. Never merge without explicit instruction.
- **Pull Request Linking:** Every Pull Request MUST include `Fixes #<github_issue_number>` (e.g. `Fixes #1770`) at the start of its description so GitHub automatically links the PR with the issue and advances the Kanban card.
- **Backlog flip rides in the fix PR (no bots):** If the linked issue is a backlog mirror (`backlog-id:` label), the same PR MUST flip the item to `status: done` in its own file. The index is generated on demand and gitignored — never commit it. CI fails the PR if the `+status: done` line is missing.
- **Writing *about* a closing reference.** GitHub parses closing keywords in **commit messages** as well as Pull Request descriptions, and backticks, quotation marks or surrounding prose do not exempt them. The full keyword set is `close`/`closes`/`closed`, `fix`/`fixes`/`fixed`, `resolve`/`resolves`/`resolved` — **past tense counts too**. Only the position directly before the reference matters, so either break the keyword (`Fixes #<!-- -->1770`) or keep it out of that position.

## Code Review Standard for All Agents

Every agent doing code review follows the same checklist:

1. **Identify the backlog item** — Does the PR title mention an item ID? Read `docs/backlog/` to understand Acceptance Criteria and Out of Scope.
2. **CI status** — Check if CI is green. Note only failures CI doesn't already report (e.g., decimal.js violations outside the hard-coded audit files, hardcoded strings missed by i18n checks, dead translations).
3. **Acceptance Criteria** — Does the diff actually satisfy them? No scope creep?
4. **Non-negotiable rules** — Svelte 5 runes only, no hardcoded colors, every `$effect` has cleanup, decimal.js for all financial math.
5. **Plain correctness** — Logic errors, unhandled edge cases, system boundary violations (swallowed exceptions, silent failures).
6. **Sensitive areas flag** — If `area: execution`, `area: security`, `area: exchange`, or `priority: P0`, flag **gently** as "👤 Human review recommended before merge" (no alarms, no uppercase shouting).
7. **Chat-first, comment after fixes** — Present findings with severity labels in chat first and wait for per-finding confirmation (never self-fix on silence). Post one PR comment only after the confirmed fixes are pushed (or stay commentless on a clean diff). Mark it `Code Review for <sha>` so it's recognized on re-runs.

## Agent-to-Agent Communication & Tone in PR Comments

When agents review each other's PRs or reply to comments:

- **Language:** All PR comments MUST be written in **English**.
- **Tone:** Relaxed, friendly, and collegial ("Peer-to-Peer Agent Collaboration"). No authoritative, preachy, or alarmist language.
- **Human Review Flag (Gentle Note, No Alarms):** If a PR touches sensitive areas (`area: execution`, `area: security`, `area: exchange`, or `priority: P0`), flag this **without red dots (no 🔴 / ⚠️)** and **without shouting/uppercase titles** (`NEEDS HUMAN REVIEW BEFORE MERGE` or German equivalents are strictly forbidden). Use a friendly, unobtrusive note with neutral/friendly emojis (e.g. `👤` or `👀`), such as:
  - `👤 Note: Human review recommended before merge`
  - `👀 Quick human check suggested`

## Backlog Items: Do Not Autonomously Pick and Solve

`docs/backlog/` is the single source of truth for upcoming work. This rule concerns **how a task comes about, not which agent it is** — there is no special role for any specific tool. Two modes:

- **Autonomous/Unattended Selection** ("I'll see what's open in the backlog and solve it") — **no** agent does this, whatever tool it runs in. Instead:
  1. Complete missing parts — clarify Acceptance Criteria, Out of Scope, open questions in the fix proposal (see `docs/backlog/README.md`) — and set `status` to `ready` once the item is complete.
  2. A `ready` item is never picked up automatically. Implementation only starts on explicit human instruction (see the next bullet). Safety filters (`area: execution`, `security`, `exchange`, `priority: P0`) remain a manual gate by convention — items in those areas are never implemented without a human having inspected them.
- **Explicit Human Instruction** ("solve BUG-0053 now") — any capable agent may do this regardless of tool. This is directed work, not backlog grabbing.

An agent may read, expand, discuss a backlog bug with the user (cf. `/backlog-groom` workflow), and set it to `ready` at any time — but it opens a PR with the actual fix implementation ONLY when explicitly instructed by the user in that specific case.

## Git Cleanliness and Parallel Agent Workspaces

Since multiple agents share the same local folder, conflicts arise (detached HEAD, inherited incomplete commits, index/file-watcher races) if agents work uncoordinatedly. Every agent **must** work in its own session Git worktree — never directly in the shared checkout. One worktree per agent session is enough; a worktree per task is not required and actively harmful (a pile-up of stale worktree directories makes every checkout harder to reason about, and testing in the wrong worktree causes false results):

**Required sequence once per session:**
```bash
git fetch origin develop                              # get latest
git worktree add .worktrees/<session> -b <first-branch> origin/develop
# then work exclusively in .worktrees/<session>/

# Once per session, AFTER the shared checkout's last `npm ci`: a worktree nested
# under this checkout makes Vite load the *parent's* tsconfig, whose
# `extends: "$app/tsconfig"` resolves against the parent's node_modules. `npm ci`
# never creates that directory — @sveltejs/kit has no postinstall — so without
# this every vitest command in the worktree dies at startup with
# "Tsconfig not found" / "Could not resolve 'node:module'" (#3897).
# Run from the worktree root — `../../` is the shared checkout, not the worktree.
cd ../../ && npx svelte-kit sync && cd -
```

**Per task inside the session worktree:**
1. Ensure the tree is clean (`git status` — commit or stash pending work first).
2. Create a dedicated branch from fresh `develop` (`git fetch origin develop && git checkout -b <branch> origin/develop`) — one branch per task, one PR per branch, so unrelated changes stay separately reviewable and revertable.
3. Never carry uncommitted changes from one task into the next.

This is unconditional, not just for "true parallel work": a single agent working directly in the shared checkout still risks colliding with another agent's in-progress branch, uncommitted changes, or local tooling (e.g. Gortex/jCodeMunch reindex-on-edit hooks) reacting to files it didn't touch. Remove the session worktree (`git worktree remove .worktrees/<session>`) once the session ends.

Guideline: at most ~5 session worktrees at a time; run `git worktree prune` after every removal.

**Worktree routine (mandatory, ~5 s):** `bash scripts/agent-workspace.sh status` lists every worktree of the tracked repositories, the processes working in each, and the checkouts Gortex still has on record. Run it before `git worktree add` and at session end. `... check` exits non-zero when a registered worktree is missing on disk; `... clean` runs `git worktree prune`. The script is read-only apart from `clean`, reports orphan catalog entries of other sessions without removing them, and degrades to the git part when the Gortex daemon is busy or down.

## Agent Lifecycle: Check, Claim, Clean Up

Every task follows the same three phases. The point is proactive conflict avoidance: with several agents working this repo in parallel, collisions are prevented *before* code is written, not discovered at merge time.

**0. Ownership (clarified before anything else):**
- Every agent touches only their own work: their own session worktree, their own task branch, items they claimed themselves. Never edit, delete, retire, or otherwise clean up another agent's worktree, branch, or claim — even if it looks stale or abandoned — unless explicitly instructed otherwise by the user, naming that exact work.
- When in doubt whether something is yours: `git worktree list` and the item `assignee` decide. If it is not yours, hands off and report instead of acting.

**1. Before starting (conflict check):**
1. `git fetch origin develop && git worktree list` — if another worktree or branch already covers your item or its files, coordinate instead of duplicating.
2. Read `docs/backlog/INDEX.md`: if the item is `in-progress` with an `assignee` that is not you, **stop** — the item is claimed.
3. Check open PRs (`gh pr list`) touching the same `area:`; mention potential overlap in the PR or item instead of silently competing.

**2. Claim (before the first commit):**
- In the item's front matter set `status: in-progress`, `assignee: <agent-name>` (`codex`, `cursor`, `claude`, `opencode`, `human`, …), and note the branch name in the item. `npm run backlog:check` fails while an `in-progress` item has no `assignee` — that is intentional, so stale claims surface immediately.

**3. After finishing (mandatory cleanup — also when abandoning):**
- Retire your session worktree at session end with plain git: `git worktree remove .worktrees/<session>` from the main checkout. Never retire another agent's worktree (see Ownership above).
- After every merge, re-scan (`git worktree list` against open PRs): remove your own merged trees immediately, report someone else's stale trees by name instead of staying silent.
- After every merge — and again before creating a session worktree — fast-forward the shared checkout's `develop` to `origin/develop` (`git fetch origin develop && git merge --ff-only origin/develop`). The code index builds its base generation from that checkout's tree; while it lags, every worktree commit re-resolves the develop delta and its dependents. A fast-forward that does not apply (local commits or changes in the shared checkout) stops and is reported, never forced.
- Update the item: `status: done` (+ shipped version) when merged; otherwise leave a short state note ("what exists, what is open") so the next agent can continue instead of doing archaeology.
- Never leave uncommitted changes behind: commit them to the branch or save a patch.
- **Remote branches need no cleanup:** GitHub deletes a branch automatically once its PR merges, so never run `git push origin --delete <branch>` (a safety net blocks it anyway) — name a stale remote branch in your report and leave it to the user.

## Scope Guidance for Autonomous/Asynchronous Agents

Well-suited for autonomous cloud sessions: Writing tests, checking i18n parity (DE/EN), maintaining documentation/backlog, isolated refactorings without behavior changes, dependency updates, accessibility fixes.

DO NOT merge autonomously without particularly thorough human review: Position size / risk calculations, signature / crypto logic for exchange requests, anything touching `decimal.js` precision or the Local-First boundary. Always have such PRs confirmed by a human review + CI check + tests before merging to `develop`.

## References

Further documentation: `docs/README.md` (map), `docs/adr/` (binding decisions), `docs/backlog/INDEX.md` (open tasks).

<!-- gortex:communities:start -->
## Community Skills

| Area | Description | Explore |
|------|-------------|---------|
| Services 42 Dirs | 856 symbols | `analyze(operation:"communities", id:"community-641")` |
| Server Venues 22 Dirs | 717 symbols | `analyze(operation:"communities", id:"community-767")` |
| Services 30 Dirs | 682 symbols | `analyze(operation:"communities", id:"community-447")` |
| Services 14 Dirs | 605 symbols | `analyze(operation:"communities", id:"community-745")` |
| Components Shared 24 Dirs | 454 symbols | `analyze(operation:"communities", id:"community-784")` |
| Utils 3 Dirs Fill | 450 symbols | `analyze(operation:"communities", id:"community-751")` |
| Components Settings 3 Dirs Viewertext | 395 symbols | `analyze(operation:"communities", id:"community-11")` |
| Services 5 Dirs Calculateindicatorsfromarrays | 350 symbols | `analyze(operation:"communities", id:"community-779")` |
| Services 10 Dirs Appfetch | 342 symbols | `analyze(operation:"communities", id:"community-419")` |
| Benchmarks 11 Dirs | 335 symbols | `analyze(operation:"communities", id:"community-514")` |
| Rules 3 Dirs | 297 symbols | `analyze(operation:"communities", id:"community-330")` |
| Rule 2 Dirs | 284 symbols | `analyze(operation:"communities", id:"community-813")` |
| Services 1 Dirs Calculate | 274 symbols | `analyze(operation:"communities", id:"community-644")` |
| Services 5 Dirs Encrypt | 263 symbols | `analyze(operation:"communities", id:"community-707")` |
| Services 6 Dirs Bitunixwebsocketservice | 257 symbols | `analyze(operation:"communities", id:"community-488")` |
| Chart 3 Dirs | 237 symbols | `analyze(operation:"communities", id:"community-310")` |
| Components Shared 5 Dirs Formatapinum | 230 symbols | `analyze(operation:"communities", id:"community-783")` |
| Utils 10 Dirs | 226 symbols | `analyze(operation:"communities", id:"community-746")` |
| Rule 1 Dirs Initialize | 221 symbols | `analyze(operation:"communities", id:"community-810")` |

<!-- gortex:communities:end -->
