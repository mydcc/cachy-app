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
lost TP. `modifyPositionTpSl` changes the plan in place, but it too sends only
the legs it is given; the caller has to pass both.

**Not explained:** how a TP deleted on Bitunix came back, and what is sent on a
tab switch. Placing the SL alone can remove a TP, not restore one.

## Fix

Decided (ADR-0031 decision 5, amended 2026-12-26):

- A venue stop closer to the price than the grid's still protects and is kept.
- A stop that is missing or further away is restored.
- If the grid's own stop moves, the tighter of the two holds.
- The grid names every stop it changes.

**What counts as a tighter stop.** Checked per side, so a neutral grid has two:

| Stop at the venue | The grid |
| --- | --- |
| covers the whole position, mark price, between mark and grid stop | keeps it, goes on trading |
| the same, but triggered on the last price | keeps it, says so, opens nothing new (owner decision, 2026-12-26) |
| set for a quantity instead of the whole position | leaves it alone and sets its own stop as well; opens nothing until that one rests |
| already passed by the mark price | opens nothing and reads the position again, because it may be closing; if it is still open, restores its own stop |

**How the grid writes.**

- Today it reads only the stop prices. It has to read the whole plan: both legs
  with price, trigger and order type.
- The read comes right before the write, never from a cache. Otherwise a stop
  tightened in between is widened, or a deleted TP comes back.
- An existing plan is changed in place with both legs, the TP exactly as read.
  Without a plan, the stop is placed alone.
- If the plan cannot be read or is ambiguous, nothing is sent. The openings stay
  withdrawn, the grid says why and tries again.
- One exception: if the read fails for a position the grid has just opened and
  that has had no stop yet, the stop is placed alone. A missing stop is worse than
  a lost TP. The plan is read back afterwards, and a TP that got lost is named.

**To find out first:** which path restored the deleted TP and what a tab switch
sends. If a test finds no such write, record that here.

## Money consequence

The planned loss grows without the trader knowing: here from about 0.05 to 0.63
USDT, on a larger grid by the same ratio.

## Acceptance criteria

- [ ] A test with a stop moved toward the price keeps it, for long, short and one side of a neutral grid, and fails without the fix
- [ ] Keeping a mark-price stop does not withdraw the openings
- [ ] A tighter last-price stop is kept, named, and holds back new openings
- [ ] A partial stop, or one the mark has passed, is not taken for the position's protection
- [ ] A removed or loosened stop is still restored
- [ ] When the grid's stop moves, the tighter of the two holds, in both directions
- [ ] A stop tightened after the last check but before the write is not widened; one tightened during the write is named to the trader
- [ ] A TP set by hand survives a restored and a moved stop with the same price and trigger type; the test checks what is sent
- [ ] A deleted TP stays deleted over two checks, and a tab switch sends no TP/SL change
- [ ] With an unreadable plan nothing is sent, and the grid says why; only the first stop of a new position is still placed
- [ ] Every stop the grid changes is named to the trader
- [ ] A position closed by the trader's tighter stop is booked like any venue close
- [ ] Verified live: a tightened stop and a TP survive two minutes
- [ ] New texts exist in German and English

## Out of scope

The grid's stop distance.
