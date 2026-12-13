---
id: BUG-0956
title: Journal beyondLimit slice can hide real trades from daily loss RMS, sync dedup, and CSV export
type: bug
status: specced
priority: P0
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: none
depends_on: []
---

# BUG-0956 — Journal beyondLimit slice can hide real trades from daily loss RMS, sync dedup, and CSV export

## Symptom

When a journal exceeds 1,000 stored entries, `JournalManager` keeps only the last 1,000 array elements in `journalState.entries` and parks the remaining entries in `private beyondLimit`:

1. **Daily loss risk limit under-counting (money risk):** `rmsService.assessDailyLoss()` scans only `journalState.entries`. If paper trades, a CSV import, or an out-of-order exchange sync push today's real closed trades or open real trades out of the trailing 1,000 slice, those losses become invisible to the daily loss gate.
2. **Duplicate booking on exchange sync:** `syncService` deduplicates history against `journalState.entries` only; synced trades parked in `beyondLimit` are not seen and can be re-imported as duplicates.
3. **Silent partial CSV backups:** `app.exportToCSV()` reads `journalState.entries` only, silently omitting everything in `beyondLimit` while presenting the download as the full `Journal.csv`.

## Evidence

**Derived** from the codebase on `develop` (`9a9a02878`):

- `src/stores/journal.svelte.ts:133-136`: `load()` naively slices `parsedData.slice(-1000)` assuming append-only chronological order, putting `parsedData.slice(0, -1000)` into `this.beyondLimit`.
- `src/stores/journal.svelte.ts:326-327`: `addEntry()` unconditionally shifts `this.entries[0]` into `this.beyondLimit` whenever `this.entries.length > 1000`, allowing simulated paper trades (`isPaper: true`) to evict real trades.
- `src/services/rmsService.ts:556`: `assessDailyLoss()` loops exclusively over `for (const entry of journalState.entries)` without access to `beyondLimit`.
- `src/services/syncService.ts:499`: `existingHistoryIds` is built solely from `journalState.entries`.
- `src/services/app.ts:433`: `exportToCSV()` exports `journalState.entries`, ignoring `beyondLimit`.

## Cause

`BUG-0893` preserved `beyondLimit` on disk so saves would not truncate storage, but left `beyondLimit` invisible to read-side money and backup consumers (`rmsService`, `syncService`, `exportToCSV`) and left eviction order purely positional (`slice(-1000)` / `shift()`).

## Fix

1. **Money-first eviction invariant in `JournalManager` (`src/stores/journal.svelte.ts`):**
   - Never evict open real trades (`!isPaper && !CLOSED_JOURNAL_STATUSES.has(status)`) or same-UTC-day real trades into `beyondLimit`.
   - Prefer evicting older entries chronologically by close/entry timestamp rather than raw array position, and never let `isPaper: true` entries evict real trades needed by `rmsService`.
2. **Expose full stored data for backup and dedup:**
   - Provide a read-only accessor (e.g. `allStoredEntries()` / `hasStoredTradeId(tradeId)`) that normalizes `beyondLimit` + `entries` on demand so `app.exportToCSV()` always exports the complete journal and `syncService` deduplicates against all stored history IDs.
3. **Keep `BUG-0893` display-limit memory/TBT protection intact** until full IndexedDB migration (`FEAT-0959`).

## Acceptance criteria

- [ ] A failing-first test proves that adding >1,000 paper or older imported trades cannot evict a today's real closed loss from `rmsService.assessDailyLoss()`
- [ ] A failing-first test proves `app.exportToCSV()` exports entries across both `beyondLimit` and `entries` (all 1,001+ rows)
- [ ] A failing-first test proves `syncService` deduplication recognizes `tradeId`s stored in `beyondLimit` and does not double-book them
- [ ] Existing `src/stores/journal_limit.test.ts` (`BUG-0893`) invariants remain green

## Out of scope

- Replacing `localStorage` with IndexedDB or removing the 1,000-entry active in-memory cap (tracked in `FEAT-0959`).
- Multi-select bulk timeframe UI (tracked in `FEAT-0958`).

## Links

- `src/stores/journal.svelte.ts`
- `src/stores/journal_limit.test.ts`
- `src/services/rmsService.ts`
- `src/services/syncService.ts`
- `src/services/app.ts`
- `docs/backlog/features/FEAT-0959-journal-indexeddb-storage-scaling.md`
