# ADR-0036: Journal persistence in IndexedDB with synchronous write-ahead log and shallow reactivity

- **Status:** Proposed
- **Date:** 2026-12-14
- **Deciders:** pat, coding agent

## Context

`JournalManager` (`src/stores/journal.svelte.ts`) stored the entire trading journal as a single JSON array under `localStorage["tradeJournal"]`, capped at 1,000 displayed entries with older entries held in `beyondLimit` (BUG-0893, BUG-0956), and wrapped `entries` in a deep Svelte 5 `$state<JournalEntry[]>([])` proxy.

As active traders and grid-bot users exceed 1,000 entries, this hits two structural limits:

1. **`localStorage` ~5 MB quota:** Serializing thousands of `JournalEntry` objects into one `localStorage` string risks `QuotaExceededError`, causing live fills or edits to fail persistence.
2. **Main-thread overhead:** Deep Svelte proxies wrap every nested `Decimal` field on every entry, and every debounced save re-stringifies the entire journal.

Moving the journal to IndexedDB (`CachyJournalDB`) resolves the quota and incremental-write issues, while switching `entries` to `$state.raw<JournalEntry[]>([])` eliminates deep-proxy overhead. However, IndexedDB is **asynchronous**, whereas three existing money-safety contracts depend on synchronous behavior:

- **`rmsService.assessDailyLoss()`:** Must never evaluate today's realized loss against an unhydrated (`[]`) journal and falsely pass a risk check.
- **`liveGridEnvironment.settleIfStored()` (BUG-0885):** Calls `deps.journal.persist()` synchronously and only settles a queued fill after confirmed on-device persistence.
- **`liveGridFillHold.ts` (`gridJournalHold`, ADR-0032):** Reads stored journal state synchronously without booting the full store, including across tabs, and preserves unreadable journal text verbatim before any reset.

## Decision

1. **Class A boundary unchanged (ADR-0001):** All journal data remains strictly on-device in browser storage (`CachyJournalDB` + small synchronous `localStorage` WAL/receipt keys). Nothing is transmitted to any server.
2. **Dedicated IndexedDB database (`CachyJournalDB`, version 1):**
   - Isolated from cache databases (`CachyDB`, `cachy_db`) and the device-key database (`CachySecurityDB`), so cache eviction never touches journal data.
   - Object store `entries` (`keyPath: "id"`): one plain JSON-compatible record per trade (`Decimal` fields serialized as strings, identical to the legacy JSON schema), with an internal `_order` field stripped on read/export so `getAll()` preserves exact journal array order without maintaining unused secondary B-tree indexes.
   - Object store `meta` (`keyPath: "key"`): stores migration completion state (`migratedFromLocalStorage`, `migratedLegacyFingerprint`) and `quarantinedEntries` (malformed legacy records preserved rather than silently dropped).
   - Incremental writes: `JournalManager` tracks dirty upserts/deletes and commits only changed records per serialized transaction.
3. **Bounded Synchronous Write-Ahead Log (`cachy_journal_wal_v1`) in `localStorage`:**
   - Holds only uncommitted incremental mutations (`put`, `delete`, `clear`, bounded `replace`) with monotonic sequence numbers and per-op IDs, capped (`JOURNAL_WAL_MAX_OPS = 500`, `JOURNAL_WAL_MAX_BYTES = 1_500_000`) so `pagehide` never stalls on full-journal serialization (`oversize` returned immediately).
   - `appendWalOpsSync()` uses a bounded CAS read-back retry loop so concurrent tabs do not silently overwrite each other's writes.
   - `persistNow()` (planned in Stage 2 for `pagehide`/`beforeunload` and live-grid `BUG-0885` fill settlement) writes pending mutations **synchronously** to `cachy_journal_wal_v1` and returns `true` **only** when the write succeeds and no unreadable hold is active.
   - On normal async `flush()`, committed IDB mutations are pruned from the WAL by exact `opId` (or watermark), keeping `nextSeq` monotonic without deleting the WAL key.
   - On startup, `JournalManager` loads `CachyJournalDB` (chunked to avoid main-thread stalls), replays any remaining WAL entries idempotently, flushes them to IDB, and prunes the replayed ops.
4. **Synchronous Live-Grid Fill-ID Receipt (`cachy_journal_grid_ids_v1`) & Hydration Gate:**
   - A compact synchronous `localStorage` set stores confirmed grid-fill journal IDs (entries with `botId` or `ruleId`, matching `liveGridJournalEntry`) so `gridJournalHold()` (`liveGridFillHold.ts`) remains synchronous and multi-tab consistent without parsing the entire journal.
   - `JournalManager` exposes `hydrationState: "loading" | "ready" | "unreadable" | "error"`. While `hydrationState !== "ready"`, `rmsService.assessDailyLoss()` fails closed (`complete: false`, cause `"journal-loading"` or `"journal-unreadable"`).
