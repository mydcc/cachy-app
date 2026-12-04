---
id: BUG-0862
title: A grid order placement in flight across a paper book reset lands on a slot the grid no longer holds
type: bug
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
---

# BUG-0862 — A grid placement in flight across a book reset lands on a slot the grid no longer holds

## Symptom

A grid that is still placing its ladder when the trader resets the paper book
keeps placing after the reset. Its late orders can land next to a manual
position on the same `(symbol, side)` — two owners, which ADR-0027 point 8
forbids — or, if the trader deletes the now-closed grid meanwhile, with an
owner that no longer exists, reserves nothing, and that no stop can cancel.

Paper only, and it takes a reset (and a delete) inside one in-flight
placement, so the window is narrow. No money is at risk, but a paper record
that mixes a grid's fills into a manual position is exactly the attribution
loss ADR-0027 point 8 was written against.

## Evidence

**Derived** — found by the Quint model in
[`docs/verification/quint/grid_ownership.qnt`](../../verification/quint/grid_ownership.qnt);
nobody has reported it. The model reproduces it deterministically in two
scenarios:

- `bookResetLateGridOrderBug0862Test`: start → reset → manual open → late
  grid order. Both the trader and the grid hold the paper slot.
- `deletedGridLateOrderBug0862Test`: start → reset → delete → late grid order.
  The order's owner is deleted and the slot reads as unreserved.

A randomized trace (seed `0x1629545c9d184d`, 500 × 30) shows the consequence
outliving the order: the late order fills and leaves a position whose owner is
the deleted grid — a holding that no stop can reach, because `stopGridInternal`
refuses a deleted grid. Random simulation only reached it once the model's
exemption was narrowed to a grid that still holds something; the boolean
exemption it replaced went blind for the rest of the trace.

A second trace (seed `0x1db027884cf476`) adds the third shape. The grid's stop
cancels the late order, and while the stop runs its close it still counts as
occupying the slot — beside the manual position that is already there. Both
shapes are consequences the fix has to cover, not separate bugs.

The code paths that disagree:

- `src/services/alertEngine/gridRuntime.ts` `handleBookReset` writes
  `status: "closed"` for every occupying grid but does not stop calls in flight.
- `placeMissingOrders` awaits each `placeGridOrder` and never re-checks that its
  grid still exists or still occupies the slot between them.
- `src/services/paperExchange.ts` checks an opening order against
  `isGridSlotReservedForOther`, which covers *other grids* only — a manual
  position on the slot does not refuse a grid's own order.
- `reservedGridSlots` iterates the stored grids, so an order whose grid was
  deleted reserves nothing.

A test needs to reproduce it in `gridRuntime.test.ts` before the fix: hold
`placeGridOrder` on a deferred promise, call `paperTradingService.resetBook()`,
then open manually and release the promise.

## Cause

See Evidence. A book reset is an epoch change for the paper account, and the
grid runtime does not treat it as one.

## Fix

Proposed, not decided:

- Let a book reset invalidate in-flight grid calls the way `configure()` does
  (bump the generation), and have `placeMissingOrders` stop when the generation
  moved or its grid no longer occupies the slot.
- Optionally, make the paper exchange refuse a grid's opening order on a slot
  held by a manual position, so the exchange guard does not depend on the
  runtime being right.

## Acceptance criteria

- [x] A test reproduces both orderings and fails without the fix
- [x] The test passes with the fix
- [x] The two `...Bug0862Test` scenarios are inverted (the late order is
      refused) and the `lateOrderOwnerOnSlot` and `deletedLateOrderOwner`
      exemptions are removed from `invSingleOwner` and `invNoOwnerlessOrphan`,
      along with `lateOwnerGrids`
- [x] A late order of a running grid's reconcile, which rolls nothing back,
      is refused by the paper exchange itself (`isGridEntryRefused`)

## Resolution

Both proposals, as decided: a book reset bumps an epoch that ends a placement
pass begun before it (with the runtime's generation and the grid still stored
and occupying), and the paper exchange refuses a grid's opening order unless
its grid is stored, active and alone on the slot. A start that loses its pass
this way fails with `invalid-state:interrupted` and leaves the reset's
`closed`, or the delete, standing instead of restoring its previous record.

## Out of scope

- Live grid execution (FEAT-0035); grids are paper-only.

## Links

- [FEAT-0856](../features/FEAT-0856-grid-ownership-model.md)
- [ADR-0027](../../adr/0027-a-grid-bot-owns-an-order-set-and-its-position.md)
