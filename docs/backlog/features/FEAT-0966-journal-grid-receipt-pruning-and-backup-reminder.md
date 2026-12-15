---
id: FEAT-0966
title: Prune or migrate grid fill receipt out of localStorage and add proactive local backup reminder
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: persistence
data_class: A
adr: ADR-0036
depends_on: []
---

# FEAT-0966 — Prune or migrate grid fill receipt out of localStorage and add proactive local backup reminder

## Problem

Two Class A durability gaps remain for long-running local-first traders after `FEAT-0959`:

1. While the journal itself moved to IndexedDB (`CachyJournalDB`), the grid-fill receipt used by `liveGridFillHold` still lives in `localStorage`. For active grid-bot traders, the receipt grows linearly with every grid fill and can eventually hit the ~5 MB `localStorage` quota or slow down synchronous `journalOnDevice()` checks.
2. Because all journal data lives solely on the user's device (`ADR-0001`), clearing browser site data or switching devices without a recent JSON/CSV export causes permanent data loss — yet the UI currently only warns when browser storage quota is ≥ 80%, not when no backup has been exported for a long time.

## Proposal

- **Grid-fill receipt scaling:** Either prune receipt entries for completed/closed bots no longer subject to fill-hold reconciliation, or move the receipt store into IndexedDB while preserving synchronous/fail-closed protection for active bots (`liveGridFillHold`).
- **Proactive backup reminder:** Track the timestamp of the last manual JSON backup or CSV export in local settings/metadata, and surface a non-intrusive, dismissible reminder in the Journal/System UI when the journal contains trades and no backup has been exported within a configurable interval (e.g. 30 days).

## Acceptance criteria

- [x] Active grid-bot fill-hold protection (`ADR-0032` / `liveGridFillHold`) remains fail-closed: unjournalled fills still block bot deletion/editing.
- [x] Grid-fill receipt storage no longer grows unboundedly in `localStorage` across 5,000+ historical grid fills.
- [x] Exporting a JSON backup or CSV updates the last-backup timestamp; when overdue (and at least 10 journal entries exist), a dismissible reminder is shown in both `de` and `en` locales without sending any Class A data off-device.
- [x] Unit/component tests cover receipt pruning/storage and backup-reminder visibility/dismissal.

## Out of scope

- Any server-side or cloud backup/sync for Class A journal data (`ADR-0001`).
- Changing OPFS auto-backup snapshot retention rules.

## Open questions

- **Resolved:** Keep `cachy_journal_grid_ids_v1` as a synchronous `localStorage` recency window capped at `JOURNAL_GRID_RECEIPT_MAX_IDS = 1000` settled IDs, while always retaining any fill IDs currently referenced by `cachy_live_grid_fill_marks` (`queued`) or `cachy_live_grid_fills_held` (`ADR-0032`).
- **Resolved:** Gate the backup reminder at `BACKUP_REMINDER_MIN_ENTRIES = 10` so first-time users testing a handful of trades are not nagged before accumulating a meaningful journal.

## Links

- `src/services/alertEngine/liveGridFillHold.ts`
- `src/services/journalStorageService.ts`
- `src/services/backupService.ts`
- [`ADR-0001`](../../adr/0001-local-first-boundary.md)
- [`ADR-0032`](../../adr/0032-an-unreadable-journal-is-saved-before-it-is-replaced.md)
- [`ADR-0036`](../../adr/0036-journal-indexeddb-persistence-and-sync-wal.md)
- [`FEAT-0959`](FEAT-0959-journal-indexeddb-storage-scaling.md)
