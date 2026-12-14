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
 * Journal IndexedDB persistence & synchronous Write-Ahead Log (FEAT-0959, ADR-0036).
 *
 * All journal data is Class A (on-device only, ADR-0001).
 * - `CachyJournalDB` holds the full journal without `localStorage`'s ~5 MB cap.
 * - `cachy_journal_wal_v1` in `localStorage` provides synchronous durability for
 *   `pagehide`/`beforeunload` and live-grid fill settlement (`BUG-0885`).
 * - `cachy_journal_grid_ids_v1` provides a compact synchronous ID index for
 *   `liveGridFillHold` without parsing the whole journal.
 * - Unreadable legacy `tradeJournal` or WAL payloads fail closed and stay
 *   untouched until the trader saves and resets them (`ADR-0032`).
 */

import { browser } from "$app/env";
import { CONSTANTS } from "../lib/constants";
import { normalizeJournalEntry } from "../lib/journalEntry";
import type { JournalEntry } from "../stores/types";
import { StorageHelper } from "../utils/storageHelper";
import { generateId } from "../utils/utils";

const STORE_ENTRIES = "entries";
const STORE_META = "meta";
const META_MIGRATED_KEY = "migratedFromLocalStorage";
const META_QUARANTINE_KEY = "quarantinedEntries";
const INTERNAL_ORDER_FIELD = "_order";

export const JOURNAL_DB_OPEN_TIMEOUT_MS = 5000;
export const JOURNAL_QUOTA_WARNING_PERCENT = 80;
export const JOURNAL_QUOTA_CRITICAL_PERCENT = 95;

export type StoredJournalRecord = Record<string, unknown> & { id: string };

export type JournalWalOp =
  | { seq: number; op: "put"; entry: StoredJournalRecord; order?: number }
  | { seq: number; op: "delete"; id: string }
  | { seq: number; op: "replace"; entries: StoredJournalRecord[] }
  | { seq: number; op: "clear" };

export interface JournalWalState {
  version: 1;
  nextSeq: number;
  ops: JournalWalOp[];
}

export type WalReadResult =
  | { ok: true; state: JournalWalState }
  | { ok: false; rawText: string };

export type WalWriteResult =
  | { ok: true; maxSeq: number }
  | { ok: false; reason: "quota" | "unreadable" | "error"; rawText?: string };

