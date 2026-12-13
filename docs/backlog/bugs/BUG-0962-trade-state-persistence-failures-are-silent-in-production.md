---
id: BUG-0962
title: "Trade-state persistence failures are logged only in dev; a full localStorage loses state silently in production"
type: bug
status: ready
priority: P3
milestone: none
editions: [community, pro, private]
area: persistence
data_class: A
adr: none
depends_on: []
---

# BUG-0962 — silent trade-state persistence failure in production

## Symptom

`tradeState` persists to `localStorage`. On a quota error or an unavailable
storage backend the failure is logged only under `import.meta.env.DEV`, so in
production the save fails without any signal while the UI keeps showing the
state as if it were saved. A reload then loses the trade draft.

## Evidence

Found in the review of #4964 (outside its diff), read from the store, not
reproduced:

- `src/stores/trade.svelte.ts` persistence path guards its error log with
  `import.meta.env.DEV`.
- Since BUG-0953 the calculator also writes rounded bracket prices back on
  every real change, so more state rides on this path.

## Fix (proposed)

Surface a persistent-save failure to the trader (toast or a status line), at
least once per session, and keep the last known state in memory. Do not retry
in a loop against a full quota. The draft is Class A data: it must not leave
the device to "save" it.

## Acceptance criteria

- [ ] A failed save is visible to the trader in production
- [ ] No retry loop on quota exhaustion
- [ ] Unit test: a throwing `localStorage.setItem` surfaces the failure once

## Out of scope

- Moving trade drafts to IndexedDB (separate decision).
- Other stores' persistence paths (audit separately).

## Links

- ADR-0001 — Local-First boundary (trade drafts are Class A)
- BUG-0953 — additional write-back on this path
