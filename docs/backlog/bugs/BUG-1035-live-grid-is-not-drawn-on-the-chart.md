---
id: BUG-1035
title: "A running live grid is not drawn on the chart"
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

# BUG-1035 — A running live grid is not drawn on the chart

## Symptom

A live SOLUSDT short grid was active with three resting orders (61.04, 61.45,
61.85). The SOLUSDT chart window, 5m, showed neither the levels nor the range,
and nothing changed when the grid was started (screenshot, 2026-12-25).

## Evidence

**Demonstrated:** the screenshot. The cause is not investigated.

After switching to paper mode, with no order resting anywhere, the same chart
showed grid lines at 60.64, 61.04, 61.45 and 61.85 (screenshot). So the drawing
works there and is missing, or was not refreshed, while the grid was live. Which
grid those lines belong to is not verified. The trader's assumption that paper
mode draws the lines and live mode does not is confirmed for this case: back in
live mode with three resting orders, the chart showed no grid line on 5m or 1h,
while the venue's chart showed all three (screenshots, 2026-12-25).
[FEAT-0820](../features/FEAT-0820-grid-bot-controls-and-chart-visualisation.md)
is done and names a chart visualisation.

## Fix

Draw the levels and the range of a running live grid on the chart of its symbol.

## Money consequence

The trader cannot see on the chart where real orders rest.

## Acceptance criteria

- [ ] A test with a live grid fails without the fix
- [ ] Resting levels appear when the grid starts and go when it stops
- [ ] They appear on every timeframe of the symbol
- [ ] No line suggests a resting order when none rests

## Out of scope

Editing a grid from the chart.