export type JournalLoadResult =
  | {
      status: "ready";
      entries: JournalEntry[];
      quarantined: unknown[];
      migratedFromLegacy: boolean;
      replayedWalCount: number;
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

export interface JournalCommitChanges {
  upserts?: readonly JournalEntry[];
  deletes?: readonly (string | number)[];
  replaceAll?: readonly JournalEntry[];
  /** Optional array-order index lookup so IDB `getAll()` preserves exact journal ordering. */
  orderById?: ReadonlyMap<string, number>;
}

export interface JournalQuotaStatus {
  used: number;
  quota: number;
  percentUsed: number;
  level: "ok" | "warning" | "critical";
}

function isQuotaExceededError(err: unknown): boolean {
  return (
    err instanceof DOMException &&
    (err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED")
  );
}

/**
 * Converts a `JournalEntry` (including `Decimal` fields and Svelte proxies)
 * into a plain JSON-safe record matching the legacy `localStorage` format.
 */
export function toStoredJournalRecord(
  entry: JournalEntry,
  order?: number,
): StoredJournalRecord {
  const plain = JSON.parse(JSON.stringify(entry)) as Record<string, unknown>;
  const rawId = plain.id;
  const id =
    typeof rawId === "string" && rawId !== ""
      ? rawId
      : typeof rawId === "number" && Number.isFinite(rawId)
        ? String(rawId)
        : generateId();
  plain.id = id;
  if (typeof order === "number" && Number.isFinite(order)) {
    plain[INTERNAL_ORDER_FIELD] = order;
  } else {
    delete plain[INTERNAL_ORDER_FIELD];
  }
  return plain as StoredJournalRecord;
}

function stripInternalOrder(raw: Record<string, unknown>): {
  clean: StoredJournalRecord;
  order: number | undefined;
} {
  const orderVal = raw[INTERNAL_ORDER_FIELD];
  const order =
    typeof orderVal === "number" && Number.isFinite(orderVal) ? orderVal : undefined;
  if (!(INTERNAL_ORDER_FIELD in raw)) {
    return { clean: raw as StoredJournalRecord, order };
  }
  const copy = { ...raw };
  delete copy[INTERNAL_ORDER_FIELD];
  return { clean: copy as StoredJournalRecord, order };
}

function sortRawRecordsByOrder(rawRecords: unknown[]): Array<{
  clean: StoredJournalRecord;
  order: number;
}> {
  const decorated: Array<{ clean: StoredJournalRecord; order: number; tieIdx: number }> = [];
  for (let i = 0; i < rawRecords.length; i++) {
    const raw = rawRecords[i];
    if (!raw || typeof raw !== "object") continue;
    const { clean, order } = stripInternalOrder(raw as Record<string, unknown>);
    decorated.push({
      clean,
      order: order ?? Number.MAX_SAFE_INTEGER,
      tieIdx: i,
    });
  }
  decorated.sort((a, b) => (a.order !== b.order ? a.order - b.order : a.tieIdx - b.tieIdx));
  return decorated.map(({ clean, order }) => ({ clean, order }));
}

function isGridEntryRecord(rec: { gridId?: unknown; id?: unknown }): boolean {
  return typeof rec.gridId === "string" && rec.gridId !== "";
}

/**
 * Ensures unique string IDs across an array of normalized entries so
 * `keyPath: "id"` in IndexedDB never silently overwrites colliding legacy rows.
 */
function ensureUniqueIds(entries: JournalEntry[]): JournalEntry[] {
  const seen = new Set<string>();
  return entries.map((entry, idx) => {
    let id = entry.id !== undefined && entry.id !== null ? String(entry.id) : "";
    if (id === "") {
      id = generateId();
    }
    if (seen.has(id)) {
      let candidate = `${id}__dup_${idx}`;
      let suffix = 1;
      while (seen.has(candidate)) {
        candidate = `${id}__dup_${idx}_${suffix++}`;
      }
      id = candidate;
    }
    seen.add(id);
    if (entry.id === id) return entry;
    return { ...entry, id };
  });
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

function isValidWalOp(op: unknown): op is JournalWalOp {
  if (!op || typeof op !== "object") return false;
  const rec = op as Record<string, unknown>;
  if (typeof rec.seq !== "number" || !Number.isFinite(rec.seq)) return false;
  if (rec.op === "put") {
    return Boolean(
      rec.entry &&
        typeof rec.entry === "object" &&
        typeof (rec.entry as { id?: unknown }).id === "string",
    );
  }
  if (rec.op === "delete") {
    return typeof rec.id === "string" && rec.id !== "";
  }
  if (rec.op === "replace") {
    return Array.isArray(rec.entries);
  }
  if (rec.op === "clear") {
    return true;
  }
  return false;
}

export class JournalStorageService {
  private db: IDBDatabase | null = null;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly openTimeoutMs: number;
  /** Tracks order per ID in memory so incremental upserts keep insertion order even without `orderById`. */
  private knownOrderById = new Map<string, number>();
  private nextOrder = 0;

  constructor(options?: { openTimeoutMs?: number }) {
    this.openTimeoutMs = options?.openTimeoutMs ?? JOURNAL_DB_OPEN_TIMEOUT_MS;
  }

  private get hasIndexedDB(): boolean {
    return browser && typeof indexedDB !== "undefined";
  }

  private get hasLocalStorage(): boolean {
    return browser && typeof localStorage !== "undefined";
  }

  private resolveOrderForId(
    id: string,
    explicitOrderById?: ReadonlyMap<string, number>,
  ): number {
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
  }

  /**
   * Opens `CachyJournalDB` with blocked-timeout protection (`BUG-0521`) and
   * automatic retry reset on failure (`BUG-0782`).
   */
  private async getDB(): Promise<IDBDatabase> {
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
          const store = db.createObjectStore(STORE_ENTRIES, { keyPath: "id" });
          store.createIndex("by_date", "date", { unique: false });
          store.createIndex("by_exitDate", "exitDate", { unique: false });
          store.createIndex("by_tradeId", "tradeId", { unique: false });
          store.createIndex("by_venuePositionId", "venuePositionId", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        if (settled) {
          // Timed out already: close late connection so we don't leak or block resets.
          try {
            db.close();
          } catch {
            // ignore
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
   * Releases the cached IndexedDB connection so `indexedDB.deleteDatabase()`
   * in `appReset.ts` is not blocked (`BUG-0294`).
   */
  async close(): Promise<void> {
    const pending = this.dbPromise;
    this.dbPromise = null;
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // ignore
      }
      this.db = null;
      return;
    }
    if (pending) {
      try {
        const opened = await pending;
        opened.close();
      } catch {
        // ignore
      }
      this.db = null;
    }
  }

  // -- Synchronous WAL (localStorage["cachy_journal_wal_v1"]) --

  readWal(): WalReadResult {
    if (!this.hasLocalStorage) {
      return { ok: true, state: { version: 1, nextSeq: 1, ops: [] } };
    }
    let raw: string | null;
    try {
      raw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY);
    } catch {
      return { ok: true, state: { version: 1, nextSeq: 1, ops: [] } };
    }
    if (raw === null || raw === "") {
      return { ok: true, state: { version: 1, nextSeq: 1, ops: [] } };
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        !parsed ||
        typeof parsed !== "object" ||
        (parsed as { version?: unknown }).version !== 1 ||
        typeof (parsed as { nextSeq?: unknown }).nextSeq !== "number" ||
        !Array.isArray((parsed as { ops?: unknown }).ops) ||
        !(parsed as { ops: unknown[] }).ops.every(isValidWalOp)
      ) {
        return { ok: false, rawText: raw };
      }
      return { ok: true, state: parsed as JournalWalState };
    } catch {
      return { ok: false, rawText: raw };
    }
  }

  /**
   * Synchronously appends operations to the WAL and confirms they reached
   * `localStorage`. Compacts superseded ops so the WAL stays small.
   */
  appendWalOpsSync(changes: JournalCommitChanges): WalWriteResult {
    if (!this.hasLocalStorage) {
      return { ok: false, reason: "error" };
    }
    const current = this.readWal();
    if (!current.ok) {
      return { ok: false, reason: "unreadable", rawText: current.rawText };
    }

    let nextSeq = current.state.nextSeq;
    let ops: JournalWalOp[];

    if (changes.replaceAll !== undefined) {
      const unique = ensureUniqueIds([...changes.replaceAll]);
      this.knownOrderById.clear();
      this.nextOrder = unique.length;
      const stored = unique.map((entry, idx) => {
        const rec = toStoredJournalRecord(entry, idx);
        this.knownOrderById.set(rec.id, idx);
        return rec;
      });
      ops =
        stored.length === 0
          ? [{ seq: nextSeq++, op: "clear" }]
          : [{ seq: nextSeq++, op: "replace", entries: stored }];
    } else {
      const upsertMap = new Map<string, JournalWalOp>();
      let baseOps: JournalWalOp[] = [];
      for (const existing of current.state.ops) {
        if (existing.op === "clear" || existing.op === "replace") {
          upsertMap.clear();
          baseOps = [existing];
        } else if (existing.op === "put") {
          upsertMap.set(existing.entry.id, existing);
        } else if (existing.op === "delete") {
          upsertMap.set(existing.id, existing);
        }
      }

      if (changes.upserts) {
        for (const entry of changes.upserts) {
          const tempRecord = toStoredJournalRecord(entry);
          const order = this.resolveOrderForId(tempRecord.id, changes.orderById);
          const record = toStoredJournalRecord(entry, order);
          upsertMap.set(record.id, { seq: nextSeq++, op: "put", entry: record, order });
        }
      }
      if (changes.deletes) {
        for (const rawId of changes.deletes) {
          const id = String(rawId);
          this.knownOrderById.delete(id);
          upsertMap.set(id, { seq: nextSeq++, op: "delete", id });
        }
      }

      ops = [...baseOps, ...upsertMap.values()].sort((a, b) => a.seq - b.seq);
    }

    const maxSeq = nextSeq - 1;
    const nextState: JournalWalState = { version: 1, nextSeq, ops };
    const serialized = JSON.stringify(nextState);

    try {
      localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY, serialized);
      if (localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY) !== serialized) {
        return { ok: false, reason: "error" };
      }
      this.updateGridFillIdsForChanges(changes);
      return { ok: true, maxSeq };
    } catch (err) {
      return {
        ok: false,
        reason: isQuotaExceededError(err) ? "quota" : "error",
      };
    }
  }

  /**
   * Removes WAL entries already persisted to IndexedDB (`seq <= committedMaxSeq`).
   */
  pruneWalUpToSync(committedMaxSeq: number): void {
    if (!this.hasLocalStorage || committedMaxSeq <= 0) return;
    const current = this.readWal();
    if (!current.ok) return;

    const remaining = current.state.ops.filter((op) => op.seq > committedMaxSeq);
    try {
      if (remaining.length === 0) {
        localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY);
      } else {
        const nextState: JournalWalState = {
          version: 1,
          nextSeq: current.state.nextSeq,
          ops: remaining,
        };
        localStorage.setItem(
          CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY,
          JSON.stringify(nextState),
        );
      }
    } catch {
      // Best-effort prune; remaining entries are idempotent on replay.
    }
  }

  // -- Synchronous Grid-Fill ID Receipt (localStorage["cachy_journal_grid_ids_v1"]) --

  readGridFillIdsSync(): Set<string> | null {
    if (!this.hasLocalStorage) return new Set();
    try {
      const raw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY);
      if (raw === null || raw === "") return new Set();
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string")) {
        return null;
      }
      return new Set(parsed as string[]);
    } catch {
      return null;
    }
  }

  syncGridFillIdsFromEntries(entries: ReadonlyArray<{ id?: unknown; gridId?: unknown }>): void {
    if (!this.hasLocalStorage) return;
    const ids = new Set<string>();
    for (const entry of entries) {
      if (isGridEntryRecord(entry) && entry.id !== undefined && entry.id !== null) {
        ids.add(String(entry.id));
      }
    }
    this.writeGridFillIdsSync(ids);
  }

  private updateGridFillIdsForChanges(changes: JournalCommitChanges): void {
    if (!this.hasLocalStorage) return;
    if (changes.replaceAll !== undefined) {
      this.syncGridFillIdsFromEntries(changes.replaceAll);
      return;
    }
    const existing = this.readGridFillIdsSync();
    if (existing === null) return;
    let changed = false;
    if (changes.upserts) {
      for (const entry of changes.upserts) {
        const id = String(entry.id);
        if (isGridEntryRecord(entry)) {
          if (!existing.has(id)) {
            existing.add(id);
            changed = true;
          }
        } else if (existing.delete(id)) {
          changed = true;
        }
      }
    }
    if (changes.deletes) {
      for (const rawId of changes.deletes) {
        if (existing.delete(String(rawId))) {
          changed = true;
        }
      }
    }
    if (changed) {
      this.writeGridFillIdsSync(existing);
    }
  }

  private writeGridFillIdsSync(ids: ReadonlySet<string>): void {
    if (!this.hasLocalStorage) return;
    try {
      if (ids.size === 0) {
        localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY);
      } else {
        localStorage.setItem(
          CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY,
          JSON.stringify([...ids].sort()),
        );
      }
    } catch {
      // Non-fatal: grid-id receipt is an optimization; IDB/WAL remain authoritative.
    }
  }

  // -- Migration, Load & Incremental Commit --

  async loadAll(): Promise<JournalLoadResult> {
    // 1. Fail-closed if WAL itself is corrupt (ADR-0032).
    const walCheck = this.readWal();
    if (!walCheck.ok) {
      return { status: "unreadable", rawText: walCheck.rawText, source: "wal" };
    }

    // 2. Check legacy localStorage["tradeJournal"] before opening/mutating IDB.
    let legacyParsed: unknown[] | null = null;
    if (this.hasLocalStorage) {
      let legacyRaw: string | null;
      try {
        legacyRaw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
      } catch {
        legacyRaw = null;
      }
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

    try {
      const db = await this.getDB();

      // 3. Read migration metadata.
      const metaTx = db.transaction(STORE_META, "readonly");
      const metaStore = metaTx.objectStore(STORE_META);
      const [migratedMeta, quarantineMeta] = await Promise.all([
        idbRequestPromise<{ key: string; value?: boolean } | undefined>(
          metaStore.get(META_MIGRATED_KEY),
        ),
        idbRequestPromise<{ key: string; value?: unknown[] } | undefined>(
          metaStore.get(META_QUARANTINE_KEY),
        ),
      ]);
      await idbTxDone(metaTx);

      const alreadyMigrated = migratedMeta?.value === true;
      let quarantined: unknown[] = Array.isArray(quarantineMeta?.value)
        ? [...quarantineMeta.value]
        : [];
      let migratedFromLegacy = false;

      // 4. Atomic one-time migration from legacy localStorage.
      if (legacyParsed !== null && !alreadyMigrated) {
        const normalized: JournalEntry[] = [];
        const newQuarantined: unknown[] = [];

        for (const raw of legacyParsed) {
          try {
            normalized.push(normalizeJournalEntry(raw));
          } catch {
            newQuarantined.push(raw);
          }
        }

        const uniqueEntries = ensureUniqueIds(normalized);
        const records = uniqueEntries.map((entry, idx) =>
          toStoredJournalRecord(entry, idx),
        );
        quarantined = [...quarantined, ...newQuarantined];

        const migTx = db.transaction([STORE_ENTRIES, STORE_META], "readwrite");
        const entryStore = migTx.objectStore(STORE_ENTRIES);
        const mStore = migTx.objectStore(STORE_META);

        entryStore.clear();
        for (const rec of records) {
          entryStore.put(rec);
        }
        mStore.put({
          key: META_MIGRATED_KEY,
          value: true,
          migratedAt: new Date().toISOString(),
        });
        if (quarantined.length > 0) {
          mStore.put({ key: META_QUARANTINE_KEY, value: quarantined });
        }
        await idbTxDone(migTx);

        // Verify persisted count before removing legacy localStorage key.
        const verifyTx = db.transaction(STORE_ENTRIES, "readonly");
        const count = await idbRequestPromise<number>(verifyTx.objectStore(STORE_ENTRIES).count());
        await idbTxDone(verifyTx);
        if (count < records.length) {
          throw new Error(
            `Journal migration verification failed: expected ${records.length}, got ${count}`,
          );
        }

        if (this.hasLocalStorage) {
          localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
        }
        migratedFromLegacy = true;
      } else if (legacyParsed !== null && alreadyMigrated && this.hasLocalStorage) {
        // Crash recovery: migration committed in IDB previously, cleanup was interrupted.
        localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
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
      }

      // 6. Replay any uncommitted WAL entries idempotently and flush to IDB.
      const replayedWalCount = walCheck.state.ops.length;
      if (replayedWalCount > 0) {
        const walMaxSeq = walCheck.state.ops[walCheck.state.ops.length - 1].seq;
        const quarantineCountBefore = quarantined.length;
        const replayTx = db.transaction([STORE_ENTRIES, STORE_META], "readwrite");
        const replayStore = replayTx.objectStore(STORE_ENTRIES);
        const replayMeta = replayTx.objectStore(STORE_META);

        for (const op of walCheck.state.ops) {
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
              const { clean, order } = stripInternalOrder(op.entries[idx]);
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
                quarantined.push(clean);
              }
            }
          } else if (op.op === "put") {
            const { clean, order: embeddedOrder } = stripInternalOrder(op.entry);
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
              quarantined.push(clean);
            }
          } else if (op.op === "delete") {
            entriesMap.delete(op.id);
            this.knownOrderById.delete(op.id);
            replayStore.delete(op.id);
          }
        }

        replayMeta.put({ key: META_MIGRATED_KEY, value: true });
        if (quarantined.length > quarantineCountBefore) {
          replayMeta.put({ key: META_QUARANTINE_KEY, value: quarantined });
        }

        await idbTxDone(replayTx);
        this.pruneWalUpToSync(walMaxSeq);
      }

      const entries = [...entriesMap.values()].sort((a, b) => {
        const oa = this.knownOrderById.get(String(a.id)) ?? 0;
        const ob = this.knownOrderById.get(String(b.id)) ?? 0;
        return oa - ob;
      });
      this.syncGridFillIdsFromEntries(entries);

      return {
        status: "ready",
        entries,
        quarantined,
        migratedFromLegacy,
        replayedWalCount,
      };
    } catch (error) {
      return { status: "error", error };
    }
  }

  /**
   * Commits incremental changes (or a full replacement) to `CachyJournalDB`
   * in one atomic transaction, then prunes the WAL up to `committedWalSeq`.
   */
  async commitChanges(
    changes: JournalCommitChanges,
    committedWalSeq?: number,
  ): Promise<void> {
    const db = await this.getDB();
    const tx = db.transaction([STORE_ENTRIES, STORE_META], "readwrite");
    const entryStore = tx.objectStore(STORE_ENTRIES);
    const metaStore = tx.objectStore(STORE_META);

    if (changes.replaceAll !== undefined) {
      entryStore.clear();
      const unique = ensureUniqueIds([...changes.replaceAll]);
      this.knownOrderById.clear();
      this.nextOrder = unique.length;
      for (let idx = 0; idx < unique.length; idx++) {
        const rec = toStoredJournalRecord(unique[idx], idx);
        this.knownOrderById.set(rec.id, idx);
        entryStore.put(rec);
      }
      metaStore.put({ key: META_MIGRATED_KEY, value: true });
    } else {
      if (changes.deletes) {
        for (const rawId of changes.deletes) {
          const id = String(rawId);
          this.knownOrderById.delete(id);
          entryStore.delete(id);
        }
      }
      if (changes.upserts) {
        for (const entry of changes.upserts) {
          const tempRec = toStoredJournalRecord(entry);
          const order = this.resolveOrderForId(tempRec.id, changes.orderById);
          entryStore.put(toStoredJournalRecord(entry, order));
        }
      }
      metaStore.put({ key: META_MIGRATED_KEY, value: true });
    }

    await idbTxDone(tx);
    this.updateGridFillIdsForChanges(changes);

    if (committedWalSeq !== undefined) {
      this.pruneWalUpToSync(committedWalSeq);
    }
  }

  /**
   * Returns all plain serialized records from `CachyJournalDB` in exact array
   * order with internal `_order` stripped (used by backup/export services in PR 3).
   */
  async exportAllRecords(): Promise<StoredJournalRecord[]> {
    const db = await this.getDB();
    const tx = db.transaction(STORE_ENTRIES, "readonly");
    const rawRecords = await idbRequestPromise<unknown[]>(
      tx.objectStore(STORE_ENTRIES).getAll(),
    );
    await idbTxDone(tx);
    return sortRawRecordsByOrder(rawRecords).map(({ clean }) => clean);
  }

  /**
   * Clears all journal entries, WAL, and grid-ID receipts while marking
   * migration complete so an empty journal does not re-trigger migration.
   */
  async clearAll(): Promise<void> {
    this.knownOrderById.clear();
    this.nextOrder = 0;
    if (this.hasLocalStorage) {
      localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
      localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY);
      localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY);
    }
    if (!this.hasIndexedDB) return;
    const db = await this.getDB();
    const tx = db.transaction([STORE_ENTRIES, STORE_META], "readwrite");
    tx.objectStore(STORE_ENTRIES).clear();
    tx.objectStore(STORE_META).delete(META_QUARANTINE_KEY);
    tx.objectStore(STORE_META).put({ key: META_MIGRATED_KEY, value: true });
    await idbTxDone(tx);
  }

  /**
   * Checks storage quota via `StorageHelper.getStats()` (`navigator.storage.estimate()`).
   */
  async getQuotaStatus(): Promise<JournalQuotaStatus> {
    const stats = await StorageHelper.getStats();
    const level: JournalQuotaStatus["level"] =
      stats.percentUsed >= JOURNAL_QUOTA_CRITICAL_PERCENT
        ? "critical"
        : stats.percentUsed >= JOURNAL_QUOTA_WARNING_PERCENT
          ? "warning"
          : "ok";
    return {
      used: stats.used,
      quota: stats.quota,
      percentUsed: stats.percentUsed,
      level,
    };
  }
}

export const journalStorageService = new JournalStorageService();
