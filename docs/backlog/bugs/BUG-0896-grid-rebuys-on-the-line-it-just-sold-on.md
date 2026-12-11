---
id: BUG-0896
title: A grid buys again on the line it just sold on, a tick after crossing it upwards
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: [BUG-0875]
assignee: claude
---

# BUG-0896 — A grid buys again on the line it just sold on, a tick after crossing it upwards

## Symptom

A long grid sold a level's position on a line, and a moment later opened a new
long on that same line when the price wobbled back by one tick. The trader saw
it as "the bot buys while the price rises": a LINKUSDT paper grid sold on 7.543
and bought again on 7.543 two minutes later, after doing the same on 7.533. Each
such pair pays two fees and earns no grid step, and leaves the grid holding a
position at the top of the move. A short grid did the mirror image on the way
down, so long and short grids looked alike.

## Evidence

**Demonstrated.** The trader's paper journal of 2026-12-06 (LINKUSDT, long,
relative range ±1 %, 16 levels) shows a close at 7.543 followed by an opening
at 7.543. Tests in `gridRuntime.test.ts` and `gridBacktest.test.ts` reproduce it and
fail without the fix.

## Cause

BUG-0875 held back an opening order whose line was on the wrong side of the
price, and released it once the price had passed that line by any amount
(`notifyPrice`: `price.gt(longThreshold)`, threshold = the opening line). Every
book change also re-ran `placeMissingOrders`, which placed the opening as soon
as its line was below the price (`restsAsMaker`). So once the lower level sold
on line k, the level opening on line k was placed a tick later, on the line
just touched. The backtest replayed the same rule on closes
(`gridBacktest.ts`: `close.gt(slot.openPrice)`).

This breaks the one-level gap every grid keeps: the line touched last carries
no order, only buys rest below it and only sells above it.

## Fix

- The runtime keeps the line a run touched last: the line of its latest own
  fill, or the line a watched price move reached, or the start price until
  either happens (`GridRuntimeRecord.lastTouch`, persisted). Which is later is
  decided by fill order, never by clock: a price touch records the id of the
  newest own fill and counts only while that is still the newest one (a venue's
  clock and this device's differ). A resume and a returning trend filter
  restart from the current price.
- An opening order rests only on a line strictly below that line (long) or
  strictly above it (short), in addition to resting as a maker.
- A held-back level is released once the price reaches the line it would close
  on, not its own opening line.
- The backtest releases a held-back level on a close at or beyond its closing
  line.

The start is unchanged (ADR-0027 point 13, research doc §1.2): every long level
below the start price rests at once. `open_on_start` is unchanged.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] Long: after selling on line k, a tick above k and back does not open on k
- [x] Long: a level above the start rests only once the price reached the line above it
- [x] Short: mirrored
- [x] Backtest follows the same rule

## Out of scope

- Fee threshold semantics (review finding M4 of #4806).

## Links

- BUG-0875, ADR-0027
