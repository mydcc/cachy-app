---
id: FEAT-0920
title: Remove exports that nothing in the repository references
type: feature
status: done
shipped: unreleased
priority: P3
milestone: none
editions: [community, pro, private]
area: architecture
data_class: none
adr: none
depends_on: []
---

# FEAT-0920 — Remove exports that nothing in the repository references

## Problem

`knip` reports about 300 exported values and types that no other module
imports. Most of them are still used inside their own file or only by a
colocated test, so the `export` keyword is the only thing that is unused. A
smaller set is not used anywhere: the declaration is the only occurrence of the
name in `src/`, `tests/`, `scripts/` and `server/`. Those are dead code that
every reader of the module still has to read past.

## Proposal

Delete only the second set, and give `knip` a configuration that knows the
SvelteKit entry points, so the report can be reproduced.

- A name qualifies only when `knip` reports it as unused **and** its own file
  mentions it only at the declaration. A barrel re-export qualifies when nothing
  imports the name through that barrel; the original stays. Exports that are
  used inside their file or by a test stay untouched.
- `knip.json` lists the route files, hooks, params, workers, actions, the
  SpacetimeDB module, scripts and the test trees as entries, and ignores the
  generated SpacetimeDB bindings. Without it, `knip` reports most of `src/` as
  unused files.

## Acceptance criteria

- [x] No module imports a removed name; every other whole-word hit is a separate declaration of the same name, a comment, or the original behind a removed barrel re-export
- [x] A rebase onto current `develop` that turned a removed name back into a used one keeps the `develop` version (`isGridAccountExecuting`, now used by `editGrid.ts`)
- [x] Types orphaned by the removal (`RepairError`, `AllowedBitgetChannel`) go with it
- [x] `svelte-check` reports 0 errors; `tsc --noEmit` reports 0 errors
- [x] The test files next to every touched module pass
- [x] `npx knip@6.50.0` reports no unused files

## Out of scope

- Dropping the `export` keyword from names that are used inside their file or
  only by tests; that is a style decision per module, not dead code.
- The dependency findings (`mime-types`, `negotiator`, `tailwindcss`, …): each
  needs a build check of its own.
- Adding `knip` as a dev dependency or CI gate.

## Open questions

None.

## Links

- `knip.json`
