---
id: BUG-1017
title: "TP/SL history tab stays empty after TP/SL orders were placed, changed and removed"
type: bug
status: ready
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

**Demonstrated** (2026-12-27, live Bitunix account, 1.6.0-beta.748): the exchange
answered with rows, the tab said that there are none. The answer is
`{ total, orderList }`. Each row has `id`, `positionId`, `symbol`, `base`, `quote`,
`tpPrice`, `tpStopType`, `tpOrderType`, `tpOrderPrice`, `tpQty`, the same five
fields for `sl`, `status`, `ctime` and `triggerTime`.

- `status` was `FILLED`, `SYSTEM_CANCELED` or `CANCELED`.
- `triggerTime` is null unless the level fired.
- A level that is not set has a null price. Its order type is null too, its order
  price null or `"0"`.

Seen again 2026-12-25: the History sub-tab stayed empty after LINKUSDT was
closed by its stop (trader report). To check together with this item: the last
screenshot showed that stop at 7.87 while the chart low was about 7.905, so
confirm the trigger price and fill in the exchange history (the stop may have
been moved after the screenshot).

## Cause

`fetchTpSlOrders` in `src/services/trade/tpSlService.ts` reads `data.rows`. The
history carries its rows in `orderList`, as `docs/bitunix-api/06_tp_sl.md` says, so
the list is always empty. An answer without a known list looks like "no orders".

## Money consequence

The trader cannot check afterwards whether a stop was triggered and at what price.

## Fix

Read `orderList` for the history. An answer that carries no list is an error, not
an empty history. Show the status, so a level that fired can be told from a
cancelled one.

## Acceptance criteria

- [x] The venue response for an account with ended TP/SL orders is recorded as field names only
- [ ] The tab shows those orders; a test with the recorded shape fails without the fix
- [ ] A level that fired is distinguishable from a cancelled one
- [ ] An answer without a list is shown as an error

## Out of scope

Pending TP/SL list.
