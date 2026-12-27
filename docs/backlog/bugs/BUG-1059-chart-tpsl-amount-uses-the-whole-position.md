---
id: BUG-1059
title: "The amount on a partial TP/SL line is calculated with the whole position"
type: bug
status: ready
priority: P2
milestone: none
editions: [community, pro, private]
area: chart
data_class: none
adr: none
depends_on: []
---

# BUG-1059 — The amount on a partial TP/SL line is calculated with the whole position

## Symptom

The chart label of a take-profit or stop shows a percentage and an amount. For a
partial plan the amount is that of the whole position. A take-profit covering half
of the position shows twice the profit it will realize.

## Evidence

**Demonstrated** (2026-12-27, live Bitunix account, 1.6.0-beta.748): the label of
a partial take-profit showed the price difference times the full position size.

## Cause

`src/services/chart/priceLineManager.ts` passes `position.size` to
`formatDistance` for both lines. The chart hands over only the price of the plan,
not its quantity.

## Fix

Use the plan's quantity when it is a partial plan, and the position size when it
covers the whole position. A quantity above the position size counts as the
position size, since a TP/SL cannot close more than there is. The percentage does
not depend on the quantity and stays.

## Money consequence

The trader expects a profit, or fears a loss, that this level does not produce.

## Acceptance criteria

- [ ] A partial level shows its own amount; a test fails without the fix
- [ ] A level for the whole position still uses the position size
- [ ] A quantity above the position size is limited to it
- [ ] The amount follows the line while it is dragged

## Out of scope

Drawing several levels ([BUG-1058](BUG-1058-chart-and-card-show-one-tpsl-per-symbol.md)).
