---
id: FEAT-0992
title: Read the shadow ledger once per firing on the automation desk
type: feature
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: [FEAT-0991]
---

# FEAT-0992 — Read the shadow ledger once per firing on the automation desk

Follow-up to the review of FEAT-0991 (finding 5). Not a correctness bug: the
numbers shown are right, the work behind them is repeated.

## Problem

Every firing bumps `alertState.firingsVersion`, and three readers answer by
parsing the whole stored shadow ledger (`readShadowLedger()`, up to 500
records, from `localStorage`) on their own:

- `ControlCenterView.svelte` — `logUnread`, the count on the log button
  (FEAT-0991)
- `ManagePanel.svelte` — the log list
- `controlCenterUnread.svelte.ts` — the sidebar badge count

So the announcement path pays for three `JSON.parse` calls of the same string
per firing. The ledger is capped, so this is small today; it grows with every
further reader.

## Proposal

Read the ledger once per `firingsVersion` and let the readers share the result.
Two ways to argue about:

1. A small cache keyed by `firingsVersion` inside `shadowLedger.ts`, so every
   `readShadowLedger()` caller within one version gets the same parsed object.
   It must be dropped on any write (`recordFiring`, `recordSuppression`,
   `recordLegacyFiring`, `clearShadowLedger`) and on a `storage` event from
   another tab.
2. The desk derives the unread count from the list `ManagePanel` already reads
   and passes it up (`oncounts` carries counts already).

Option 1 keeps the readers independent. Option 2 adds no cache to invalidate
but couples the log button to the panel being mounted.

## Acceptance criteria

- [x] One firing causes at most one parse of the stored ledger across the
      desk, the list and the sidebar badge
- [x] The unread count, the log list and the badge show the same records they
      show today after a firing, a cleared ledger and a write from another tab
- [x] No ledger data leaves the device; nothing new is stored
      (`docs/adr/0001-local-first-boundary.md`)

## Out of scope

- Raising or lowering the 500-record cap (`SHADOW_LEDGER_MAX_RECORDS`)
- A stored "log last read" instant: it would be Class A metadata

## Open questions

None. Decided for option 1, keyed differently from the sketch: the parsed
records are kept with the stored text they came from (`lastRead` in
`shadowLedger.ts`). Any write, a clear or a write from another tab changes that
text, so the next read parses again and there is no version or `storage`
listener to keep in step. The cache is in memory only; each reader still gets
its own copy of the record list. Measured with a `JSON.parse` spy: three
reads after a write parse once instead of three times.

## Links

- [FEAT-0991](FEAT-0991-alert-composer-and-desk-wording.md)
- `src/services/alertEngine/shadowLedger.ts`
