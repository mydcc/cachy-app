---
id: BUG-1059
title: "The amount on a partial TP/SL line is calculated with the whole position"
type: bug
status: done
assignee: opencode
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
not its quantity. While a line is dragged only the line moves, its label does not.

## Fix

Size, entry price and side come from the position the plan belongs to (`positionId`),
not from the first position of the symbol. Use the plan's quantity when it has one, but
never more than that size, since a TP/SL cannot close more than there is. Without a
quantity, or with 0, use the position size; but if the other level of the same row has a
price and a quantity and this one has none, the amount is unknown and only the price is
shown. If the plan's position is not known, the
label shows the price without amount and percentage. This needs no decision about the
kind of plan. The label is calculated again when
the line, the plan or the position size changes. The percentage does not depend on the
quantity and stays.

## Money consequence

The trader expects a profit, or fears a loss, that this level does not produce.

## Acceptance criteria

- [x] A partial level shows its own amount; a test fails without the fix
- [x] On a hedge account a level of the second side uses that side's size, entry and direction; a test fails without the fix
- [x] A level whose position is unknown shows no amount
- [x] A level without a quantity, or with 0, uses the position size, unless the other level of the same row has a price and a quantity and this one has none; then no amount is shown
- [x] A quantity above the position size is limited to it, also after part of the position was closed
- [x] Amount and percentage follow the line while it is dragged; a test fails without the fix
- [x] Paper mode shows the same

## Done

On branch `fix/bug-1058-all-tpsl-plans`, with
[BUG-1058](BUG-1058-chart-and-card-show-one-tpsl-per-symbol.md).

## Out of scope

Drawing several levels ([BUG-1058](BUG-1058-chart-and-card-show-one-tpsl-per-symbol.md)).
