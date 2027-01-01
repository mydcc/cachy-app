---
id: BUG-1063
title: "The order history does not say that an order was cancelled"
type: bug
status: done
assignee: opencode
branch: fix/bug-1063-cancelled-orders
priority: P2
milestone: none
editions: [community, pro, private]
area: trade-panel
data_class: none
adr: none
depends_on: []
---

# BUG-1063 — The order history does not say that an order was cancelled

## Symptom

A cancelled order appears in the order history like a filled one: side, price and
the quantity 0. Nothing says that it never ran.

## Evidence

**Demonstrated** (2026-12-27, live Bitunix account, 1.6.0-beta.748): cancelled
orders were listed with quantity 0 and without a status.

## Cause

`OrderHistoryList.svelte` shows `order.filled` and never reads the status, although
the exchange sends one (`docs/bitunix-api/07_trade.md`: `FILLED`, `CANCELED`,
`PART_FILLED_CANCELED`, `EXPIRED`).

## Fix

Show the status of every order that was not completely filled, and its quantity as
filled of ordered. Known statuses are shown in words, an unknown one exactly as the
exchange names it and not shortened. Filled orders look as before.

## Money consequence

The trader can take a cancelled order for an execution, or a partly filled one for
a complete one.

## Acceptance criteria

- [x] Cancelled, expired and partly filled orders are named as such; a test fails without the fix
- [x] The row shows the filled and the ordered quantity when they differ
- [x] A status Cachy does not know is shown in full, not hidden
- [x] A completely filled order is shown as before
- [x] Status and quantities are readable at phone width
- [x] New texts exist in German and English

## Out of scope

The tooltip of a row
([BUG-1046](BUG-1046-history-tooltip-cannot-be-reached.md)).

## Done

The history row names every outcome other than a complete fill, shows filled of
ordered, and sets orders without any fill apart. Both history mappers now pass an
unread filled quantity on as unread instead of `0`, and "hide unfilled orders"
hides only what the exchange reported as zero. Readability at phone width is
built in by wrapping text; it has not been checked on a device.
