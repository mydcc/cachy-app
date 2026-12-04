---
id: FEAT-0876
title: Keep a running grid at the leverage its liquidation gate checked
type: feature
status: idea
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: ADR-0027
depends_on: [FEAT-0874]
---

# FEAT-0876 — Keep a running grid at the leverage its liquidation gate checked

## Problem

The liquidation gate (FEAT-0874) checks a grid at start, at the leverage it
will fill at. A grid that states no `leverage` of its own fills at the
account's leverage when each level fills, not when it started. Raising the
account leverage after start books later fills at a leverage the gate never
checked, so the liquidation can move in front of the stop. A resume is not
gated either.

## Proposal

Pin the leverage the gate checked into the run, and book the grid's opening
fills at it, so the check holds for the whole run. Gate a resume the same way
as a start.

## Acceptance criteria

- [ ] A grid without its own leverage keeps booking fills at the leverage it was gated at, whatever the account leverage does after start.
- [ ] A resume runs the liquidation gate and refuses or asks like a start does.
- [ ] A reload keeps the pinned leverage.

## Out of scope

Re-gating a window that trailed into larger notional (FEAT-0872), live
exchange leverage.

## Open questions

- Pin the gated leverage in the runtime record, or require every grid to
  state its own leverage and drop the account fallback? Pinning keeps the
  current editor; requiring it is simpler and makes the number visible.
