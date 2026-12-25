---
id: BUG-1036
title: "After stopping a live grid Cachy still shows a cancelled order"
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-1036 — After stopping a live grid Cachy still shows a cancelled order

## Symptom

After "Stop" on a live SOLUSDT grid, one sell order stayed in the sidebar count
("Orders (1)") and as a chart line (61.86) for more than 30 seconds, while the
grid read finished. Bitunix listed no open order. Switching to the Orders tab
removed it at once (trader report and screenshot, 2026-12-25, Bitunix).

An earlier report the same day, "third order cancelled more than ten seconds
late", may be the same effect; that is **inferred**. Another stop that day
removed all three at once.

## Evidence

**Demonstrated:** the screenshot shows the order in Cachy on a finished grid.
The empty venue list is the trader's report. **Inferred:** Cachy's open-order
list is stale after the cancel and is only re-read when the Orders tab opens.
Related: [BUG-1035](BUG-1035-live-grid-is-not-drawn-on-the-chart.md).

## Fix

Refresh the open orders after a grid stop, whatever sidebar tab is open.

## Money consequence

The trader sees an order that does not exist and may act on it, or learns to
distrust a display that could also be right.

## Acceptance criteria

- [ ] A test that stops a grid without the Orders tab open fails without the fix
- [ ] Count and chart lines drop as soon as the venue confirms the cancels

## Out of scope

Venue latency that Cachy cannot influence.
