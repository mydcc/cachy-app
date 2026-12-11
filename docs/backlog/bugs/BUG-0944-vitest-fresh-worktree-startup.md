---
id: BUG-0944
title: Vitest cannot start in a fresh worktree (node:module / Tsconfig not found)
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: tooling
data_class: none
adr: none
depends_on: []
---

# BUG-0944 — Vitest cannot start in a fresh worktree

Filed from GitHub issue #3897 (2026-10-06, found during FEAT-0630). This
file is the backlog home of that issue; the issue closes as superseded once
the mirror sync has created this item's issue.

## Symptom

In a fresh checkout/worktree, `vitest run` fails during startup, before a
single test executes:

```
Error: Error during dependency optimization:
[RESOLVE_ERROR] Could not resolve 'node:module' in rolldown/runtime.js
  ╰──────── Tsconfig not found
```

Local test runs are impossible, so a dependency upgrade cannot be validated
before pushing — the local pre-merge safety net, including for money paths,
is gone. CI stays green on the committed state.

## Evidence

**Demonstrated (2026-10-06, #3897).** Reproduced byte-identically on
vitest 4.1.11 and 5.x (not a Vitest 5 regression). Already ruled out then:
`.vite` cache, disabling the deps optimizer, missing rolldown binding, and
`vite build` (which completes; `tsc --showConfig` resolves `$app/tsconfig`
fine). The diagnosis at the time: Vite's dependency optimizer picks the
`browser` platform for the client environment, bundles `rolldown/runtime.js`,
which imports the Node builtin `node:module` — unresolvable there.

**Current state (2026-12-11):** `vite.config.ts` no longer contains an
`optimizeDeps` block, and `AGENTS.md` documents a workaround — run
`npx svelte-kit sync` in the shared checkout once per session so a nested
worktree inherits the generated tsconfig (`node_modules/$app/tsconfig.json`
under SvelteKit 3). Whether the startup failure still reproduces on the
current tree without that workaround is **not re-verified**; that is step
one of the fix below.

**Reproduced (2026-12-11).** Fresh clone, `npm ci` (no `node_modules/$app`),
nested worktree `.worktrees/nested`, then
`npx vitest run --project=unit src/stores/settings/settingsTypes.test.ts`
with no manual sync:

- clone root: passes on the first run (the in-config sync plugin is in time)
- nested worktree: **fails on the first run** with
  `[TSCONFIG_ERROR] Failed to load tsconfig '$app/tsconfig': Tsconfig not found`,
  passes on the second (the plugin created the worktree's own `$app` too late)
- same layout with `"prepare": "svelte-kit sync"` added before
  `npm ci`: nested worktree passes on the **first** run

The `node:module` half of the old message did not reproduce; the optimizer
config it blamed is gone.

## Cause

Unknown on the current tree. Historically: the optimizer's platform choice
plus the generated `$app/tsconfig` not existing in a fresh worktree. The
workaround papers over the second half; the first half may already be gone
with the config changes since.

## Fix

Applied (2026-12-11): a `prepare` script runs `svelte-kit sync` on every
`npm ci`, so every install has `node_modules/$app` before the first test run.
A failing sync fails the install rather than degrading silently to the old
first-run failure; `kit` is a runtime dependency, so `--omit=dev` deploys also
run it (checked on a config-less staging install: exit 0). The in-config sync
plugin stays as a fallback for clones that skipped scripts. The AGENTS.md
workaround is replaced by a note.

Original plan:

1. Reproduce (or refute) on the current tree: fresh worktree, `npm ci`,
   `vitest run` on one small test file — without the `svelte-kit sync`
   workaround. Record the outcome here.
2. If it reproduces: remove the root cause (optimizer platform/config or
   tsconfig resolution in nested worktrees) so startup works in a fresh
   worktree. If it does not reproduce: reduce this item to deleting the
   AGENTS.md workaround paragraph and update the test docs.
3. Leave the workaround in `AGENTS.md` untouched until the fix lands.

## Acceptance criteria

- [x] Reproduction outcome on the current tree recorded here (date, command, output)
- [x] A fresh worktree runs one unit test file without the manual `svelte-kit sync` workaround — or this item is closed as not reproducible with the AGENTS.md workaround removed
- [x] `npm run backlog:check` passes with this item (the index is generated on demand and never committed)

## Out of scope

- Vitest/Vite major upgrades as such (own items via the weekly deps lane).
- CI configuration — CI is green; this is a local-startup defect.

## Links

- GitHub #3897 — originating issue with the full 2026-10-06 diagnosis
- `AGENTS.md` session-worktree section (the current workaround)
- FEAT-0630 — test-infrastructure migration during which this was found
