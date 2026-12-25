---
id: BUG-1039
title: "A live grid silently replaces a stop the trader tightened by hand"
type: bug
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0031
depends_on: []
---

# BUG-1039 — A live grid silently replaces a stop the trader tightened by hand

## Symptom

Live SOLUSDT short grid with a position, 2026-12-25 (trader screenshots). The
trader moved SL and TP on the Bitunix chart (SL 61.23, TP 60.65) and Cachy drew
both. Shortly after, the SL was back at the grid's 65.70. The trader saw this
when opening the TP/SL tab, reported the TP as gone, and could no longer change
TP/SL from the Cachy chart.

Later the same session (trader report): deleting the TP on the Bitunix chart,
Cachy set it again while the grid's close order rested, and a TP changed on
Bitunix was set anew each time the sidebar tab was switched. A stop set by hand
at 64.86 was still shown in Cachy at that point. What Cachy sends on a tab
switch is not checked.

## Evidence

**Demonstrated:** SL 61.23 on venue and Cachy, later SL 65.7 in Cachy.
**Demonstrated in code:** `verifyStops` in `liveGridEnvironment.ts` treats a
stop that is not at the grid's price as gone, withdraws the openings and places
the grid's stop again (ADR-0031 decision 5). **Inferred:** that is what reset
it, and the tab switch was a coincidence. Whether the new stop request also
removes a TP is not checked.

## Fix

A stop that is tighter than the grid's still protects: keep it. If the grid
must hold its own price, say so before and after it changes the venue stop.

## Money consequence

The planned loss grows without the trader knowing: here from about 0.05 to 0.63
USDT, on a larger grid by the same ratio.

## Acceptance criteria

- [ ] A test with a stop moved toward the price fails without the fix
- [ ] A removed or loosened stop is still restored
- [ ] Every stop the grid changes is named to the trader
- [ ] A TP set by hand survives

## Out of scope

The grid's stop distance.
