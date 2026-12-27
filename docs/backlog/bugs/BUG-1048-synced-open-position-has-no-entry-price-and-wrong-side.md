---
id: BUG-1048
title: "A synced open position has entry price 0, and a documented short is stored as long"
type: bug
status: done
assignee: claude
priority: P1
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: [BUG-1047]
---

# BUG-1048 — A synced open position has entry price 0, and a documented short is stored as long

## Symptom

With a venue record as documented, the journal entry of an open short shows
entry price 0 and direction long. A closed short is stored as long too.

## Evidence

**Demonstrated in a test** (2026-12-26) with records shaped like
`docs/bitunix-api/05_position.md`; **not seen live**:

- The pending record names the entry price `avgOpenPrice`. `syncService` reads
  only `entryPrice` and stores 0.
- The document gives `side` as `LONG` / `SHORT`. `syncService` stores a short only
  if `side` contains "sell". The same file reads "short" correctly elsewhere
  (`directionOf`, MAE/MFE).

**Against the second point:** the live trade of
[BUG-1045](BUG-1045-synced-position-loses-stop-loss-and-shows-wrong-rr.md)
showed a positive R on a falling price, which needs an entry stored as short. The
real spelling of `side` is therefore open.

## Money consequence

A wrong direction inverts R and the long/short statistics. The net result is not
affected.

## Fix

- Read `avgOpenPrice`, and use one direction function for the whole file.
- An unknown side is never stored as long, and the entry is never dropped: a
  dropped loss would be missing from the day. It is kept and marked as
  unresolved ([BUG-1047](BUG-1047-synced-open-position-never-closes-in-the-journal.md))
  once the position closed; while open it only shows its direction as unknown.
  A side known from while the position was open is used.
- A missing entry price is stored as unknown, not as 0.
- An open position with an unknown side counts as held by a live grid that runs
  on either side of the symbol, so nothing is imported twice.
- A closed one with an unknown side is left out only if a grid's row names its
  position id. An equal amount is not enough: it could be the grid's other side,
  and a real loss would vanish. Kept as unresolved, it counts nothing twice.
- An entry marked before the position closed takes the venue's close time, so the
  day of the loss is held.
- A 0 entered beside a grid's results, for a position without a direction, says
  that the grid booked it all. It counts as no trade of its own.
- A result entered before the venue named the position's id is not imported again
  once it does. Symbol and opening time tell, and outside one-way mode the side,
  as a hedge can hold two positions. Without an opening time, or where the sides
  differ or one is unknown outside one-way mode, it is imported: a result booked
  twice is seen, a missing loss is not. An opening time on a full second counts as
  outside one-way mode: it may be rounded, and two positions can follow within one.

## Acceptance criteria

- [ ] The real field names and `side` values of both endpoints are recorded here (names and spelling only) — still open, needs a live answer; both spellings are read until then
- [x] A test with `SHORT` and with `SELL` stores a short in both branches and fails without the fix
- [x] An open position carries its entry price
- [x] An unknown side is not stored as long; the entry is visible as unresolved, its loss is not lost, and it is left out of the long/short statistics
- [x] A missing entry price is not stored as 0
- [x] An open position beside a live grid is not imported when its side is unknown; a closed one is not booked, but kept as unresolved unless a grid's row names its position id
- [x] A result entered by hand before the position id was known is booked once, if the venue names the opening time and both sides are known and agree, or the account is in one-way mode and that time is exact to the millisecond

## Out of scope

Amounts ([BUG-1014](BUG-1014-synced-bitunix-trades-subtract-fees-twice.md));
entries already stored with a wrong direction
([FEAT-1051](../features/FEAT-1051-correct-already-synced-bitunix-entries.md)).
