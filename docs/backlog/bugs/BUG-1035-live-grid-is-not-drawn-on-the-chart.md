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
Orders tab, same grid and orders. The table is the trader's report. The cause is
not investigated; that the Orders tab removes or replaces the lines is
**inferred**.

An earlier note here said live mode draws no lines at all. That was wrong: the
screenshots behind it were taken after the Orders tab had been open or with it
open.

## Fix

The grid lines must not depend on which sidebar tab is, or was, open.

## Money consequence

The trader cannot see on the chart where real orders rest.

## Acceptance criteria

- [ ] A test that opens the Orders tab with a live grid fails without the fix
- [ ] Lines stay while the orders rest, whatever tab is open
- [ ] They go when the grid stops
- [ ] No line suggests a resting order when none rests

## Out of scope

Editing a grid from the chart.
