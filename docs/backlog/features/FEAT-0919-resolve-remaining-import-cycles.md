---
id: FEAT-0919
title: Resolve the two remaining dependency cycles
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

# FEAT-0919 — Resolve the two remaining dependency cycles

## Problem

`npm run check:cycles` reports no load-order cycle, but the combined graph
(static value imports plus runtime `import()`) still has two two-module cycles:

1. `src/lib/windows/implementations/ChartWindow.svelte.ts` statically imports
   `windowManager` from `WindowManager.svelte.ts`, which reaches back into
   `ChartWindow` through a runtime `import()` in `createFromData`.
2. `src/services/dataRepairService.ts` statically imports `journalState` from
   `stores/journal.svelte.ts`, which reaches back into the repair service
   through a runtime `import()` in `autoCalculateMissingAtr` (kept there by
   BUG-0852).

Both mean the two modules can reach each other at runtime, which is the property
the arch ratchet freezes and the reason the layering cannot be separated today.

## Proposal

Invert the backward edge in each pair, in the direction the layers already
allow:

- `WindowManager` registers a `WindowSessionPort`
  (`src/lib/windows/windowSessionPort.ts`) at module load. `ChartWindow` asks
  the port to persist a session change and to close itself, so the
  implementation no longer imports the manager. The manager keeps its runtime
  `import()` of `ChartWindow` — that is the load-order-relevant direction and
  stays lazy.
- `stores/journal.svelte.ts` registers a `JournalRepairPort`
  (`src/services/journalRepairPort.ts`). `dataRepairService` reads entries and
  writes repairs through it, so the service no longer imports the store. The
  store keeps its lazy import of the repair service.

Both ports follow the composition-root shape already used by `storePort.ts`
(`registerWindowStorePort`, `registerSettingsWindowOpener`): the module that
owns the implementation registers it, the consumer only knows the interface, and
an unregistered port throws instead of silently doing nothing.

## Acceptance criteria

- [x] `npm run check:cycles` reports no dependency cycle at all (static and combined)
- [x] `scripts/arch-cycles.baseline.json` carries `combined.sccs: []` and the lowered `services->stores` count
- [x] `eslint.architecture.boundaries.js` keeps `src/services/dataRepairService.ts`: the journal edge is gone, but it still reads `settingsState.repairTimeframe`
- [x] `cycle_ratchet.test.ts` and `boundary_allowlist.test.ts` pass, including their "has not drifted" halves
- [x] The window and journal suites that cover the two paths still pass

## Out of scope

- Removing the two lazy `import()` calls themselves; they are now one-directional
  and keep the heavy modules off the startup path.
- Splitting `WindowManager` or `dataRepairService`; only the back edges move.
- Any behavior change in window session persistence or journal repair.

## Open questions

None.

## Links

- `src/lib/windows/windowSessionPort.ts`, `src/lib/windows/WindowManager.svelte.ts`,
  `src/lib/windows/implementations/ChartWindow.svelte.ts`
- `src/services/journalRepairPort.ts`, `src/services/dataRepairService.ts`,
  `src/stores/journal.svelte.ts`
- `scripts/arch-cycles.mjs`, `src/tests/architecture/cycle_ratchet.test.ts`
- BUG-0852 (kept the journal's lazy import deliberately)