5. **Atomic One-Time Migration & Rollback Safety:**
   - When `localStorage["tradeJournal"]` exists and `meta.migratedFromLocalStorage` is not `true`:
     - If `tradeJournal` is invalid JSON or not an array, migration aborts fail-closed, `tradeJournal` stays untouched, and `hydrationState` becomes `"unreadable"` (ADR-0032 applies).
     - Each entry is validated as a plain object before normalization; corrupt individual items or non-object top-level values are quarantined in `meta.quarantinedEntries` instead of generating synthetic `UNKNOWN` rows; duplicate or missing IDs are deterministically disambiguated so no record is silently overwritten by `keyPath: "id"`.
     - After writing all records to `CachyJournalDB` and verifying `count >= expected`, migration records `migratedFromLocalStorage = true` + `migratedLegacyFingerprint` (count + length + hash) before removing `localStorage["tradeJournal"]`. Only an exact fingerprint match triggers crash-recovery cleanup on later boots; `commitChanges()` and WAL replay never set `migratedFromLocalStorage`.
6. **ADR-0032 Unreadable Protection Extended to WAL & IDB:**
   - Unreadable `tradeJournal` or unreadable `cachy_journal_wal_v1` activates the unreadable hold: automatic writes are blocked, raw text can be downloaded verbatim, and `resetUnreadableJournal()` resets `tradeJournal`, `cachy_journal_wal_v1`, `cachy_journal_grid_ids_v1`, and `CachyJournalDB` only after explicit save + second confirmation while holding open grid fills for trader decision.
7. **Shallow Reactivity (`$state.raw`) & Retirement of `beyondLimit`:**
   - `JournalManager.entries` uses `$state.raw<JournalEntry[]>([])` with immutable array replacement and an internal ID index map. `JOURNAL_DISPLAY_LIMIT` and `beyondLimit` are retired once IDB + `$state.raw` are wired in, so UI, analytics, RMS, sync dedup, and CSV export operate on 100% of stored trades.
8. **Proactive Quota Monitoring:**
   - Storage usage is checked via `navigator.storage.estimate()` (via `StorageHelper.getStats()`). Users receive a proactive warning at >= 80% quota usage and an explicit error on >= 95% or `QuotaExceededError`; writes never fail silently.

## Consequences

### What this enables

- Scaling to 5,000–20,000+ journal entries without `localStorage` `QuotaExceededError` or deep-proxy UI freezes.
- Complete uniformity across Tab I, Overview, Deep Dive, RMS daily loss, sync deduplication, and CSV export (no 1,000-entry cutoff).
- Synchronous durability guarantee (`BUG-0885`) preserved for live grid fills and tab unload via the WAL.

### What this costs

- Startup journal hydration becomes asynchronous, requiring an explicit fail-closed hydration gate in `rmsService.assessDailyLoss()` and `liveGridFillHold`.
- Two small synchronous `localStorage` auxiliary keys (`cachy_journal_wal_v1`, `cachy_journal_grid_ids_v1`) must stay synchronized with `CachyJournalDB` on reset, backup restore, and factory reset (`appReset.ts`).

### What is now forbidden

- Returning `true` from `persistNow()` without confirmed synchronous persistence (WAL or legacy fallback) when `hydrationState` allows writes.
- Evaluating `rmsService.assessDailyLoss()` as `complete: true` while `journalState.hydrationState !== "ready"`.
- Mutating `JournalManager.entries` in place (`.push`, `.splice`, `entries[i] = ...`) under `$state.raw`.
- Deleting `localStorage["tradeJournal"]` during migration before `CachyJournalDB` write and count verification succeed.
- Overwriting or deleting an unreadable `tradeJournal` or `cachy_journal_wal_v1` without the ADR-0032 save-then-confirm flow.

## Alternatives considered

- **Pure IndexedDB without WAL:** Rejected because `persistNow()` cannot be synchronous against IndexedDB, breaking `BUG-0885` (`settleIfStored`) and risking data loss on `pagehide`/`beforeunload`.
- **Sharded `localStorage` keys:** Rejected because total `localStorage` origin quota (~5 MB) is shared across all keys on the origin.
- **Keep `beyondLimit` in IndexedDB:** Rejected because `BUG-0956` showed split storage causes divergence between UI, RMS, sync, and exports; `$state.raw` + existing table pagination handles 5,000–20,000 entries directly.

## Implementation status

- **Stage 1 (PR #4980):** Implemented `src/services/journalStorageService.ts` (`CachyJournalDB`, atomic migration + fingerprint verification, bounded CAS WAL, `botId`/`ruleId` grid-fill receipt, `ADR-0032` fail-closed guards, quota classification) and registered `CachyJournalDB` in `src/services/appReset.ts`. No live store callers yet.
- **Stage 2 (planned):** Wire `JournalManager` (`$state.raw`, `hydrationState`, `persistNow`, `flush`, retire `beyondLimit`), `rmsService.assessDailyLoss()` fail-closed hydration gate, and `liveGridFillHold` sync reader/reset.
- **Stage 3 (planned):** Wire `backupService.ts` and `autoBackupService.svelte.ts` to IndexedDB, add proactive quota warning UI, add 5,000+ entry benchmarks, update architecture diagram/whitepaper, and mark this ADR `Accepted`.
