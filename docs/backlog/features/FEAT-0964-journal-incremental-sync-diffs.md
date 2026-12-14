---
id: FEAT-0964
title: Persist exchange history sync as incremental journal diffs instead of full replaceAll
type: feature
status: specced
priority: P2
milestone: none
editions: [pro, private]
area: sync
data_class: A
adr: ADR-0036
depends_on: []
---

# FEAT-0964 — Persist exchange history sync as incremental journal diffs instead of full replaceAll

## Problem

When `syncService` merges newly fetched closed positions, pending positions, or orders into the trading journal, it writes the entire resulting array back through `journalState.set(...)`. Under IndexedDB persistence (`CachyJournalDB`, `ADR-0036`), a full `set()` triggers `dirtyReplaceAll` — clearing and re-putting every stored record and overflowing the bounded `localStorage` WAL (~500 KB) on journals with 5,000–20,000 entries. Even when only a handful of trades changed, users pay full serialization and IndexedDB rewrite cost on every sync batch.

## Proposal

- Replace `journalState.set(...)` calls on the incremental history-sync path in `src/services/syncService.ts` with targeted diffs (`importEntries` / `patchEntries` / `deleteEntries`) computed against the hydrated journal snapshot.
- Keep existing account-epoch guards, deduplication (`tradeId` and `venuePositionId`), and `set()` return-value checks intact: never stamp `recordHistorySync()` if the journal mutation returns `false`.
- Ensure WAL buffering remains bounded for incremental sync batches so crash/unload recovery (`persistNow`) stays durable at 5,000–20,000+ entries.

## Acceptance criteria

- [ ] Running `syncService` with 5,000+ existing journal entries and ≤ 50 new/updated trades does not trigger `dirtyReplaceAll` or clear the IndexedDB object store.
- [ ] New trades are appended and changed trades are patched atomically without dropping concurrent edits or duplicating `tradeId` / `venuePositionId` entries.
- [ ] If `JournalManager` rejects a sync write (e.g. `hydrationState !== "ready"` or `mayWrite() === false`), `recordHistorySync()` is not updated.
- [ ] Unit tests verify incremental sync diffing, dedupe, and failed-write refusal.

## Out of scope

- Generalizing history sync to Bitget or additional venues (tracked in `FEAT-0461`).
- Changing the IndexedDB schema or WAL format defined in `ADR-0036`.

## Open questions

- None; can start once prioritized.

## Links

- `src/services/syncService.ts`
- `src/stores/journal.svelte.ts`
- [`ADR-0036`](../../adr/0036-journal-indexeddb-persistence-and-sync-wal.md)
- [`FEAT-0959`](FEAT-0959-journal-indexeddb-storage-scaling.md)
- [`FEAT-0461`](FEAT-0461-multi-broker-journal-sync.md)
