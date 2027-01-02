---
id: FEAT-1113
title: Classify every venue-dependent branch in UI, stores, market data and streams
type: feature
status: ready
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
parent: FEAT-1107
---

# FEAT-1113 — Classify every venue-dependent branch in UI, stores, market data and streams

## Problem

Components, stores and services decide by venue name what the trader sees. A
feature built for one venue can be missing or behave differently on the other
without anyone declaring it.

## Proposal

Write `docs/exchange-parity/branches-consumers.md` with every venue-dependent
branch outside `src/services/exchange/` that FEAT-1112 does not own, classified
as defined in FEAT-1107.

At `72b559d63`: 69 lines in 31 files compare against a venue name (counting rule
in FEAT-1107). Comparisons are not the whole scope: venue defaults (`||` or
`??`, 42 lines in 18 files, 7 of them in `PositionsSidebar.svelte`) and every
other form FEAT-1107 lists count as well.

`liveBalanceSync.svelte.ts` sets the sizing basis per venue and belongs to the
money paths although it is a store.

## Acceptance criteria

- [ ] Every venue-dependent branch (FEAT-1107) in scope is listed with file,
      line and class
- [ ] The comparison and default rows reconcile with FEAT-1107's numbers, or the
      difference is explained
- [ ] Each divergence states what the trader sees differently per venue
- [ ] Every divergence has its own backlog item stating the money consequence,
      or links the item that already covers it
- [ ] 👤 Human review of the rows that feed position sizing or order input

## Out of scope

Changing code. The order path (FEAT-1112).

## Open questions

None blocking.

## Links

- FEAT-1107, BUG-1115, BUG-1116
- `src/tests/architecture/exchange_boundary.test.ts`
