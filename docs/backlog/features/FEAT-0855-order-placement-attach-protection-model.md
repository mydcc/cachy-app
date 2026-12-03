---
id: FEAT-0855
title: Model order placement and protection confirmation as a state machine
type: feature
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: feat/order-placement-quint-model
shipped: unreleased
---

# FEAT-0855 — Model order placement and protection confirmation as a state machine

## Problem

Placing an order with attached stop-loss and take-profit is a multi-step
protocol: the entry reaches the venue first, the protection orders follow, and
any step can fail independently (rejected SL, timeout, partial fill, venue
desync). Today the failure paths are covered by unit tests around
`orderPlacementService`, but nothing proves the *interleavings* — in
particular that an entry is never reported placed or protected while neither is
actually at the venue, and that a stop which never lands is retried only a
bounded number of times and then surfaced loudly, rather than the position
being closed on the app's own initiative.

## Proposal

A second Quint specification next to
[`docs/verification/quint/oms_reconciliation.qnt`](../../verification/quint/oms_reconciliation.qnt)
models the placement protocol as a state machine:

- entry submit → entry acknowledged, rejected, or unknown (request timed out)
- SL and TP attach, each independently landing or not
- the bounded standalone stop retry, and giving up loudly as the last resort —
  there is no rollback and no emergency close, by design
- the reported `stopLoss` / `takeProfit` state and the venue's actual resting
  orders

`npm run verify:quint` picks the file up automatically (it globs
`docs/verification/quint/*.qnt`). The invariant catalog gains the corresponding
entries in [`docs/verification/invariants.md`](../../verification/invariants.md).

## Acceptance criteria

- [x] `docs/verification/quint/order_placement_attach.qnt` typechecks and is
      picked up by `npm run verify:quint` without a script change.
- [x] At least these invariants are encoded and checked: a position is never
      marked protected without a resting SL at the venue (P1); a rejected entry
      leaves no position record behind (P4); and, in place of the two
      rollback / emergency-close properties, their production counterparts —
      an open entry without a confirmed stop is always reported loudly (P2),
      and the entry is sent once, never closed by the placement, with bounded
      stop retries (P3). See "Rewritten criterion" below.
- [x] Each invariant is falsified by a deliberate mutation of the spec (prove
      the guard is load-bearing, not that the model agrees with itself):
      `npm run verify:quint:mutations`, ten mutations, run in CI.
- [x] At least four deterministic `quint test` scenarios cover the historical
      failure modes named in `orderPlacementService`'s tests (nine scenarios).
- [x] `docs/verification/invariants.md` lists the new invariants with their
      production origin.

### Rewritten criterion

The original second criterion asked for "a rollback never leaves an
unprotected entry open without an emergency close" and "an emergency close runs
at most once per position". Production has neither: `orderPlacementService.ts`
states that the entry is never closed automatically (FEAT-0013, FEAT-0021), and
no other caller of `placeEntryGroup` closes on an unprotected result. Modeling
those two properties would have checked a protocol that does not exist. They
were replaced by the properties the real protocol relies on instead — loud
reporting (P2) and no automatic close (P3) — and P3's mutation set includes
adding an automatic close, so introducing one later fails CI until the model
and this decision are revisited together.

## Out of scope

- Changing production placement behavior. A counterexample found by the model
  becomes its own bug item; this item only builds the model.
- Order types and venue-specific payload mapping ([FEAT-0021](FEAT-0021-order-types.md)).
- Grid-leg placement ([FEAT-0856](FEAT-0856-grid-ownership-model.md)).

## Open questions

- Whether the emergency-close retry loop is modelled as bounded retries or as
  an unbounded fair scheduler. Bounded is the current default for the OMS
  model; the retry count is small enough that it does not change tractability.

## Links

- [`src/services/orderPlacementService.ts`](../../../src/services/orderPlacementService.ts)
- [`docs/verification/invariants.md`](../../verification/invariants.md)
- [FEAT-0021](FEAT-0021-order-types.md)
