---
id: BUG-1047
title: "A position synced while open stays open in the journal after it closed"
type: bug
status: in-progress
assignee: claude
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
- A failed read of the open positions counts as "no open positions". If the same
  sync brings a new trade, entries that are still open at the venue are deleted.
- `riskState.recordHistorySync()` runs in all these cases.

## Money consequence

The daily-loss limit does not see the loss. Because the sync counts as complete,
`assessDailyLoss` (`src/services/rmsService.ts`) reports the day as measured, so
the limit and the automatic kill switch allow trading on past the trader's own
limit. A sync at the moment of step 4 also removes the only trace of the trade
until the next sync.

## Fix

- A history record replaces the `Open` entry of the same position. Everything the
  trader entered is kept. The match is limited to the synced account and leaves
  live grid, bot, paper and manual entries alone.
- Without a venue position id the open and the closed record get different
  fallback ids (`OPEN-…`, `HIST-…`). They are matched by symbol and opening time.
- An open entry that is neither pending nor in the history page is read by its
  position id (`readPositionHistory` in `src/stores/liveGridMount.ts` shows how).
- If that gives no result either, the entry is not deleted. It is marked as
  unresolved, and the trader can enter the result or sync again. The mark is its
  own field: an unknown *status* is rewritten to a closed one on load
  (`src/lib/journalEntry.ts`).
- `assessDailyLoss` gets its own cause for unresolved entries. While one exists
  that could have closed today, the day is not measured, and orders that
  increase risk are refused with that reason.
- If the read of the open positions fails, nothing is closed or deleted, and the
  sync is not recorded as complete.

## Acceptance criteria

- [ ] A test open, then closed at a loss, books the loss on the next sync and fails without the fix
- [ ] The daily loss includes it after that sync
- [ ] Notes, tags and screenshot survive the close
- [ ] No sync removes an entry whose result is not booked
- [ ] A failed read of the open positions together with a new closed trade deletes nothing and does not record the sync as complete
- [ ] With an unresolved entry, a sync on the same day leaves the day unmeasured, and an order that increases risk is refused with that reason
- [ ] The mark survives a reload and a CSV round trip
- [ ] Entries that already hang as `Open` are resolved by the next sync, or named to the trader with a way to settle them
- [ ] Positions journalled by a live grid are still not imported a second time
- [ ] Bot, paper and manual entries and entries of another account stay untouched
- [ ] New texts exist in German and English

## Out of scope

The amounts of the closed entry
([BUG-1014](BUG-1014-synced-bitunix-trades-subtract-fees-twice.md)); one account's
sync counting for another
([BUG-1050](BUG-1050-one-accounts-sync-marks-every-account-as-synced.md)).
