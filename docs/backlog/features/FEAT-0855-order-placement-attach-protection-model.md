---
id: FEAT-0855
title: Model order placement and attach-protection rollback as a state machine
type: feature
status: ready
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# FEAT-0855 — Model order placement and attach-protection rollback as a state machine

## Problem

Placing an order with attached stop-loss and take-profit is a multi-step
protocol: the entry reaches the venue first, the protection orders follow, and
any step can fail independently (rejected SL, timeout, partial fill, venue
desync). Today the failure paths are covered by unit tests around
`orderPlacementService`, but nothing proves the *interleavings* — in
particular that an entry is never marked protected while its stop is not
actually resting at the venue, and that a rollback or emergency close cannot
run twice for the same position.

## Proposal

Add a second Quint specification next to
[`docs/verification/quint/oms_reconciliation.qnt`](../../verification/quint/oms_reconciliation.qnt)
that models the placement protocol as a state machine:

- entry submit → entry acknowledged / rejected
- SL and TP attach, each independently succeeding, failing, or timing out
- rollback on partial failure, emergency close as the last resort
- the position record's `protected` flag and the venue's actual resting orders

`npm run verify:quint` picks the file up automatically (it globs
`docs/verification/quint/*.qnt`). The invariant catalog gains the corresponding
entries in [`docs/verification/invariants.md`](../../verification/invariants.md).

## Acceptance criteria

- [ ] `docs/verification/quint/order_placement_attach.qnt` typechecks and is
      picked up by `npm run verify:quint` without a script change.
- [ ] At least these invariants are encoded and checked: a position is never
      marked protected without a resting SL at the venue; a rollback never
      leaves an unprotected entry open without an emergency close; an emergency
      close runs at most once per position; a rejected entry leaves no
      position record behind.
- [ ] Each invariant is falsified by a deliberate mutation of the spec (prove
      the guard is load-bearing, not that the model agrees with itself).
- [ ] At least four deterministic `quint test` scenarios cover the historical
      failure modes named in `orderPlacementService`'s tests.
- [ ] `docs/verification/invariants.md` lists the new invariants with their
      production origin.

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
