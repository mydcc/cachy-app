---
id: BUG-0852
title: The journal's background ATR repair leaves an unhandled rejection when it fails
type: bug
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: persistence
data_class: none
adr: none
depends_on: []
---

# BUG-0852 — The journal's background ATR repair leaves an unhandled rejection when it fails

## Symptom

`JournalManager.load()` starts `autoCalculateMissingAtr()` and awaits nothing.
When that async function throws — the dynamic import of `dataRepairService`
fails, or `scanForMissingAtr()` throws — the rejection reaches no handler. In
CI it surfaced as an "Unhandled Rejection" that failed the Unit Tests job for
PR #4673 although every test file passed
(`TypeError: Cannot read properties of undefined (reading 'scanForMissingAtr')`,
attributed to `src/stores/alerts_engineWiring.test.ts`).

## Evidence

**Demonstrated.** `src/stores/journal_atrRepair.test.ts` makes
`scanForMissingAtr` throw and records `unhandledRejection` events: without the
fix one `Error: scan failed` is recorded.

## Cause

`src/stores/journal.svelte.ts` called `this.autoCalculateMissingAtr()` without a
`.catch()`. The existing `.catch()` covers only `repairMissingAtr()`, not the
import and the scan before it.

Why `dataRepairService` was `undefined` in CI is not demonstrated. The likely
mechanism: `alerts_engineWiring.test.ts` sets `browser: true`, the journal
singleton starts the repair on load, and the dynamic import settles after the
test's module state was reset. That file did not mock `dataRepairService`, while
`journal_persistence.test.ts` does for the same reason.

## Fix

- Catch the rejection where the background repair is started and warn, as the
  existing repair failure already does.
- Mock `dataRepairService` in `alerts_engineWiring.test.ts`.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] `alerts_engineWiring.test.ts` no longer runs the real repair

## Out of scope

Breaking the import cycle between `journal.svelte.ts` and
`dataRepairService.ts`; the dynamic import stays.

## Links

- PR #4673 (where the rejection surfaced)
