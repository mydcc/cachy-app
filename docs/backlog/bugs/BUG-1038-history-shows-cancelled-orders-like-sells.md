---
id: BUG-1038
title: "The history tab shows cancelled orders like executed sells"
type: bug
status: done
assignee: opencode
branch: fix/bug-1063-cancelled-orders
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-1038 — The history tab shows cancelled orders like executed sells

## Symptom

In the sidebar history, withdrawn grid orders read "limit sell", quantity 0,
fee 0, in the same red badge as the one order that filled (trader screenshot,
2026-12-25). No status is shown.

The one time shown per row matches when the order was placed, so when it was
cancelled cannot be read there.

## Evidence

**Demonstrated:** the screenshot. **Inferred:** the rows with quantity 0 are
the orders the grid cancelled.

## Fix

Name the status of each row and set cancelled orders apart, or filter them out
by default.

## Money consequence

The trader can read a cancelled order as a trade.

## Acceptance criteria

- [x] A cancelled order is recognisable as cancelled without reading the quantity
- [x] A test with a cancelled and a filled order covers it

## Out of scope

The journal.

## Done

Fixed together with [BUG-1063](BUG-1063-order-history-hides-that-an-order-was-cancelled.md):
the sidebar history is the same list.
