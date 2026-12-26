---
id: BUG-1035
title: "Opening the Orders tab removes a live grid's lines from the chart"
type: bug
status: specced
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
that overlay is empty. An order that arrived by WebSocket carries no client id,
so it is drawn as an ordinary order. The Orders tab reads the orders by REST, the
client id appears, and the line vanishes.

## Fix

Draw a live grid's resting orders from the open orders, marked as grid orders,
with or without a client id. Check whether the lines can be dragged: moving a
grid order by hand would take it out of the grid's plan, so they stay read-only.

## Money consequence

The trader cannot see on the chart where real orders rest.

## Acceptance criteria

- [ ] A test that opens the Orders tab with a live grid fails without the fix
- [ ] Lines stay while the orders rest, whatever tab is open
- [ ] They go when the grid stops
- [ ] A grid line cannot be dragged into an order change
- [ ] No line suggests a resting order when none rests

## Out of scope

Editing a grid from the chart.
