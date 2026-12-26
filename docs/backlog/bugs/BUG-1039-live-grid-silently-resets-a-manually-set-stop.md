---
id: BUG-1039
title: "A live grid silently replaces a stop the trader tightened by hand"
type: bug
status: done
assignee: claude
branch: fix/bug-1039-keep-traders-tighter-stop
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

**Which path restored the deleted TP:** none was found. The TP/SL tab only reads;
a test leaves, reopens and switches it and sees no write. TP/SL of a position is
written by the TP/SL dialog and the chart drag on the trader's action, by the
order placement when it sets an entry's stop, and by the grid, which sent the
stop alone. What the trader saw is not explained; the live check covers it.

## Money consequence

The planned loss grows without the trader knowing: here from about 0.05 to 0.63
USDT, on a larger grid by the same ratio.

## As built

- Read, judgement and write run in the queue of the symbol
  (`holdPositionStop`), so a stop changed while another change is under way is
  judged anew.
- A stop at the price the grid last sent is its own and follows the grid both
  ways. After a reload that price is unknown: a closer stop is then kept.
- A stop the trader moves in the instant between the read and the write is
  overwritten unseen. The venue offers no conditional write, so every replaced
  stop is named and the trader asked to check it.
- The venue names no scope for a plan. One without a quantity counts as covering
  the whole position; **not verified live** that Bitunix leaves it out there.
- Without a mark price a closer stop is left alone and nothing new opens.
- A failed periodic check still proves nothing gone. An answer that cannot be
  told apart holds back new openings.
- The first stop goes out unread only if this session's own fills opened the
  whole position. After a restart the plan has to be read.
  The read gets three seconds in all. If it breaks off after rows that name a
  stop on the position, nothing is sent. Whether a take-profit still rests is
  looked up five seconds after an unread stop; until then it is named as
  possibly lost.
- A refused stop is tried again on every pass five times, then every five
  seconds: at first the unprotected position comes before the venue's load.
- A grid's own stop is not judged against the mark price. The grid ends itself
  when the mark reaches it, and rewriting it would only be refused.
- The notices last as long as the page and the position.

## Acceptance criteria

- [x] A test with a stop moved toward the price keeps it, for long, short and one side of a neutral grid, and fails without the fix
- [x] Keeping a mark-price stop does not withdraw the openings
- [x] A tighter last-price stop is kept, named, and holds back new openings
- [x] A partial stop, or one the mark has passed, is not taken for the position's protection
- [x] A removed or loosened stop is still restored
- [x] When the grid's stop moves, the tighter of the two holds, in both directions
- [x] A stop tightened after the last check but before the write is not widened; one tightened during the write is named to the trader
- [x] A TP set by hand survives a restored and a moved stop with the same price and trigger type; the test checks what is sent
- [x] A deleted TP stays deleted over two checks, and a tab switch sends no TP/SL change
- [x] With an unreadable plan nothing is sent, and the grid says why; only the first stop of a new position is still placed
- [x] Every stop the grid changes is named to the trader
- [x] A position closed by the trader's tighter stop is booked like any venue close
- [ ] Verified live: a tightened stop and a TP survive two minutes
- [x] New texts exist in German and English

## Out of scope

The grid's stop distance.
