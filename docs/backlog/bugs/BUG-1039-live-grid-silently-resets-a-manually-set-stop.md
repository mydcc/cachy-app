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
depends_on: [BUG-1037]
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

**Demonstrated in code:** `verifyStops` in `liveGridEnvironment.ts` runs every
30 seconds and treats a stop that is not exactly at the grid's price as gone. It
withdraws the openings and places the grid's stop again. **Inferred:** that is
what reset it, and the tab switch was a coincidence.

**Derived:** the grid places the stop through `placePositionTpSl` with the SL
alone. That endpoint replaces the whole plan, and an omitted leg is cancelled
(comments in `src/services/trade/tpSlService.ts`, BUG-0687). This explains the
lost TP. `modifyPositionTpSl` sends both legs.

## Fix

Decided (ADR-0031 decision 5, amended 2026-12-26):

- A venue stop closer to the price than the grid's still protects and is kept.
- A stop that is missing or further away is restored.
- A change to a resting plan always carries both SL and TP, so the trader's TP
  survives.
- If the grid's own stop moves, the tighter of the two holds.
- The grid names every stop it changes.

## Money consequence

The planned loss grows without the trader knowing: here from about 0.05 to 0.63
USDT, on a larger grid by the same ratio.

## Acceptance criteria

- [ ] A test with a stop moved toward the price keeps it, for long and short, and fails without the fix
- [ ] Keeping it does not withdraw the openings
- [ ] A removed or loosened stop is still restored
- [ ] A TP set by hand survives a restored and a moved stop
- [ ] Every stop the grid changes is named to the trader
- [ ] A position closed by the trader's tighter stop is booked like any venue close
- [ ] Verified live: a tightened stop and a TP survive two minutes

## Out of scope

The grid's stop distance.
