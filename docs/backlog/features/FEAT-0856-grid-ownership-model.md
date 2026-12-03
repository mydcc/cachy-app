---
id: FEAT-0856
title: Model grid bot position ownership and orphan recovery
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: feat/grid-ownership-quint-model
shipped: unreleased
---

# FEAT-0856 — Model grid bot position ownership and orphan recovery

## Problem

A grid bot owns the orders and the position it created. Across a restart, a
venue desync, or an account switch, the runtime has to decide which legs are
still its own, which are orphans to adopt, and which belong to someone else.
The current logic is exercised by tests but not proven: nothing rules out two
bots claiming the same position, or a bot surfacing orders that belong to a
different account after a switch.

## Proposal

Add a Quint specification for the grid lifecycle, alongside
[`docs/verification/quint/oms_reconciliation.qnt`](../../verification/quint/oms_reconciliation.qnt):

- bot start → legs placed → partial fills → restart / desync → adoption or
  abandonment of orphaned legs
- the ownership registry that maps a position to exactly one owner
- account switch as an epoch change that invalidates every previous claim

`npm run verify:quint` picks the file up automatically. The invariants are
catalogued in [`docs/verification/invariants.md`](../../verification/invariants.md).

## Acceptance criteria

- [x] `docs/verification/quint/grid_ownership.qnt` typechecks and runs under
      `npm run verify:quint`.
- [x] Invariants encoded and checked: no position has two owners at the same
      time (G1); a bot never acts on a leg of another account (G2, see
      "Rewritten criterion"); an orphan is either adopted by exactly one bot or
      left untouched (G2 + G3 — the model has no adoption *action*, so this
      reads as: the owner still exists, so exactly one grid can reconcile or
      clean it up, and no other grid's cancel touches it); a restart never
      duplicates an already-placed leg (G4).
- [x] Each invariant is falsified by a deliberate spec mutation
      (`npm run verify:quint:mutations`, nine grid mutations).
- [x] `docs/verification/invariants.md` lists the new invariants with their
      production origin and the ADRs they encode.

### Rewritten criterion

"A bot never acts on a leg whose account epoch differs from its own" assumed
an epoch counter. Production has none for grids: ADR-0028 decision 1 binds a
bot by consequence level, so a grid's account is the paper account. G2 checks
that every grid order lands on that account and that a grid's cancel touches
only its own paper orders.

### Finding

The model found [BUG-0862](../bugs/BUG-0862-grid-placement-survives-book-reset.md):
a placement in flight across a paper book reset can land beside a manual
position, or with a deleted owner. G1 and G3 exempt only a slot whose current
owner set includes a grid that accepted such a late order (recorded per grid in
`lateOwnerGrids`). Per grid, because the order can fill into a position, and the
grid's stop then cancels it and runs beside the manual position — random
simulation reached both shapes after the exemption was narrowed, and the first
version, a stored boolean, had masked them. `lateOrderOwnerOnSlot` exempts G1,
`deletedLateOrderOwner` G3. Grids that never took a late order stay checked. Two
scenarios pin that the path is reachable.
scenarios pin that the path is reachable.

## Out of scope

- Changing grid runtime behavior; counterexamples become their own bug items.
- Grid UI and configuration ([FEAT-0850](FEAT-0850-inspector-grid-bots.md),
  [FEAT-0853](FEAT-0853-grid-creation-in-the-desk-inspector.md)).
- Per-account OMS separation ([FEAT-0026](FEAT-0026-multi-account.md)).

## Open questions

- Whether the ownership registry is modelled as a map from position id to bot
  id (current default) or as a set of claims that must be resolved on read.
  The map matches the runtime's actual shape; a set would only be worth it if
  the runtime allowed concurrent claims by design.

## Links

- [`src/services/alertEngine/gridRuntime.ts`](../../../src/services/alertEngine/gridRuntime.ts)
- [ADR-0026](../../adr/0026-a-bot-owns-the-position-it-opens.md),
  [ADR-0027](../../adr/0027-a-grid-bot-owns-an-order-set-and-its-position.md),
  [ADR-0028](../../adr/0028-a-bot-executes-against-one-account.md)
- [`docs/verification/invariants.md`](../../verification/invariants.md)
