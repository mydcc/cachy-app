---
id: BUG-1047
title: "A position synced while open stays open in the journal after it closed"
type: bug
status: specced
priority: P0
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: []
---

# BUG-1047 — A position synced while open stays open in the journal after it closed

## Symptom

The trader syncs while a Bitunix position is open. After it closes, further
syncs report "no new data" and the journal keeps the entry as `Open`. The result
is missing.

## Evidence

**Demonstrated in a test** (2026-12-26, `syncService` with a mocked venue and
journal), not yet seen live:

| Sync | Venue | Journal |
| --- | --- | --- |
| 1 | position open | `Open` |
| 2 | closed, -0.68 in the history | still `Open`; the sync is recorded as complete |
| 3 | unchanged | still `Open` |
| 4 | another position opens | first entry deleted, its loss still missing |
| 5 | unchanged | the loss appears |

## Cause

In `src/services/syncService.ts`:

- The history filter drops every id the journal already holds
  (`allStoredTradeIds()`), including ids held only by an `Open` entry.
- Stale open entries are removed only if the sync also has something to write.
- `riskState.recordHistorySync()` runs either way.

## Money consequence

The daily-loss limit does not see the loss. Because the sync counts as complete,
`assessDailyLoss` (`src/services/rmsService.ts`) reports the day as measured, so
the limit and the automatic kill switch allow trading on past the trader's own
limit. A sync at the moment of step 4 also removes the only trace of the trade
until the next sync.

## Fix

- A history record replaces the `Open` entry with the same id. Notes, tags and
  screenshot of the trader are kept.
- An open entry that is neither pending nor in the history is not deleted; it is
  marked as unresolved for the trader, and the day does not count as measured.
- A failed pending read must not close or remove anything.

## Acceptance criteria

- [ ] A test open, then closed at a loss, books the loss on the next sync and fails without the fix
- [ ] The daily loss includes it after that sync
- [ ] Notes, tags and screenshot survive the close
- [ ] No sync removes an entry whose result is not booked
- [ ] Entries that already hang as `Open` are resolved by the next sync, or named to the trader if the history page no longer holds them
- [ ] Positions journalled by a live grid are still not imported a second time
- [ ] Entries of another account stay untouched

## Out of scope

The amounts of the closed entry
([BUG-1014](BUG-1014-synced-bitunix-trades-subtract-fees-twice.md)).
