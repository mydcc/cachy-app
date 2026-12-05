---
id: BUG-0883
title: A live grid stalls for good on a resting order the venue no longer knows
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0031
depends_on: []
---

# BUG-0883 — A live grid stalls for good on a resting order the venue no longer knows

## Symptom

A live grid places nothing any more, and no later read recovers it.

## Evidence

**Derived.** `readVenueSnapshot` (`src/services/alertEngine/liveGridReconcile.ts`)
asks by id for every resting grid order missing from the pending list and
throws `order-detail-missing` when the venue answers that it does not know it.
The book stays owed, the cached order stays resting, so every later read asks
and throws again.

## Cause

Halting is intended (ADR-0031: an unaccountable order halts placements), but
there is no way out: neither the trader nor a later read can settle the order.

## Fix

Needs a decision before it is built: what settles such an order. Whatever it
is, it must not guess a fill or a cancel (money path), and the trader must be
told which order halts the grid.

## Acceptance criteria

- [ ] The halted grid names the order that halts it
- [ ] The decided way out is covered by a test that fails without it
- [ ] Nothing is placed while the order's fate is unknown

## Out of scope

- Adopting or cancelling orders Cachy cannot account for.

## Links

- [`FEAT-0879`](../features/FEAT-0879-live-grid-on-bitunix.md)
- [ADR-0031](../../adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md)
