---
id: FEAT-0959
title: Migrate journal persistence to IndexedDB and shallow reactivity to scale beyond 1000 trades
type: feature
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: persistence
data_class: A
adr: ADR-0036
depends_on: [BUG-0956]
---

# FEAT-0959 — Migrate journal persistence to IndexedDB and shallow reactivity to scale beyond 1000 trades

## Problem

Active traders and grid-bot users quickly accumulate more than 1,000 journal entries. Today `JournalManager` (`src/stores/journal.svelte.ts`) stores the entire journal as one JSON blob in `localStorage` (~5 MB browser quota) and wraps `entries` in a deep Svelte 5 `$state<JournalEntry[]>([])` proxy feeding 29 `$derived` metrics. Simply removing the 1,000-entry `beyondLimit` cap under `localStorage` risks `QuotaExceededError` (losing live fills on reload) and main-thread freezes from deep reactive proxying.

## Proposal

1. **Author an ADR** defining the Class A local-only IndexedDB schema, migration from `localStorage` (`cachy_journal`), and fallback/backup behavior (keeping `ADR-0001` Local-First boundary and `ADR-0032` unreadable-journal protection intact).
2. **Move journal storage to IndexedDB** (same on-device Class A boundary already used for encrypted credentials) with atomic one-time migration from `localStorage` and proactive storage-quota warnings before capacity limits are reached.
3. **Switch `JournalManager.entries` to `$state.raw<JournalEntry[]>([])`** (or immutable reference replacement) so scaling to 5,000–20,000 trades does not pay Svelte deep-proxy overhead per `Decimal` field, while `JournalTable.svelte` continues rendering via existing pagination.
4. **Retire `beyondLimit`** once IndexedDB + `$state.raw` are verified, so overview statistics, deep-dive analytics, search, RMS, sync dedup, and CSV export operate over 100% of stored trades uniformly.

## Acceptance criteria

- [x] Dedicated ADR documents IndexedDB schema, `localStorage` migration, rollback safety, and `ADR-0032` unreadable-data handling
- [x] Existing `localStorage` journals migrate cleanly on first boot without data loss (including entries previously in `beyondLimit`)

> **Implementation note:** Stage 1 (`PR #4980`) is merged and Stage 2 (`PR #4981`) wires `JournalManager`, RMS hydration gating, grid hold, and backup/auto-backup. Status stays `specced` until Stage 3 completes benchmarks, quota warning UI, and architecture docs (`check-stale-in-progress.mjs` forbids merged-branch `in-progress` claims).
- [ ] Loading and filtering 5,000+ entries completes without UI jank and passes benchmark budgets
- [x] Overview KPIs, Deep Dive, RMS daily loss, sync dedup, and CSV export all read the complete journal without a 1,000-entry cutoff
- [ ] Proactive warning surfaces when storage quota approaches exhaustion instead of silently dropping writes

## Out of scope

- Server-side or cloud journal syncing (forbidden for Class A data by `ADR-0001`).
- Short-term `beyondLimit` hardening for `rmsService` / `syncService` / CSV export (handled immediately in `BUG-0956`).

## Open questions

- Should `persistNow()` on `pagehide`/`beforeunload` remain synchronous via a small `localStorage` write-ahead delta if IndexedDB transactions cannot finish synchronously during tab close?

## Links

- `docs/adr/0001-local-first-boundary.md`
- `docs/adr/0032-an-unreadable-journal-is-saved-before-it-is-replaced.md`
- `docs/backlog/bugs/BUG-0956-journal-beyondlimit-hides-real-trades-from-rms-sync-export.md`
- `src/stores/journal.svelte.ts`
- `src/stores/journal_limit.test.ts`
