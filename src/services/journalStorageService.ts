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
  changedElsewhere,
  INTERNAL_REV_FIELD,
  judgeUpsert,
  revOf,
  revTime,
  sameValue,
  type SeenRecord,
} from "./journalConflict";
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
      /** Symbols of WAL changes another tab's newer write kept out. */
      walConflicts: string[];
      /** A delete-all or replacement in a WAL was not applied. */
      replaceRefused: boolean;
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

export interface JournalCommitOptions {
  restore?: true;
  /**
   * Changes kept out because another tab wrote them meanwhile. `ids` is empty
   * when a whole replacement was refused.
   */
  onConflict?: (symbols: string[], ids: string[]) => void;
  /** Another tab's changes were combined with these; memory is now behind. */
  onMerged?: (symbols: string[]) => void;
}

interface PreparedChanges {
  replace: StoredJournalRecord[] | null;
  upserts: StoredJournalRecord[];
  deletes: string[];
}

function symbolOf(record: unknown): string {
  const symbol = (record as { symbol?: unknown } | undefined)?.symbol;
  return typeof symbol === "string" ? symbol : "?";
}

/** A record without order and revision. */
function cleanOf(raw: unknown): Record<string, unknown> | undefined {
  return isPlainObject(raw) ? stripInternalOrder(raw).clean : undefined;
}

/**
 * A clean record as this build would write it, so that data stored by an older
 * one does not look changed. Unreadable records are compared as they are.
 */
function comparable(record: Record<string, unknown>): Record<string, unknown> {
  try {
    const copy = structuredClone(record);
    return stripInternalOrder(toStoredJournalRecord(normalizeJournalEntry(copy))).clean;
  } catch {
    return record;
  }
}

export class JournalStorageService {
  /** What this tab has read or written, by id (BUG-1081). */
  private seen = new Map<string, SeenRecord>();
  /** When this tab last began reading the journal; null before the first time. */
  private loadedAt: number | null = null;
  private revCount = 0;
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

