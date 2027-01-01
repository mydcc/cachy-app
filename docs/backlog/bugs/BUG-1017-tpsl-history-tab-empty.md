---
id: BUG-1017
title: "TP/SL history tab stays empty after TP/SL orders were placed, changed and removed"
type: bug
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: trade-panel
data_class: none
adr: none
depends_on: []
---

# BUG-1017 — TP/SL history tab stays empty after TP/SL orders were placed, changed and removed

## Symptom

The TP/SL tab shows nothing under History although TP and SL orders existed, were modified and ended with their positions.

## Evidence

**Demonstrated** (2026-12-25, trader observation); the pending list was correctly empty.
Seen again the same day after a position was closed by its stop.

**Demonstrated** (2026-12-27, live Bitunix account, 1.6.0-beta.748): Bitunix sent rows,
but the tab said there were no orders. The answer is `{ total, orderList }`. Each row
has `id`, `positionId`, `symbol`, `base`, `quote`, `tpPrice`, `tpStopType`,
`tpOrderType`, `tpOrderPrice`, `tpQty`, the same five fields for `sl`, `status`,
`ctime` and `triggerTime`.

- `status` was `FILLED`, `SYSTEM_CANCELED` or `CANCELED`. There is one status per row,
  not one per level.
- `triggerTime` is null unless a level fired.
- A level that is not set has a null price. Its order type is null too, its order
  price null or `"0"`.

## Cause

`fetchTpSlOrders` in `src/services/trade/tpSlService.ts` reads `data.rows`. The
history carries its rows in `orderList`, as `docs/bitunix-api/06_tp_sl.md` says, so
the list is always empty. An answer without a known list looks like "no orders".

A second gap hides behind it (**derived**): the history is only asked for the symbol on
the screen and for symbols with an open position. A position that was just closed has
neither if the trader has moved on.

## Fix

- The Bitunix history reads `orderList`. The pending list keeps reading `rows`.
- The venue returns 10 rows unless asked (`limit`, at most 100). Read with 100 and page
  with `skip` until `total` rows are there. Fewer rows than `total`, also an empty list
  with a `total` above 0, is an incomplete read.
- An empty `orderList` with a `total` of 0 means "no orders". An answer without the
  list counts as a failed read of that symbol. The rows of the other symbols stay, with a notice that the list is
  incomplete.
- The history also covers symbols whose position was closed in this session.
- The status is shown once per row. A row with two levels that fired does not say which
  one, so Cachy does not claim it. A row with one level does.

## Money consequence

The trader cannot check afterwards whether a stop was triggered and at what price.

The read stops after 5 pages (500 rows per symbol) and then shows the
incomplete notice.

## Acceptance criteria

- [x] The venue response for an account with ended TP/SL orders is recorded as field names only
- [x] The tab shows those orders; a test with the recorded shape fails without the fix
- [x] The history of a position that was just closed appears although its symbol is not on the screen
- [x] A filled, a cancelled and a system-cancelled plan are told apart in words
- [x] A row with two levels does not claim which one fired
- [x] An empty list with `total` 0 says "no orders"; an answer without a list is shown as a failed read
- [x] More than one page of rows is read completely; fewer rows than `total` show the incomplete notice
- [x] If one symbol fails, the others are shown with a notice that the list is incomplete
- [x] The pending list is unchanged
- [x] New texts exist in German and English

## Out of scope

Pending TP/SL list. The LINKUSDT stop of 2026-12-25 (shown at 7.87, chart low about
7.905): with a working history the trader can look up its trigger price.
