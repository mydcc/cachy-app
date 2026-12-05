---
id: BUG-0883
title: A live grid stalls for good on a resting order the venue no longer knows
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0031
depends_on: []
assignee: claude
branch: fix/live-grid-forgotten-order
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

Decided by the owner on 2026-12-05: the trader confirms "checked at the
exchange" for the named order. The venue's detail still wins if it answers
again. Otherwise the order's trades are booked as filled and the rest counts
as cancelled (ADR-0031 decision 8). Nothing settles on its own: a settlement
that fails, or an account switch, spends the confirmation.

## Acceptance criteria

- [x] The halted grid names the order that halts it
- [x] The decided way out is covered by a test that fails without it
- [x] Nothing is placed while the order's fate is unknown

## Out of scope

- Adopting or cancelling orders Cachy cannot account for.

## Links

- [`FEAT-0879`](../features/FEAT-0879-live-grid-on-bitunix.md)
- [ADR-0031](../../adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md)
