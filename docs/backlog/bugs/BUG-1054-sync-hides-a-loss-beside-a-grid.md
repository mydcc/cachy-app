---
id: BUG-1054
title: "The sync leaves out a closed position beside a grid without comparing the result"
type: bug
status: done
assignee: claude
priority: P0
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: []
---

# BUG-1054 — The sync leaves out a closed position beside a grid without comparing the result

## Symptom

A closed Bitunix position can be missing from the journal while a live grid has rows
on the same symbol. The sync reports nothing, and the day counts as complete.

## Evidence

**Demonstrated in tests** (`syncService` with a mocked venue and journal), not yet
seen live. In both cases the venue names a loss of 20 and the journal does not get it:

1. **Another trade's row.** A grid row on the same side, dated within the position's
   lifetime, has booked 5 of its own.
2. **A row without a result.** A grid row names the position's id but is still open,
   or holds only a part of the result.

## Cause

A grid journals its own position fill by fill, so the sync leaves that position out.
In `src/services/syncService.ts` it did so without looking at the amounts:

- `createLiveGridJournalIndex(...).matches` compares symbol, side and time only.
- `allStoredTradeIds()` contains the position ids that grid rows name, whatever those
  rows hold.

[BUG-1047](BUG-1047-synced-open-position-never-closes-in-the-journal.md) compares the amounts
(`gridBookedResult`), but only where an entry of the position already waits.

## Money consequence

The daily-loss limit does not see the loss and reports the day as measured, so trading
goes on past the trader's own limit.

## Fix

A closed position beside grid rows is left out only if those rows hold the result the
venue names, up to the fee and the funding. Otherwise it is kept as an entry without a
result: it counts nothing, its day is not measured, and the trader decides. Booking it
in full instead could count the grid's part twice.

- An entry that already waits beside such rows holds the day its position closed, not the
  day of the sync. A later mark it already carries stays.
- A grid row opened before the position is not part of its result, even if it ended as
  the position opened and holds the same amount. The trade details follow the same rule.
- A row that only knows its close counts by that close, except up to five seconds after
  the position's opening, where it can be the end of an earlier trade. The trade details
  ask to compare it, as nobody but the trader can tell.
- A paper row no longer hides a position, whichever of its ids names it. Only an edited
  import has one.
- A mark set without a close time, by the sync or by hand, is never before the opening,
  also when the device clock is behind. No mark before the opening counts as a date, so it
  would hold every day. The next sync sets one that is there already again.
- Symbols are compared without regard to case, as a grid keeps what the trader typed.
- A closed record without a close time was booked on the day the position opened, which
  hid the loss from the day it was made. It is kept without a result, marked today.
- The entry goes again as soon as a sync finds the whole result in the grid's rows.
- If the open rows of a grid that ended are deleted, the next sync books the result.
- An amount the trader entered stands, also 0. Beside a grid's results a 0 says that
  the grid booked it all, so the entry then counts as no trade, whatever its direction.
- The hint in the trade details no longer advises to delete the entry: a missing amount
  might then never be booked. Beside a grid's results no text asks for the exchange's
  whole result any more, which would count the grid's part twice.
- A record without a position id beside grid rows that hold only a part was booked in
  full. It is kept without a result as well.

An entry from an earlier day holds only that day, not today.

## Acceptance criteria

- [x] A loss beside another trade's grid row is not hidden, and fails without the fix
- [x] A loss whose grid row is still open or holds only a part is not hidden, and fails without the fix
- [x] The day is not measured until it is settled, and nothing counts twice
- [x] What a grid booked in full is still not imported a second time
- [x] A second sync neither doubles the entry nor books it
- [x] Texts exist in German and English

## Out of scope

- Why a grid's row can stay open or miss a part.
- Two trades within five seconds of each other on one side can be taken for one: the
  later one is then kept without a result instead of being booked.
- A grid row without a position id that opened within the position's lifetime, or up to
  five seconds before, counts as part of it: the venue holds one position per symbol and
  side. If it was another trade after all and made the same amount up to the costs,
  nothing tells the two apart and the position is left out.
- A grid's close without a known opening, up to five seconds after the position opened,
  leaves the position without a result even if the grid booked it all: also every such
  close of a position shorter than that. The trader then enters 0.
- An entry whose opening is ahead of the device clock's day can be settled once the clock
  has reached that day. Until then its day is not measured.
- A row that names the position counts whatever its account: one exchange account can be
  set up twice in the app, and the daily loss counts all accounts.
- A grid's position the sync sees before the grid wrote any row of it:
  [BUG-1055](BUG-1055-sync-books-a-running-grids-position-before-the-grid.md).
