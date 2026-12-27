---
id: BUG-1035
title: "Opening the Orders tab removes a live grid's lines from the chart"
type: bug
status: done
assignee: claude
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-1035 — Opening the Orders tab removes a live grid's lines from the chart

## Symptom

The chart lines of a live grid depend on the sidebar tab (trader tests with a
SOLUSDT short grid, 2026-12-25):

| Sidebar tab at start | Chart |
| --- | --- |
| Bots | lines drawn; gone after switching to Orders, and switching back does not restore them |
| Orders | lines appear one by one for a moment and vanish |
| TP/SL (tried twice) | lines drawn and stay |

The orders themselves rest on the venue in all cases.

## Evidence

**Demonstrated:** screenshots with three lines on the Bots tab and none on the
Orders tab, same grid and orders. The table is the trader's report.

An earlier note here said live mode draws no lines at all. That was wrong: the
screenshots behind it were taken after the Orders tab had been open or with it
open.

## Cause

**Demonstrated in code.** `CandleChartView.svelte` hides every order whose client
id belongs to a grid, because the grid overlay is meant to draw it. In live mode
that overlay is empty. The venue sends the client id
with its WebSocket orders (`docs/bitunix-api/08_websocket.md`), but
`updateOrderFromWs` (`src/stores/account.svelte.ts`) drops it. Such an order is
therefore drawn as an ordinary one. The Orders tab reads the orders by REST, the
client id appears, and the line vanishes.

## Fix

Keep the client id of WebSocket orders, on creation and on update. Then draw a
live grid's resting orders from the open orders and mark them as grid orders. An
order is recognised by its client id, never by its price: a manual order can rest
at the same price. The grid keeps no order ids of its own.

The line reads "Grid Buy Limit" or "Grid Sell Limit" (the price is on the scale) and
is dotted like the levels of a simulated grid. Those stay with their overlay.

No resting order's entry line can be dragged on the chart, a grid's or a manual
one, and that stays so: moving a grid order by hand would take it out of the grid's
plan.

A line must not outlive its order either:

- The open orders are read again whenever the private stream comes back and after an
  account switch, whatever tab is open. After a login only they are read, not the
  account and the positions.
- A read applies the pushes that came while it ran to its own answer. A push that is
  older by its modification time, or names less filled, is left out; the end of an
  order always counts.
- An empty symbol, price, quantity, leverage, margin mode or position mode in a push
  leaves the known value alone. An empty TP/SL clears it, as it can mean that none
  is set.
- `EXPIRED` and `REJECTED` end an order like `CANCELED` does.

A late push for an order the read no longer lists keeps that order until the next
read ([BUG-1036](BUG-1036-stopping-a-live-grid-cancels-the-last-order-late.md)).

## Money consequence

The trader cannot see on the chart where real orders rest.

## Acceptance criteria

- [x] A test of the push and the Orders tab's read with a live grid fails without the fix
- [x] Lines stay while the orders rest, whatever tab is open
- [x] They go when the grid stops
- [x] A grid line cannot be dragged into an order change
- [x] A WebSocket order keeps its client id, and its line survives the REST read
- [x] A manual order at the same price is not marked as a grid order and can be changed as before
- [x] No line suggests a resting order when none rests

## Out of scope

Editing a grid from the chart. Live grids run on Bitunix only, so the order channel
of Bitget is unchanged.
