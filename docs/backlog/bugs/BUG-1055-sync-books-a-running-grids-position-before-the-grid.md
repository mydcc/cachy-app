---
id: BUG-1055
title: "The sync books a running grid's closed position before the grid does, and it counts twice"
type: bug
status: specced
priority: P0
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: [BUG-1054]
---

# BUG-1055 — The sync books a running grid's closed position before the grid does, and it counts twice

## Symptom

A live grid's position closes while the grid has not written any row of it to the
journal yet, for example after a connection gap. A position sync in that moment books the
position. The grid then writes its own rows, and the result is in the journal twice.

## Evidence

**Demonstrated in a test** in the review of BUG-1054 (`syncService` with a mocked venue
and journal, same result without that fix), not yet seen live: a running grid holds
BTCUSDT long, its position closed with -20 and the journal has no row of it. The sync
books -20, the grid's row adds another -20, and the day counts -40.

To reproduce in `syncService.parallel.test.ts`: let `readGrids` and `readGridStates`
return a running live grid on the active account, start with an empty journal, sync a
closed position of -20, add the grid's row `live:exit:POS-1` with -20 and read
`rmsService.assessDailyLoss()`.

Once the grid has written the opening, BUG-1054 already keeps the position without a result.

## Cause

`src/services/syncService.ts` asks `heldByLiveGrid(symbol, side)` only for positions the
venue lists as open. A closed one is compared with the grid's rows alone, and there are
none yet.

## Money consequence

A loss counted twice stops trading too early. A profit counted twice hides a loss of the
same size from the daily-loss limit, and trading goes on past it.

## Fix

Keep a closed position without a result, as in
[BUG-1054](BUG-1054-sync-hides-a-loss-beside-a-grid.md), while a running live grid
of the synced account holds its symbol and side, the position closed after that grid
started and the grid's rows do not hold its result. The next sync takes the entry away
once they do. `startedAt` is optional in the grid's state: a running grid without it
holds the position too.

Open question: a grid that ended right before the sync no longer counts as running, but
can still have fills to write.

## Acceptance criteria

- [ ] A test reproduces the double booking and fails without the fix
- [ ] The day is not measured until the grid has booked the result or the trader settles it
- [ ] A position closed before the grid started is booked as before
- [ ] A grid of another account does not hold it
- [ ] Grids whose state cannot be read, or that name no start, hold the position too,
      instead of booking it

## Out of scope

Why a grid's fills can reach the journal late.
