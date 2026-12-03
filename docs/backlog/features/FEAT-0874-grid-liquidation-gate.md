---
id: FEAT-0874
title: Refuse a grid start whose liquidation comes before its stop
type: feature
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: ADR-0027
depends_on: []
---

# FEAT-0874 — Refuse a grid start whose liquidation comes before its stop

## Problem

FEAT-0867 only warns. A live account would be liquidated before the stop ever
fires; the paper account never liquidates and shows results that cannot occur.

## Proposal

ADR-0027 point 17: the path liquidation at the grid's own leverage gates the
start (`liquidation-before-stop`, `leverage-above-limit`); the editor offers
the highest whole leverage that keeps the liquidation beyond the stop; without
a price stop or tiers the start needs an explicit confirmation.

## Acceptance criteria

- [ ] The estimate uses the grid's leverage when set, else the account leverage.
- [ ] A start with liquidation before the stop is refused with its own message (DE/EN).
- [ ] A start above the tier's maximum leverage is refused.
- [ ] The editor computes and applies the max safe leverage with one click.
- [ ] Indicator-only stops or unknown tiers require a confirmation dialog naming the reason.
- [ ] Liquidation beyond the stop starts without a dialog.

## Out of scope

Simulating liquidation in the paper account.

## Open questions

None.

## Links

ADR-0027 point 17, `src/lib/calculators/gridLiquidation.ts`. Builds on FEAT-0867 (#4716) and FEAT-0869 (#4718); add both to `depends_on` and promote to `ready` once they are merged.
