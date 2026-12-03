---
id: FEAT-0867
title: Show where a grid would liquidate on a venue, walked along its fill path, before start
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: feat/grid-leverage-liquidation-preflight
shipped: unreleased
---

# FEAT-0867 — Show where a grid would liquidate on a venue, walked along its fill path, before start

## Problem

The paper account never liquidates. A grid that a venue would wipe out
halfway down its range keeps running in the simulator, and the editor says
nothing about it. The worst-case figure assumes the stop-out fires, but at high
leverage the venue liquidates first, so the stop-out never gets a chance.
Grid fills are also booked at the leverage set in the trade panel, and the
editor never shows that number.

## Proposal

Before start, the editor shows an estimate of the venue liquidation price.

- **Model:** isolated margin on a linear contract. Each opening fill posts its
  notional divided by the leverage, minus its opening fee.
- **Fill path:** the worst case. The price sweeps through every opening level
  from the far side, and after each fill the liquidation price is recomputed.
  A level fills only if the price reaches it before the liquidation.
- **Leverage:** the one the paper account actually books a grid fill at
  (`paperFillLeverage`).
- **Maintenance rate:** taken from the venue tier the ladder's notional falls
  in. Without loaded tiers the estimate assumes none and says that it is too
  optimistic.
- **Warnings:**
  - the liquidation lies inside the range;
  - the liquidation comes before the stop-out;
  - the leverage is above the tier's maximum.

The editor warns but does not refuse a start.

## Acceptance criteria

- [x] A pure function walks the ladder's fills and returns the liquidation
      price, the levels filled before it, and whether it lies inside the range
      or before the stop-out (`gridLiquidation.test.ts`, hand-computed cases
      for long and short, with fee and maintenance)
- [x] The venue tier for a notional supplies the maintenance rate and the
      leverage cap
- [x] The editor shows the estimate and the warnings in both languages, and
      a component test pins both the warning case and the quiet case
- [x] The estimate uses the leverage the simulator books grid fills at

## Out of scope

- A leverage per grid document. That is a new strategy field in the core
  schema and changes the content hash, so it is its own item.
- Simulating liquidation in the paper account.
- Refusing a start, or asking for confirmation, when the liquidation comes
  before the stop-out. That changes what a start may do and needs a decision.
- Cross margin, tier deductions (`cum`) and COIN-M contracts.

## Open questions

None for this scope.

## Links

- Related: BUG-0875, ADR-0027 point 10 (worst case before start)