  get isResetInProgress(): boolean {
    return this.resetInProgress;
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

  private keptOutListeners = new Set<(ids: string[]) => void>();

  /** Told which changes were kept out, once memory holds the other tab's version. */
  onKeptOut(listener: (ids: string[]) => void): () => void {
    this.keptOutListeners.add(listener);
    return () => this.keptOutListeners.delete(listener);
  }

  announceKeptOut(ids: string[]): void {
    for (const listener of [...this.keptOutListeners]) {
      try {
        listener(ids);
      } catch (err) {
        console.error("[JournalStorage] A conflict listener failed.", err);
      }
    }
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

  /** `exitOrigin` of an entry as this tab last read or wrote it on the device. */
  storedExitOrigin(id: string): unknown {
    return this.seen.get(id)?.record.exitOrigin;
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
      {
        // Before the first read nothing was seen: only new ids replay.
        seenRev: (id) => this.seen.get(id)?.rev ?? null,
        asOf: this.loadedAt ?? 0,
      },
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

  private nextRev(marker = ""): string {
    return `${Date.now()}:${marker}${this.wal.tabId}:${++this.revCount}`;
  }

  /**
   * `pending` names the entries with unsaved changes: their older base is kept,
   * so that saving them still notices what another tab wrote.
   */
  async loadAll(options?: { pending?: () => ReadonlySet<string> }): Promise<JournalLoadResult> {
    const loadStarted = Date.now();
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
      const rawById = new Map<string, Record<string, unknown>>();
      for (const raw of rawRecords) {
        if (isPlainObject(raw) && typeof raw.id === "string") rawById.set(raw.id, raw);
      }
      const walConflicts: string[] = [];
      let replaceRefused = false;
      /** Ids a tab's own replayed clear removed; its later edits are not stale. */
      const clearedByTab = new Map<string, Set<string>>();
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

          // BUG-1081: an older copy does not overwrite a newer write. What is
          // kept out is quarantined.
          if ((op.op === "clear" || op.op === "replace") && op.asOf !== undefined) {
            const newer = [...rawById.values()].filter(
              (raw) => changedElsewhere(raw, null, op.tabId) && revTime(revOf(raw)) > (op.asOf as number),
            );
            // Nor does it bring back what was deleted since its writer saw it.
            const known = new Set(op.op === "replace" ? op.known : []);
            const revived =
              op.op === "replace"
                ? op.entries.filter(
                    (record) =>
                      known.has(record.id) &&
                      !rawById.has(record.id) &&
                      !clearedByTab.get(op.tabId)?.has(record.id),
                  )
                : [];
            if (newer.length > 0 || revived.length > 0) {
              walConflicts.push(...[...newer, ...revived].map(symbolOf));
              replaceRefused = true;
              continue;
            }
          }
          if (op.op === "clear" || op.op === "replace") {
            clearedByTab.set(op.tabId, new Set(rawById.keys()));
          }
          if ((op.op === "put" || op.op === "delete") && op.seen !== undefined) {
            const id = op.op === "put" ? String(op.entry.id) : op.id;
            const raw = rawById.get(id);
            const outdated = raw
              ? changedElsewhere(raw, op.seen, op.tabId) &&
                !(op.op === "put" && sameValue(cleanOf(raw), cleanOf(op.entry)))
              : op.op === "put" && op.seen !== null && !clearedByTab.get(op.tabId)?.has(id);
            if (outdated) {
              walConflicts.push(symbolOf(op.op === "put" ? op.entry : raw));
              if (op.op === "put") quarantined.push(op.entry);
              continue;
            }
          }

          if (op.op === "clear") {
            rawById.clear();
            entriesMap.clear();
            this.knownOrderById.clear();
            this.nextOrder = 0;
            replayStore.clear();
          } else if (op.op === "replace") {
            rawById.clear();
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
                stored[INTERNAL_REV_FIELD] = `${Date.now()}:${op.tabId}:w${op.seq}`;
                rawById.set(stored.id, stored);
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
              stored[INTERNAL_REV_FIELD] = `${Date.now()}:${op.tabId}:w${op.seq}`;
              rawById.set(stored.id, stored);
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
            rawById.delete(op.id);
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

      // Quarantined records are marked as read too, or "delete all" could never pass.
      const seen = new Map<string, SeenRecord>();
      // Read now, not when the load began: edits made meanwhile are pending too.
      const pending = options?.pending?.() ?? new Set<string>();
      for (const [id, raw] of rawById) {
        const record = cleanOf(raw);
        // A copy: entries handed out are repaired in place.
        if (record && !pending.has(id)) seen.set(id, { rev: revOf(raw), record: structuredClone(record) });
      }
      for (const id of pending) {
        const before = this.seen.get(id);
        if (before) seen.set(id, before);
      }
      this.seen = seen;
      this.loadedAt = loadStarted;

      return {
        status: "ready",
        entries,
        quarantined,
        migratedFromLegacy,
        replayedWalCount,
        gridReceiptCorrupt,
        walConflicts,
        replaceRefused,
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
    options?: JournalCommitOptions,
  ): Promise<boolean> {
    if (this.restoreInProgress && !options?.restore) return Promise.resolve(false);
    const capturedGen = this.mutationGeneration;
    const task = this.commitQueue.then(() =>
      this.executeCommitChanges(changes, capturedGen, committedOpIds, committedMaxSeqForTab, options),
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
    options?: JournalCommitOptions,
  ): Promise<boolean> {
    const restore = options?.restore;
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

    const prepared: PreparedChanges = { replace: preparedReplace, upserts: preparedUpserts, deletes: preparedDeletes };
    let checked: Awaited<ReturnType<JournalStorageService["checkOthers"]>>;
    try {
      // A restore is meant to replace whatever is there.
      checked = await this.checkOthers(entryStore, prepared, restore === true || this.loadedAt === null);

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

      if (checked.replace !== null) {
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
        for (const rec of checked.replace) {
          entryStore.put(rec);
        }
      } else {
        for (const id of checked.deletes) {
          entryStore.delete(id);
        }
        for (const rec of checked.upserts) {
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
    for (const [id, record] of checked.seen) {
      if (record) this.seen.set(id, record);
      else this.seen.delete(id);
    }
    // Only what was written: a receipt for a kept-out fill would stop it being booked.
    this.wal.updateGridFillIdsForChanges(
      checked.conflicts.length === 0
        ? changes
        : preparedReplace !== null
          ? {}
          : {
              upserts: (changes.upserts ?? []).filter((e) => !checked.keptOut.has(String(e.id))),
              deletes: (changes.deletes ?? []).filter((id) => !checked.keptOut.has(String(id))),
            },
    );
    if (checked.conflicts.length > 0) options?.onConflict?.(checked.conflicts, [...checked.keptOut]);
    if (checked.merged.length > 0) options?.onMerged?.(checked.merged);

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

  /**
   * BUG-1081: what of `prepared` may be written over the records as they are
   * now, read in the writing transaction. `unchecked` skips the comparison.
   */
  private async checkOthers(entryStore: IDBObjectStore, prepared: PreparedChanges, unchecked: boolean) {
    const tabId = this.wal.tabId;
    const conflicts: string[] = [];
    const keptOut = new Set<string>();
    /** Applied once the transaction committed; `null` forgets the id. */
    const seen = new Map<string, SeenRecord | null>();
    /** Symbols of records combined with another tab's changes. */
    const merged: string[] = [];
    const stamp = (record: StoredJournalRecord, marker = ""): StoredJournalRecord => ({
      ...record,
      [INTERNAL_REV_FIELD]: this.nextRev(marker),
    });
    const readAll = async () => {
      const rows = await idbRequestPromise<unknown[]>(entryStore.getAll());
      return new Map(rows.filter(isPlainObject).map((row) => [String(row.id), row]));
    };

    if (prepared.replace !== null) {
      if (!unchecked) {
        const stored = await readAll();
        for (const [id, row] of stored) {
          if (changedElsewhere(row, this.seen.get(id)?.rev, tabId)) conflicts.push(symbolOf(row));
        }
        // Deleted in another tab since it was read: it must not come back.
        for (const record of prepared.replace) {
          if (this.seen.has(record.id) && !stored.has(record.id)) conflicts.push(symbolOf(record));
        }
      }
      if (conflicts.length > 0) {
        return { replace: null, upserts: [], deletes: [], conflicts, keptOut, seen, merged };
      }
      const replace = prepared.replace.map((record) => {
        const written = stamp(record);
        seen.set(record.id, { rev: revOf(written), record: stripInternalOrder(written).clean });
        return written;
      });
      for (const id of this.seen.keys()) if (!seen.has(id)) seen.set(id, null);
      return { replace, upserts: [], deletes: [], conflicts, keptOut, seen, merged };
    }

    const ids = [...prepared.deletes, ...prepared.upserts.map((record) => record.id)];
    const rows = unchecked
      ? []
      : await Promise.all(ids.map((id) => idbRequestPromise<unknown>(entryStore.get(id))));
    const stored = new Map(ids.map((id, i) => [id, rows[i]]));

    const deletes = prepared.deletes.filter((id) => {
      const row = stored.get(id);
      if (row !== undefined && changedElsewhere(row, this.seen.get(id)?.rev, tabId)) {
        conflicts.push(symbolOf(row));
        keptOut.add(id);
        return false;
      }
      seen.set(id, null);
      return true;
    });

    // One exchange trade, synced by two tabs under two ids, is booked once.
    const isNewSynced = (record: StoredJournalRecord) =>
      record.isManual === false &&
      typeof record.tradeId === "string" &&
      !this.seen.has(record.id) &&
      stored.get(record.id) === undefined;
    const others = !unchecked && prepared.upserts.some(isNewSynced) ? await readAll() : null;
    const unseenTrades = new Set(
      [...(others ?? [])]
        .filter(([id, row]) => !this.seen.has(id) && changedElsewhere(row, undefined, tabId))
        .map(([, row]) => row.tradeId),
    );

    const upserts: StoredJournalRecord[] = [];
    for (const record of prepared.upserts) {
      const { id } = record;
      const { clean: mine, order } = stripInternalOrder(record);
      const before = this.seen.get(id);
      const row = stored.get(id);
      let verdict: ReturnType<typeof judgeUpsert> = { kind: "write" };
      if (!unchecked) {
        // The representation only matters for what another tab wrote.
        const view = changedElsewhere(row, before?.rev, tabId) ? comparable : (record: Record<string, unknown>) => record;
        verdict =
          isNewSynced(record) && unseenTrades.has(record.tradeId)
            ? { kind: "conflict" }
            : judgeUpsert({
                stored: row,
                theirs: isPlainObject(row) ? view(cleanOf(row) as Record<string, unknown>) : undefined,
                kept: cleanOf(row),
                mine,
                seen: before ? { rev: before.rev, record: view(before.record) } : undefined,
                tabId,
              });
      }
      if (verdict.kind === "conflict") {
        conflicts.push(symbolOf(mine));
        keptOut.add(id);
        continue;
      }
      if (verdict.kind === "merged") {
        merged.push(symbolOf(mine));
        const combined = verdict.record as StoredJournalRecord;
        const written = toStoredJournalRecord(combined as unknown as JournalEntry, order);
        upserts.push(stamp(written, "merged-"));
        // Memory still holds `mine`: the next change is combined the same way.
        seen.set(id, { rev: "behind", record: mine });
        continue;
      }
      const written = stamp(record);
      upserts.push(written);
      seen.set(id, { rev: revOf(written), record: mine });
    }
    return { replace: null, upserts, deletes, conflicts, keptOut, seen, merged };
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
      this.seen.clear();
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
