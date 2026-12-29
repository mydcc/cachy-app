/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * Journal IndexedDB persistence (FEAT-0959, ADR-0036).
 *
 * All journal data is Class A (on-device only, ADR-0001).
 * Delegates synchronous WAL & grid-ID receipt duties to `journalWalService.ts`.
 */

import { browser } from "$app/env";
import { CONSTANTS } from "../lib/constants";
import { normalizeJournalEntry } from "../lib/journalEntry";
import type { JournalEntry } from "../stores/types";
import { StorageHelper } from "../utils/storageHelper";
import {
  ensureUniqueIds,
  extractValidId,
  hasLocalStorageSafe,
  hasMinimumJournalShape,
  hasMixedCommitShapes,
  isPlainObject,
  JournalWalHelper,
  listAllWalKeys,
  measureLocalStorageBytes,
  stripInternalOrder,
  toStoredJournalRecord,
  type AllWalReadResult,
  type JournalCommitChanges,
  type StoredJournalRecord,
  type WalReadResult,
  type WalWriteResult,
} from "./journalWalService";

export {
  JOURNAL_GRID_RECEIPT_MAX_IDS,
  JOURNAL_WAL_MAX_BYTES,
  JOURNAL_WAL_MAX_OPS,
  toStoredJournalRecord,
  type AllWalReadResult,
  type JournalCommitChanges,
  type JournalWalOp,
  type JournalWalState,
  type StoredJournalRecord,
  type WalReadResult,
  type WalWriteResult,
} from "./journalWalService";

const STORE_ENTRIES = "entries";
const STORE_META = "meta";
const META_MIGRATED_KEY = "migratedFromLocalStorage";
const META_MIGRATION_FINGERPRINT_KEY = "migratedLegacyFingerprint";
const META_QUARANTINE_KEY = "quarantinedEntries";
const META_LAST_FLUSHED_SEQ_KEY = "lastFlushedSeqByTab";
const NORMALIZE_CHUNK_SIZE = 500;
const LOCAL_STORAGE_FALLBACK_QUOTA_BYTES = 5 * 1024 * 1024;

export const JOURNAL_DB_OPEN_TIMEOUT_MS = 5000;
export const JOURNAL_QUOTA_WARNING_PERCENT = 80;
export const JOURNAL_QUOTA_CRITICAL_PERCENT = 95;

export type JournalLoadResult =
  | {
      status: "ready";
      entries: JournalEntry[];
      quarantined: unknown[];
      migratedFromLegacy: boolean;
      replayedWalCount: number;
      gridReceiptCorrupt: boolean;
    }
  | {
      status: "unreadable";
      rawText: string;
      source: "legacy" | "wal";
    }
  | {
      status: "error";
      error: unknown;
    };

export interface JournalQuotaStatus {
  used: number;
  quota: number;
  percentUsed: number;
  localStorageUsed: number;
  level: "ok" | "warning" | "critical";
}

