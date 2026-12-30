# ADR-0036: Journal persistence in IndexedDB with synchronous write-ahead log and shallow reactivity

- **Status:** Accepted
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
   - Object store `meta` (`keyPath: "key"`): stores migration completion state (`migratedFromLocalStorage`, `migratedLegacyFingerprint`), `lastFlushedSeqByTab`, and `quarantinedEntries` (malformed legacy records preserved rather than silently dropped).
   - Incremental writes: `JournalManager` tracks dirty upserts/deletes and commits only changed records per serialized transaction.
3. **Bounded Per-Tab Synchronous Write-Ahead Log (`cachy_journal_wal_v1__<tabId>`) in `localStorage`:**
   - Each tab writes to its own `cachy_journal_wal_v1__<tabId>` key (`readAllWals()` scans all tab keys plus the legacy `cachy_journal_wal_v1` key), preventing concurrent tabs from overwriting each other's synchronous writes.
   - Bounded by `JOURNAL_WAL_MAX_OPS = 500` (checked before serialization) and `JOURNAL_WAL_MAX_BYTES = 1_000_000` UTF-16 bytes (checked after serialization), returning `reason: "oversize"` instead of stalling `pagehide`.
   - `persistNow()` (planned in Stage 2 for `pagehide`/`beforeunload` and live-grid `BUG-0885` fill settlement) writes pending mutations **synchronously** and returns `true` **only** when the write succeeds and no unreadable hold or reset latch is active.
   - On normal async `flush()`, `commitChanges()` records `lastFlushedSeqByTab[tabId]` atomically in the same IDB transaction and `pruneWalOpsSync()` prunes committed ops by exact `opId` without deleting the WAL key (keeping `nextSeq` monotonic).
   - On startup, `JournalManager` loads `CachyJournalDB` (normalizing in 500-entry chunks after `getAll()`), re-reads all WALs fresh immediately before `replayTx`, replays only ops with `seq > lastFlushedSeqByTab[tabId]`, flushes them to IDB, and prunes the replayed `opId`s.
4. **Synchronous Live-Grid Fill-ID Receipt (`cachy_journal_grid_ids_v1`) & Hydration Gate:**
   - A compact synchronous `localStorage` set stores confirmed grid-fill journal IDs (entries with `botId` or `ruleId`, matching `liveGridJournalEntry`) so `gridJournalHold()` (`liveGridFillHold.ts`) remains synchronous and multi-tab consistent without parsing the entire journal.
   - `JournalManager` exposes `hydrationState: "loading" | "ready" | "unreadable" | "error"`. While `hydrationState !== "ready"`, `rmsService.assessDailyLoss()` fails closed (`complete: false`, cause `"journal-loading"` or `"journal-unreadable"`).
5. **Atomic Non-Destructive Migration & Rollback Safety:**
   - When `localStorage["tradeJournal"]` exists and `meta.migratedFromLocalStorage` is not `true`:
     - If `tradeJournal` is invalid JSON or not an array, migration aborts fail-closed, `tradeJournal` stays untouched, and `hydrationState` becomes `"unreadable"` (ADR-0032 applies).
     - Each entry must pass minimum structural validation (`id`, non-empty `symbol`, parseable `date`) before `normalizeJournalEntry()`; malformed or non-object items are quarantined in `meta.quarantinedEntries` instead of generating synthetic `UNKNOWN`/`Closed` rows; duplicate IDs are deterministically disambiguated.
     - If `CachyJournalDB` already contains pre-hydration entries, migration merges non-colliding legacy entries without clearing existing IDB records.
     - After verifying persisted `count >= expected`, migration records `migratedFromLocalStorage = true` + `migratedLegacyFingerprint` and re-reads `tradeJournal` immediately before removing it (removing only on exact byte match). Fresh installs without `tradeJournal` also record `migratedFromLocalStorage = true` (`"none"`) so stale legacy keys cannot trigger destructive migration later.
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

### Several tabs (BUG-1081)

- Every stored record carries the revision of its last write (`_rev`, never exported). A tab remembers what it read and compares it inside the writing transaction, and WAL operations carry the same mark for the replay. No lock or tab detection is needed, so it works over plain HTTP.
- Changes to different fields of one entry are combined, and the trader is told. The same field changed in both, an edit of an entry deleted elsewhere, a delete of an entry changed elsewhere and a whole-journal replace over unread changes are refused: the stored version stays and the trader is told. Trades added after a refused delete-all are kept.
- Only top-level fields are combined. Two changes within one list (targets, tags) count as the same field, because combining them would mean guessing whether an element was added or removed.
- A new exchange-synced entry is refused when another tab has added the same `tradeId` unread.
- A restore is not compared: it replaces the journal, and older copies are then refused by the same rule.
- A tab still running a build from before this rule does not compare. Raising the database version would shut it out, but would also lock the journal for a rolled-back build, so it is not raised.

## Alternatives considered

- **Pure IndexedDB without WAL:** Rejected because `persistNow()` cannot be synchronous against IndexedDB, breaking `BUG-0885` (`settleIfStored`) and risking data loss on `pagehide`/`beforeunload`.
- **Sharded `localStorage` keys:** Rejected because total `localStorage` origin quota (~5 MB) is shared across all keys on the origin.
- **Keep `beyondLimit` in IndexedDB:** Rejected because `BUG-0956` showed split storage causes divergence between UI, RMS, sync, and exports; `$state.raw` + existing table pagination handles 5,000–20,000 entries directly.

## Implementation status

- **Stage 1 (PR #4980, merged):** Implemented `src/services/journalStorageService.ts` and `src/services/journalWalService.ts` (`CachyJournalDB`, non-destructive migration + fingerprint/TOCTOU verification, bounded per-tab WALs with `lastFlushedSeqByTab` and `opId` pruning, `botId`/`ruleId` grid-fill receipt, `ADR-0032` fail-closed guards & save-proof `clearAll`, reset latch `beginReset()`, quota classification) and registered `CachyJournalDB` in `src/services/appReset.ts`.
- **Stage 2 (PR #4981, merged):** Wired `JournalManager` (`$state.raw`, `indexById`, `hydrationState`, `retryHydration`, fail-closed `set()`/`mayWrite()`), `rmsService.assessDailyLoss()` & `checkDailyLoss()` hydration gate, `liveGridFillHold.ts` + `BotsTab.svelte` (`readAllWals`, `ADR-0032` WAL reset + `reload()`), `paperTradingService.install()` / `syncService` / CSV import hydration ordering, and `backupService.ts` / `autoBackupService.svelte.ts` IndexedDB + WAL integration.
- **Stage 3:** Wired proactive storage quota warnings (`>=80%` warning banner, `>=95%` critical alert + DataMaintenance quota telemetry), added 5,000+ entry scale benchmarks (`src/benchmarks/journal_scale.test.ts`), updated architecture documentation, and accepted this ADR.
