---
id: BUG-1055
title: "The sync books a running grid's closed position before the grid does, and it counts twice"
type: bug
status: done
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

- A grid that ended within the last ten minutes holds the positions it had, as a read it
  began before can still write a row. After that a sync books the position in the same
  entry.
- The trade details warn that the grid may still book the result, and that an amount
  entered before would count twice. The trader can enter it all the same.
- A venue record without a symbol stopped the whole sync beside grid rows. It is kept
  without a result while any grid may book it, and the others are read as usual.

## Acceptance criteria

- [x] A test reproduces the double booking and fails without the fix
- [x] The day is not measured until the grid has booked the result or the trader settles it
- [x] A position closed before the grid started is booked as before
- [x] A grid of another account does not hold it
- [x] Grids whose state cannot be read, or that name no start, hold the position too,
      instead of booking it

## Out of scope

- Why a grid's fills can reach the journal late.
- A row written more than ten minutes after the grid ended, or after the grid was deleted
  or started again, still counts beside a position the sync booked. So does one of a grid
  whose end was not recorded.