function computeLegacyFingerprint(rawText: string, count: number): string {
  let hash = 2166136261;
  for (let i = 0; i < rawText.length; i++) {
    hash ^= rawText.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${count}:${rawText.length}:${hash >>> 0}`;
}

function sortRawRecordsByOrder(rawRecords: unknown[]): Array<{
  clean: StoredJournalRecord;
  order: number;
}> {
  const decorated: Array<{ clean: StoredJournalRecord; order: number; tieIdx: number }> = [];
  for (let i = 0; i < rawRecords.length; i++) {
    const raw = rawRecords[i];
    if (!isPlainObject(raw)) continue;
    const { clean, order } = stripInternalOrder(raw);
    decorated.push({
      clean,
      order: order ?? Number.MAX_SAFE_INTEGER,
      tieIdx: i,
    });
  }
  decorated.sort((a, b) => (a.order !== b.order ? a.order - b.order : a.tieIdx - b.tieIdx));
  return decorated.map(({ clean, order }) => ({ clean, order }));
}

function idbRequestPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export class JournalStorageService {
  private db: IDBDatabase | null = null;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private commitQueue: Promise<void> = Promise.resolve();
  private readonly openTimeoutMs: number;
  private readonly wal = new JournalWalHelper();
  private knownOrderById = new Map<string, number>();
  private nextOrder = 0;
  private persistRequested = false;
  private resetInProgress = false;
  private mutationGeneration = 0;
  private restoreInProgress = false;
  private restoreHeld = false;

  constructor(options?: { openTimeoutMs?: number }) {
    this.openTimeoutMs = options?.openTimeoutMs ?? JOURNAL_DB_OPEN_TIMEOUT_MS;
  }

  private get hasIndexedDB(): boolean {
    try {
      return browser && typeof indexedDB !== "undefined";
    } catch {
      return false;
    }
  }

  private resolveOrderForId = (
    id: string,
    explicitOrderById?: ReadonlyMap<string, number>,
  ): number => {
    const explicit = explicitOrderById?.get(id);
    if (explicit !== undefined) {
      this.knownOrderById.set(id, explicit);
      if (explicit >= this.nextOrder) this.nextOrder = explicit + 1;
      return explicit;
    }
    const existing = this.knownOrderById.get(id);
    if (existing !== undefined) return existing;
    const assigned = this.nextOrder++;
    this.knownOrderById.set(id, assigned);
    return assigned;
  };

  private resetOrderFromEntries = (entries: JournalEntry[]): StoredJournalRecord[] => {
    const unique = ensureUniqueIds(entries);
    this.knownOrderById.clear();
    this.nextOrder = unique.length;
    return unique.map((entry, idx) => {
      const rec = toStoredJournalRecord(entry, idx);
      this.knownOrderById.set(rec.id, idx);
      return rec;
    });
  };

  private deleteOrderForId = (id: string): void => {
    this.knownOrderById.delete(id);
  };

  private async getDB(): Promise<IDBDatabase> {
    if (this.resetInProgress) {
      throw new Error("JournalStorageService reset is in progress");
    }
    if (!this.hasIndexedDB) {
      throw new Error("IndexedDB is not supported");
    }
    if (this.db) return this.db;
    if (this.dbPromise) return this.dbPromise;

    const promise = new Promise<IDBDatabase>((resolve, reject) => {
      let settled = false;
      let blockedSeen = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const err = new Error(
          blockedSeen
            ? `IndexedDB open of "${CONSTANTS.INDEXED_DB_JOURNAL_NAME}" blocked by another connection`
            : `IndexedDB open of "${CONSTANTS.INDEXED_DB_JOURNAL_NAME}" timed out after ${this.openTimeoutMs}ms`,
        );
        err.name = "IndexedDBBlockedError";
        reject(err);
      }, this.openTimeoutMs);

      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(
          CONSTANTS.INDEXED_DB_JOURNAL_NAME,
          CONSTANTS.INDEXED_DB_JOURNAL_VERSION,
        );
      } catch (err) {
        clearTimeout(timer);
        settled = true;
        reject(err);
        return;
      }

      request.onblocked = () => {
        blockedSeen = true;
      };

      request.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(request.error ?? new Error("Failed to open CachyJournalDB"));
      };

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_ENTRIES)) {
          db.createObjectStore(STORE_ENTRIES, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        if (settled || this.resetInProgress) {
          try {
            db.close();
          } catch {
            // ignore
          }
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error("JournalStorageService reset is in progress"));
          }
          return;
        }
        settled = true;
        clearTimeout(timer);
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // ignore
          }
          if (this.db === db) this.db = null;
          if (this.dbPromise === promise) this.dbPromise = null;
        };
        this.db = db;
        resolve(db);
      };
    }).catch((err) => {
      if (this.dbPromise === promise) this.dbPromise = null;
      throw err;
    });

    this.dbPromise = promise;
    return promise;
  }

  /**
   * Latches out new writes/opens and drains pending commits before closing
   * the connection for factory reset (`BUG-0294`).
   */
  async beginReset(): Promise<void> {
    this.resetInProgress = true;
    this.mutationGeneration++;
    await this.commitQueue.catch(() => {});
    await this.close();
  }

  endReset(): void {
    this.resetInProgress = false;
  }

  /** True from `beginRestore()` until the store has read the device again. */
  get isRestoreHeld(): boolean {
    return this.restoreHeld;
  }

  /**
   * Fences off all other writes while a backup replaces the journal (BUG-1083).
   * Commits queued before are superseded; later ones, WAL appends, loads and
   * resets are refused until `endRestore()`. False if a restore is running.
   */
  beginRestore(): boolean {
    if (this.restoreHeld) return false;
    this.restoreHeld = true;
    this.restoreInProgress = true;
    this.mutationGeneration++;
    return true;
  }

  private restoreEndListeners = new Set<(replaced: boolean) => void>();

  /** `replaced` says whether the journal was replaced by the backup. */
  onRestoreEnded(listener: (replaced: boolean) => void): () => void {
    this.restoreEndListeners.add(listener);
    return () => this.restoreEndListeners.delete(listener);
  }

  /**
   * Lifts the fence; the store takes changes again once it has reloaded.
   * False if the store could not read the device again.
   */
  async endRestore(options?: { discardPending?: boolean }): Promise<boolean> {
    this.restoreInProgress = false;
    try {
      return await this.requestStoreReload(options);
    } finally {
      this.restoreHeld = false;
      for (const listener of [...this.restoreEndListeners]) {
        try {
          listener(options?.discardPending === true);
        } catch (err) {
          console.error("[JournalStorage] A restore listener failed.", err);
        }
      }
    }
  }

  async close(): Promise<void> {
    const pending = this.dbPromise;
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // ignore
      }
      this.db = null;
    }
    if (pending) {
      try {
        const opened = await pending;
        opened.close();
      } catch {
        // ignore
      }
      if (this.dbPromise === pending) this.dbPromise = null;
      this.db = null;
    } else {
      this.dbPromise = null;
    }
  }

  // -- WAL & Grid-ID Receipt Delegates --

  readWal(): WalReadResult {
    return this.wal.readWalForKey(this.wal.tabWalKey);
  }

  readAllWals(): AllWalReadResult {
    return this.wal.readAllWals();
  }

  clearAllWalsSync(): void {
    if (!hasLocalStorageSafe()) return;
    for (const walKey of listAllWalKeys()) {
      localStorage.removeItem(walKey);
    }
  }

  private commitListeners = new Set<() => void>();
  private flushHandler: (() => Promise<unknown>) | null = null;

  registerFlushHandler(handler: () => Promise<unknown>): void {
    this.flushHandler = handler;
  }

  /** Has the store write what is still pending. */
  async requestStoreFlush(): Promise<void> {
    await this.flushHandler?.();
  }

  private reloadHandler: ((options?: { discardPending?: boolean }) => Promise<boolean | void>) | null = null;

  registerReloadHandler(handler: (options?: { discardPending?: boolean }) => Promise<boolean | void>): void {
    this.reloadHandler = handler;
  }

  /** False if nobody read the device again. */
  async requestStoreReload(options?: { discardPending?: boolean }): Promise<boolean> {
    if (!this.reloadHandler) return false;
    return (await this.reloadHandler(options)) !== false;
  }

  subscribeCommits(listener: () => void): () => void {
    this.commitListeners.add(listener);
    return () => {
      this.commitListeners.delete(listener);
    };
  }

  private notifyCommit(): void {
    for (const listener of this.commitListeners) {
      try {
        listener();
      } catch {
        // Keep other listeners running
      }
    }
  }

  appendWalOpsSync(changes: JournalCommitChanges): WalWriteResult {
    const res = this.wal.appendWalOpsSync(
      changes,
      this.resolveOrderForId,
      this.resetOrderFromEntries,
      this.deleteOrderForId,
      this.resetInProgress || this.restoreInProgress,
    );
    if (res.ok) this.notifyCommit();
    return res;
  }

  readGridFillIdsSync(): Set<string> | null {
    return this.wal.readGridFillIdsSync();
  }

  repairGridFillReceipt(entries: readonly JournalEntry[]): boolean {
    return this.wal.syncGridFillIdsFromEntries(entries, { force: true });
  }

  // -- Migration, Load & Incremental Commit --

  private requestPersistentStorageOnce(): void {
    if (this.persistRequested || !browser) return;
    this.persistRequested = true;
    try {
      const storage = globalThis.navigator?.storage;
      if (storage && typeof storage.persist === "function") {
        void storage.persist().catch(() => {});
      }
    } catch {
      // ignore
    }
  }

  async loadAll(): Promise<JournalLoadResult> {
    if (this.resetInProgress) {
      return { status: "error", error: new Error("JournalStorageService reset is in progress") };
    }
    // Checked again before every write: a load that began before a restore or
    // reset must not replay what that replaced.
    const loadGen = this.mutationGeneration;
    const superseded = () => this.restoreInProgress || loadGen !== this.mutationGeneration;
    const supersededResult = (): JournalLoadResult => ({
      status: "error",
      error: new Error("Journal load was superseded by a restore or reset"),
    });
    if (superseded()) return supersededResult();
    try {
      // 1. Fail-closed if any WAL key is corrupt or unreadable (ADR-0032).
      const initialWalCheck = this.wal.readAllWals();
      if (!initialWalCheck.ok) {
        return initialWalCheck.reason === "corrupt"
          ? { status: "unreadable", rawText: initialWalCheck.rawText, source: "wal" }
          : { status: "error", error: initialWalCheck.error };
      }

      // 2. Check legacy localStorage["tradeJournal"] before opening/mutating IDB.
      let legacyRaw: string | null = null;
      let legacyParsed: unknown[] | null = null;
      if (hasLocalStorageSafe()) {
        legacyRaw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
        if (legacyRaw !== null && legacyRaw !== "") {
          try {
            const parsed: unknown = JSON.parse(legacyRaw);
            if (!Array.isArray(parsed)) {
              return { status: "unreadable", rawText: legacyRaw, source: "legacy" };
            }
            legacyParsed = parsed;
          } catch {
            return { status: "unreadable", rawText: legacyRaw, source: "legacy" };
          }
        }
      }

      const db = await this.getDB();

      // 3. Read migration metadata + existing IDB count.
      const metaTx = db.transaction([STORE_META, STORE_ENTRIES], "readonly");
      const metaStore = metaTx.objectStore(STORE_META);
      const preEntryStore = metaTx.objectStore(STORE_ENTRIES);
      const [migratedMeta, fingerprintMeta, quarantineMeta, lastFlushedMeta, existingIdbCount] =
        await Promise.all([
          idbRequestPromise<{ key: string; value?: boolean } | undefined>(
            metaStore.get(META_MIGRATED_KEY),
          ),
          idbRequestPromise<{ key: string; value?: string } | undefined>(
            metaStore.get(META_MIGRATION_FINGERPRINT_KEY),
          ),
          idbRequestPromise<{ key: string; value?: unknown[] } | undefined>(
            metaStore.get(META_QUARANTINE_KEY),
          ),
          idbRequestPromise<{ key: string; value?: Record<string, number> } | undefined>(
            metaStore.get(META_LAST_FLUSHED_SEQ_KEY),
          ),
          idbRequestPromise<number>(preEntryStore.count()),
        ]);
      await idbTxDone(metaTx);

      const alreadyMigrated = migratedMeta?.value === true;
      let quarantined: unknown[] = Array.isArray(quarantineMeta?.value)
        ? [...quarantineMeta.value]
        : [];
      const lastFlushedByTab: Record<string, number> = isPlainObject(lastFlushedMeta?.value)
        ? { ...(lastFlushedMeta.value as Record<string, number>) }
        : {};
      let migratedFromLegacy = false;

      // 4. Atomic non-destructive migration from legacy localStorage.
      if (legacyParsed !== null && legacyRaw !== null && !alreadyMigrated) {
        const fingerprint = computeLegacyFingerprint(legacyRaw, legacyParsed.length);
        const normalized: JournalEntry[] = [];
        const newQuarantined: unknown[] = [];

        for (let i = 0; i < legacyParsed.length; i++) {
          const raw = legacyParsed[i];
          if (!hasMinimumJournalShape(raw)) {
            newQuarantined.push(raw);
            continue;
          }
          try {
            normalized.push(normalizeJournalEntry(raw));
          } catch {
            newQuarantined.push(raw);
          }
          if ((i + 1) % NORMALIZE_CHUNK_SIZE === 0) {
            await yieldToEventLoop();
          }
        }

        const uniqueEntries = ensureUniqueIds(normalized);
        quarantined = [...quarantined, ...newQuarantined];

        // If IDB already holds pre-hydration entries, merge instead of wiping them.
        const existingIds = new Set<string>();
        let orderOffset = 0;
        if (existingIdbCount > 0) {
          const existingTx = db.transaction(STORE_ENTRIES, "readonly");
          const existingRaw = await idbRequestPromise<unknown[]>(
            existingTx.objectStore(STORE_ENTRIES).getAll(),
          );
          await idbTxDone(existingTx);
          for (const rec of existingRaw) {
            if (isPlainObject(rec) && typeof rec.id === "string") {
              existingIds.add(rec.id);
            }
          }
          orderOffset = existingRaw.length;
        }

        const recordsToWrite = uniqueEntries
          .filter((entry) => !existingIds.has(String(entry.id)))
          .map((entry, idx) => toStoredJournalRecord(entry, orderOffset + idx));

        if (superseded()) return supersededResult();
        const migTx = db.transaction([STORE_ENTRIES, STORE_META], "readwrite");
        const entryStore = migTx.objectStore(STORE_ENTRIES);
        const mStore = migTx.objectStore(STORE_META);

        for (const rec of recordsToWrite) {
          entryStore.put(rec);
        }
        if (quarantined.length > 0) {
          mStore.put({ key: META_QUARANTINE_KEY, value: quarantined });
        }
        await idbTxDone(migTx);

        // Verify persisted count BEFORE recording migration flag & removing legacy key.
        const verifyTx = db.transaction(STORE_ENTRIES, "readonly");
        const count = await idbRequestPromise<number>(verifyTx.objectStore(STORE_ENTRIES).count());
        await idbTxDone(verifyTx);
        const expectedMin = existingIdbCount + recordsToWrite.length;
        if (count < expectedMin) {
          throw new Error(
            `Journal migration verification failed: expected >= ${expectedMin}, got ${count}`,
          );
        }

        if (superseded()) return supersededResult();
        const flagTx = db.transaction(STORE_META, "readwrite");
        const flagStore = flagTx.objectStore(STORE_META);
        flagStore.put({
          key: META_MIGRATED_KEY,
          value: true,
          migratedAt: new Date().toISOString(),
        });
        flagStore.put({
          key: META_MIGRATION_FINGERPRINT_KEY,
          value: fingerprint,
        });
        await idbTxDone(flagTx);

        if (superseded()) return supersededResult();
        // Re-read legacy key immediately before removal (TOCTOU protection).
        if (hasLocalStorageSafe()) {
          const latestLegacyRaw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
          if (latestLegacyRaw === legacyRaw) {
            localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
          }
        }
        migratedFromLegacy = true;
      } else if (
        legacyParsed !== null &&
        legacyRaw !== null &&
        alreadyMigrated &&
        hasLocalStorageSafe()
      ) {
        const currentFingerprint = computeLegacyFingerprint(legacyRaw, legacyParsed.length);
        if (fingerprintMeta?.value === currentFingerprint && !superseded()) {
          const latestLegacyRaw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
          if (latestLegacyRaw === legacyRaw) {
            localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
          }
        }
      } else if (legacyParsed === null && !alreadyMigrated) {
        // Fresh install without legacy key: mark migrated so stale future tradeJournal cannot wipe IDB.
        if (superseded()) return supersededResult();
        const flagTx = db.transaction(STORE_META, "readwrite");
        const flagStore = flagTx.objectStore(STORE_META);
        flagStore.put({
          key: META_MIGRATED_KEY,
          value: true,
          migratedAt: new Date().toISOString(),
        });
        flagStore.put({ key: META_MIGRATION_FINGERPRINT_KEY, value: "none" });
        await idbTxDone(flagTx);
      }

      // 5. Read all entries from IDB sorted by stored order.
      const readTx = db.transaction(STORE_ENTRIES, "readonly");
      const rawRecords = await idbRequestPromise<unknown[]>(
        readTx.objectStore(STORE_ENTRIES).getAll(),
      );
      await idbTxDone(readTx);

      const orderedRaw = sortRawRecordsByOrder(rawRecords);
      this.knownOrderById.clear();
      this.nextOrder = 0;

      const entriesMap = new Map<string, JournalEntry>();
      for (let idx = 0; idx < orderedRaw.length; idx++) {
        const { clean, order } = orderedRaw[idx];
        const effectiveOrder = order === Number.MAX_SAFE_INTEGER ? idx : order;
        if (!hasMinimumJournalShape(clean)) {
          quarantined.push(clean);
          continue;
        }
        try {
          const entry = normalizeJournalEntry(clean);
          const id = String(entry.id);
          entriesMap.set(id, entry);
          this.knownOrderById.set(id, effectiveOrder);
          if (effectiveOrder >= this.nextOrder) {
            this.nextOrder = effectiveOrder + 1;
          }
        } catch {
          quarantined.push(clean);
        }
        if ((idx + 1) % NORMALIZE_CHUNK_SIZE === 0) {
          await yieldToEventLoop();
        }
      }

      // 6. Re-read WAL fresh before replay so sibling commits during load are never overwritten.
      const freshWalCheck = this.wal.readAllWals();
      if (!freshWalCheck.ok) {
        return freshWalCheck.reason === "corrupt"
          ? { status: "unreadable", rawText: freshWalCheck.rawText, source: "wal" }
          : { status: "error", error: freshWalCheck.error };
      }

      const pendingOps = freshWalCheck.allOps.filter(
        (op) => op.seq > (lastFlushedByTab[op.tabId] ?? 0),
      );
      const replayedWalCount = pendingOps.length;

      if (replayedWalCount > 0) {
        const replayedOpIds = new Set<string>();
        const quarantineCountBefore = quarantined.length;
        if (superseded()) return supersededResult();
        const replayTx = db.transaction([STORE_ENTRIES, STORE_META], "readwrite");
        const replayStore = replayTx.objectStore(STORE_ENTRIES);
        const replayMeta = replayTx.objectStore(STORE_META);

        for (const op of pendingOps) {
          replayedOpIds.add(op.opId);
          if (op.seq > (lastFlushedByTab[op.tabId] ?? 0)) {
            lastFlushedByTab[op.tabId] = op.seq;
          }

          if (op.op === "clear") {
            entriesMap.clear();
            this.knownOrderById.clear();
            this.nextOrder = 0;
            replayStore.clear();
          } else if (op.op === "replace") {
            entriesMap.clear();
            this.knownOrderById.clear();
            this.nextOrder = 0;
            replayStore.clear();
            for (let idx = 0; idx < op.entries.length; idx++) {
              const rawEntry = op.entries[idx];
              if (!isPlainObject(rawEntry)) {
                quarantined.push(rawEntry);
                continue;
              }
              const { clean, order } = stripInternalOrder(rawEntry);
              if (!hasMinimumJournalShape(clean)) {
                quarantined.push(rawEntry);
                continue;
              }
              try {
                const entry = normalizeJournalEntry(clean);
                const effectiveOrder = order ?? idx;
                const stored = toStoredJournalRecord(entry, effectiveOrder);
                entriesMap.set(stored.id, entry);
                this.knownOrderById.set(stored.id, effectiveOrder);
                if (effectiveOrder >= this.nextOrder) {
                  this.nextOrder = effectiveOrder + 1;
                }
                replayStore.put(stored);
              } catch {
                quarantined.push(rawEntry);
              }
            }
          } else if (op.op === "put") {
            if (!isPlainObject(op.entry)) {
              quarantined.push(op.entry);
              continue;
            }
            const { clean, order: embeddedOrder } = stripInternalOrder(op.entry);
            if (!hasMinimumJournalShape(clean)) {
              quarantined.push(op.entry);
              continue;
            }
            try {
              const entry = normalizeJournalEntry(clean);
              const tempId = String(entry.id);
              const effectiveOrder =
                op.order ?? embeddedOrder ?? this.resolveOrderForId(tempId);
              const stored = toStoredJournalRecord(entry, effectiveOrder);
              entriesMap.set(stored.id, entry);
              this.knownOrderById.set(stored.id, effectiveOrder);
              if (effectiveOrder >= this.nextOrder) {
                this.nextOrder = effectiveOrder + 1;
              }
              replayStore.put(stored);
            } catch {
              quarantined.push(op.entry);
            }
          } else if (op.op === "delete") {
            entriesMap.delete(op.id);
            this.knownOrderById.delete(op.id);
            replayStore.delete(op.id);
          }
        }

        replayMeta.put({ key: META_LAST_FLUSHED_SEQ_KEY, value: lastFlushedByTab });
        if (quarantined.length > quarantineCountBefore) {
          replayMeta.put({ key: META_QUARANTINE_KEY, value: quarantined });
        }

        await idbTxDone(replayTx);
        this.wal.pruneWalOpsSync(replayedOpIds);
      }

      const entries = [...entriesMap.values()].sort((a, b) => {
        const oa = this.knownOrderById.get(String(a.id)) ?? 0;
        const ob = this.knownOrderById.get(String(b.id)) ?? 0;
        return oa - ob;
      });

      if (superseded()) return supersededResult();
      const receiptBefore = this.wal.readGridFillIdsSync();
      const gridReceiptCorrupt = receiptBefore === null;
      if (!gridReceiptCorrupt) {
        this.wal.syncGridFillIdsFromEntries(entries);
      }
      this.requestPersistentStorageOnce();

      return {
        status: "ready",
        entries,
        quarantined,
        migratedFromLegacy,
        replayedWalCount,
        gridReceiptCorrupt,
      };
    } catch (error) {
      return { status: "error", error };
    }
  }

  /**
   * Commits incremental changes (or a full replacement) to `CachyJournalDB`
   * serially, updating `lastFlushedSeqByTab` atomically in the same transaction.
   * Resolves `false` when a clear or reset superseded it and nothing was written.
   */
  commitChanges(
    changes: JournalCommitChanges,
    committedOpIds?: Iterable<string>,
    committedMaxSeqForTab?: number,
    options?: { restore: true },
  ): Promise<boolean> {
    if (this.restoreInProgress && !options?.restore) return Promise.resolve(false);
    const capturedGen = this.mutationGeneration;
    const task = this.commitQueue.then(() =>
      this.executeCommitChanges(changes, capturedGen, committedOpIds, committedMaxSeqForTab, options?.restore),
    );
    this.commitQueue = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  private async executeCommitChanges(
    changes: JournalCommitChanges,
    capturedGen: number,
    committedOpIds?: Iterable<string>,
    committedMaxSeqForTab?: number,
    restore?: boolean,
  ): Promise<boolean> {
    if (this.resetInProgress || capturedGen !== this.mutationGeneration) {
      return false;
    }
    if (hasMixedCommitShapes(changes)) {
      throw new Error("Cannot combine replaceAll with incremental upserts/deletes");
    }

    let preparedReplace: StoredJournalRecord[] | null = null;
    const preparedUpserts: StoredJournalRecord[] = [];
    const preparedDeletes: string[] = [];

    if (changes.replaceAll !== undefined) {
      for (const entry of changes.replaceAll) {
        if (extractValidId(entry) === null) {
          throw new Error("Cannot commit journal entry without a valid id");
        }
      }
      preparedReplace = this.resetOrderFromEntries([...changes.replaceAll]);
    } else {
      if (changes.deletes) {
        for (const rawId of changes.deletes) {
          const id = String(rawId);
          if (id === "") throw new Error("Cannot delete journal entry with empty id");
          this.knownOrderById.delete(id);
          preparedDeletes.push(id);
        }
      }
      if (changes.upserts) {
        for (const entry of changes.upserts) {
          const id = extractValidId(entry);
          if (id === null) {
            throw new Error("Cannot commit journal entry without a valid id");
          }
          const order = this.resolveOrderForId(id, changes.orderById);
          preparedUpserts.push(toStoredJournalRecord(entry, order));
        }
      }
    }

    const db = await this.getDB();
    // A restore replaces every unsaved change too: what the WALs hold is marked
    // as applied in the same transaction, so no crash or blocked storage can
    // replay it over the restored journal (BUG-1083).
    const replaced = restore ? this.wal.readAllWals() : null;
    const tx = db.transaction([STORE_ENTRIES, STORE_META], "readwrite");
    const entryStore = tx.objectStore(STORE_ENTRIES);
    const metaStore = tx.objectStore(STORE_META);

    try {
      if (committedMaxSeqForTab !== undefined && Number.isSafeInteger(committedMaxSeqForTab)) {
        const existingMeta = await idbRequestPromise<
          { key: string; value?: Record<string, number> } | undefined
        >(metaStore.get(META_LAST_FLUSHED_SEQ_KEY));
        const map: Record<string, number> = isPlainObject(existingMeta?.value)
          ? { ...(existingMeta.value as Record<string, number>) }
          : {};
        if (committedMaxSeqForTab > (map[this.wal.tabId] ?? 0)) {
          map[this.wal.tabId] = committedMaxSeqForTab;
          metaStore.put({ key: META_LAST_FLUSHED_SEQ_KEY, value: map });
        }
      }

      if (preparedReplace !== null) {
        if (replaced?.ok) {
          const applied: Record<string, number> = {};
          for (const op of replaced.allOps) {
            applied[op.tabId] = Math.max(applied[op.tabId] ?? 0, op.seq);
          }
          metaStore.put({ key: META_LAST_FLUSHED_SEQ_KEY, value: applied });
        } else if (committedMaxSeqForTab === undefined) {
          metaStore.delete(META_LAST_FLUSHED_SEQ_KEY);
        }
        entryStore.clear();
        for (const rec of preparedReplace) {
          entryStore.put(rec);
        }
      } else {
        for (const id of preparedDeletes) {
          entryStore.delete(id);
        }
        for (const rec of preparedUpserts) {
          entryStore.put(rec);
        }
      }
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // ignore
      }
      throw err;
    }

    await idbTxDone(tx);
    this.wal.updateGridFillIdsForChanges(changes);

    if (committedOpIds) {
      this.wal.pruneWalOpsSync(new Set(committedOpIds));
    }
    if (replaced?.ok) {
      // Keeps each WAL's sequence counting on, past what was marked above.
      this.wal.pruneWalOpsSync(new Set(replaced.allOps.map((op) => op.opId)));
    } else if (replaced) {
      // An unreadable WAL has no operations to mark; it is removed.
      try {
        this.clearAllWalsSync();
      } catch (err) {
        console.warn("[JournalStorage] Could not remove an unreadable WAL after a restore.", err);
      }
    }
    this.notifyCommit();
    return true;
  }

  async exportAllRecords(): Promise<StoredJournalRecord[]> {
    await this.commitQueue;
    if (!this.hasIndexedDB) return [];
    const db = await this.getDB();
    const tx = db.transaction(STORE_ENTRIES, "readonly");
    const rawRecords = await idbRequestPromise<unknown[]>(
      tx.objectStore(STORE_ENTRIES).getAll(),
    );
    await idbTxDone(tx);
    return sortRawRecordsByOrder(rawRecords).map(({ clean }) => clean);
  }

  /**
   * Clears all journal entries, WALs, and grid-ID receipts inside `commitQueue`,
   * incrementing `mutationGeneration` so prior queued commits cannot resurrect data.
   * Requires `confirmed: true` and proof that any unreadable raw text was saved (`ADR-0032`).
   */
  async clearAll(options: {
    confirmed: boolean;
    savedUnreadableRawTexts?: readonly string[];
  }): Promise<void> {
    if (!options?.confirmed) {
      throw new Error("Journal clearAll requires explicit ADR-0032 confirmation");
    }
    if (this.restoreInProgress) throw new Error("A journal restore is running");

    // Verify unreadable raw texts were explicitly provided as saved if present.
    if (hasLocalStorageSafe()) {
      const savedSet = new Set(options.savedUnreadableRawTexts ?? []);
      const legacyRaw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
      if (legacyRaw !== null && legacyRaw !== "") {
        let legacyIsArray: boolean;
        try {
          legacyIsArray = Array.isArray(JSON.parse(legacyRaw));
        } catch {
          legacyIsArray = false;
        }
        if (!legacyIsArray && !savedSet.has(legacyRaw)) {
          throw new Error("Unreadable legacy journal must be saved before clearAll (ADR-0032)");
        }
      }
      const walCheck = this.wal.readAllWals();
      if (!walCheck.ok && walCheck.reason === "corrupt" && !savedSet.has(walCheck.rawText)) {
        throw new Error("Unreadable journal WAL must be saved before clearAll (ADR-0032)");
      }
    }

    this.mutationGeneration++;
    const task = this.commitQueue.then(async () => {
      this.knownOrderById.clear();
      this.nextOrder = 0;

      if (hasLocalStorageSafe()) {
        localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
        for (const walKey of listAllWalKeys()) {
          localStorage.removeItem(walKey);
        }
        localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY);
      }

      if (!this.hasIndexedDB) return;
      const db = await this.getDB();
      const tx = db.transaction([STORE_ENTRIES, STORE_META], "readwrite");
      tx.objectStore(STORE_ENTRIES).clear();
      tx.objectStore(STORE_META).delete(META_QUARANTINE_KEY);
      tx.objectStore(STORE_META).delete(META_MIGRATION_FINGERPRINT_KEY);
      tx.objectStore(STORE_META).delete(META_LAST_FLUSHED_SEQ_KEY);
      tx.objectStore(STORE_META).put({ key: META_MIGRATED_KEY, value: true });
      await idbTxDone(tx);
      this.notifyCommit();
    });
    this.commitQueue = task.catch(() => {});
    return task;
  }

  async getQuotaStatus(): Promise<JournalQuotaStatus> {
    const stats = await StorageHelper.getStats();
    const localStorageUsed = measureLocalStorageBytes();
    const lsPercent = (localStorageUsed / LOCAL_STORAGE_FALLBACK_QUOTA_BYTES) * 100;
    const effectivePercent = Math.max(stats.percentUsed, lsPercent);
    const level: JournalQuotaStatus["level"] =
      effectivePercent >= JOURNAL_QUOTA_CRITICAL_PERCENT
        ? "critical"
        : effectivePercent >= JOURNAL_QUOTA_WARNING_PERCENT
          ? "warning"
          : "ok";
    return {
      used: stats.used,
      quota: stats.quota,
      percentUsed: stats.percentUsed,
      localStorageUsed,
      level,
    };
  }
}

export const journalStorageService = new JournalStorageService();
