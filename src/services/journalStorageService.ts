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
 * - `cachy_journal_wal_v1` in `localStorage` provides bounded synchronous
 *   durability for `pagehide`/`beforeunload` and live-grid fill settlement (`BUG-0885`).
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
const META_MIGRATION_FINGERPRINT_KEY = "migratedLegacyFingerprint";
const META_QUARANTINE_KEY = "quarantinedEntries";
const INTERNAL_ORDER_FIELD = "_order";
const NORMALIZE_CHUNK_SIZE = 500;
const WAL_CAS_MAX_RETRIES = 3;

export const JOURNAL_DB_OPEN_TIMEOUT_MS = 5000;
export const JOURNAL_WAL_MAX_OPS = 500;
export const JOURNAL_WAL_MAX_BYTES = 1_500_000;
export const JOURNAL_QUOTA_WARNING_PERCENT = 80;
export const JOURNAL_QUOTA_CRITICAL_PERCENT = 95;

export type StoredJournalRecord = Record<string, unknown> & { id: string };

export type JournalWalOp =
  | { seq: number; opId?: string; op: "put"; entry: StoredJournalRecord; order?: number }
  | { seq: number; opId?: string; op: "delete"; id: string }
  | { seq: number; opId?: string; op: "replace"; entries: StoredJournalRecord[] }
  | { seq: number; opId?: string; op: "clear" };

export interface JournalWalState {
  version: 1;
  nextSeq: number;
  ops: JournalWalOp[];
}

export type WalReadResult =
  | { ok: true; state: JournalWalState }
  | { ok: false; reason: "corrupt"; rawText: string }
  | { ok: false; reason: "error"; error: unknown };

export type WalWriteResult =
  | { ok: true; maxSeq: number; opIds: string[] }
  | { ok: false; reason: "quota" | "oversize" | "unreadable" | "error"; rawText?: string };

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
  orderById?: ReadonlyMap<string, number>;
}

export interface JournalQuotaStatus {
  used: number;
  quota: number;
  percentUsed: number;
  level: "ok" | "warning" | "critical";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED";
}

function computeLegacyFingerprint(rawText: string, count: number): string {
  let hash = 2166136261;
  for (let i = 0; i < rawText.length; i++) {
    hash ^= rawText.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${count}:${rawText.length}:${hash >>> 0}`;
}

function extractValidId(entry: { id?: unknown }): string | null {
  const rawId = entry.id;
  if (typeof rawId === "string" && rawId !== "") return rawId;
  if (typeof rawId === "number" && Number.isFinite(rawId)) return String(rawId);
  return null;
}

export function toStoredJournalRecord(
  entry: JournalEntry,
  order?: number,
): StoredJournalRecord {
  const plain = JSON.parse(JSON.stringify(entry)) as Record<string, unknown>;
  const id = extractValidId(plain);
  if (id === null) {
    throw new Error("Journal entry is missing a valid id");
  }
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

function isGridEntryRecord(rec: {
  botId?: unknown;
  ruleId?: unknown;
  gridId?: unknown;
}): boolean {
  return (
    (typeof rec.botId === "string" && rec.botId !== "") ||
    (typeof rec.ruleId === "string" && rec.ruleId !== "") ||
    (typeof rec.gridId === "string" && rec.gridId !== "")
  );
}

function ensureUniqueIds(entries: JournalEntry[]): JournalEntry[] {
  const seen = new Set<string>();
  return entries.map((entry, idx) => {
    let id = extractValidId(entry) ?? generateId();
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

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function isValidWalOp(op: unknown): op is JournalWalOp {
  if (!isPlainObject(op)) return false;
  if (typeof op.seq !== "number" || !Number.isSafeInteger(op.seq) || op.seq < 1) {
    return false;
  }
  if (op.opId !== undefined && (typeof op.opId !== "string" || op.opId === "")) {
    return false;
  }
  if (op.op === "put") {
    return (
      isPlainObject(op.entry) &&
      typeof op.entry.id === "string" &&
      op.entry.id !== ""
    );
  }
  if (op.op === "delete") {
    return typeof op.id === "string" && op.id !== "";
  }
  if (op.op === "replace") {
    return Array.isArray(op.entries) && op.entries.every(isPlainObject);
  }
  return op.op === "clear";
}

function areWalOpsOrdered(ops: readonly JournalWalOp[]): boolean {
  let prevSeq = 0;
  for (const op of ops) {
    if (op.seq <= prevSeq) return false;
    prevSeq = op.seq;
  }
  return true;
}

export class JournalStorageService {
  private db: IDBDatabase | null = null;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private commitQueue: Promise<void> = Promise.resolve();
  private readonly openTimeoutMs: number;
  private readonly tabId = generateId();
  private knownOrderById = new Map<string, number>();
  private nextOrder = 0;
  private persistRequested = false;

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

  private get hasLocalStorage(): boolean {
    try {
      return browser && typeof localStorage !== "undefined";
    } catch {
      return false;
    }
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
          db.createObjectStore(STORE_ENTRIES, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        if (settled) {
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

  // -- Synchronous WAL (localStorage["cachy_journal_wal_v1"]) --

  readWal(): WalReadResult {
    if (!this.hasLocalStorage) {
      return { ok: true, state: { version: 1, nextSeq: 1, ops: [] } };
    }
    let raw: string | null;
    try {
      raw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY);
    } catch (error) {
      return { ok: false, reason: "error", error };
    }
    if (raw === null || raw === "") {
      return { ok: true, state: { version: 1, nextSeq: 1, ops: [] } };
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        !isPlainObject(parsed) ||
        parsed.version !== 1 ||
        typeof parsed.nextSeq !== "number" ||
        !Number.isSafeInteger(parsed.nextSeq) ||
        parsed.nextSeq < 1 ||
        !Array.isArray(parsed.ops) ||
        !parsed.ops.every(isValidWalOp) ||
        !areWalOpsOrdered(parsed.ops)
      ) {
        return { ok: false, reason: "corrupt", rawText: raw };
      }
      return { ok: true, state: parsed as unknown as JournalWalState };
    } catch {
      return { ok: false, reason: "corrupt", rawText: raw };
    }
  }

  /**
   * Synchronously appends bounded operations to the WAL using a CAS read-back
   * retry loop so sibling tabs do not silently overwrite each other's writes.
   */
  appendWalOpsSync(changes: JournalCommitChanges): WalWriteResult {
    try {
      if (!this.hasLocalStorage) {
        return { ok: false, reason: "error" };
      }
      if (changes.replaceAll !== undefined) {
        if (changes.replaceAll.length > JOURNAL_WAL_MAX_OPS) {
          return { ok: false, reason: "oversize" };
        }
      } else {
        const opCount =
          (changes.upserts?.length ?? 0) + (changes.deletes?.length ?? 0);
        if (opCount > JOURNAL_WAL_MAX_OPS) {
          return { ok: false, reason: "oversize" };
        }
      }

      for (let attempt = 0; attempt < WAL_CAS_MAX_RETRIES; attempt++) {
        const beforeRaw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY);
        const current = this.readWal();
        if (!current.ok) {
          return current.reason === "corrupt"
            ? { ok: false, reason: "unreadable", rawText: current.rawText }
            : { ok: false, reason: "error" };
        }

        let nextSeq = current.state.nextSeq;
        let ops: JournalWalOp[];
        const writtenOpIds: string[] = [];

        if (changes.replaceAll !== undefined) {
          const unique = ensureUniqueIds([...changes.replaceAll]);
          this.knownOrderById.clear();
          this.nextOrder = unique.length;
          const stored = unique.map((entry, idx) => {
            const rec = toStoredJournalRecord(entry, idx);
            this.knownOrderById.set(rec.id, idx);
            return rec;
          });
          const seq = nextSeq++;
          const opId = `${this.tabId}:${seq}`;
          writtenOpIds.push(opId);
          ops =
            stored.length === 0
              ? [{ seq, opId, op: "clear" }]
              : [{ seq, opId, op: "replace", entries: stored }];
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
              const id = extractValidId(entry);
              if (id === null) {
                return { ok: false, reason: "error" };
              }
              const order = this.resolveOrderForId(id, changes.orderById);
              const record = toStoredJournalRecord(entry, order);
              const seq = nextSeq++;
              const opId = `${this.tabId}:${seq}`;
              writtenOpIds.push(opId);
              upsertMap.set(record.id, { seq, opId, op: "put", entry: record, order });
            }
          }
          if (changes.deletes) {
            for (const rawId of changes.deletes) {
              const id = String(rawId);
              if (id === "") return { ok: false, reason: "error" };
              this.knownOrderById.delete(id);
              const seq = nextSeq++;
              const opId = `${this.tabId}:${seq}`;
              writtenOpIds.push(opId);
              upsertMap.set(id, { seq, opId, op: "delete", id });
            }
          }

          ops = [...baseOps, ...upsertMap.values()].sort((a, b) => a.seq - b.seq);
        }

        if (ops.length > JOURNAL_WAL_MAX_OPS) {
          return { ok: false, reason: "oversize" };
        }

        const maxSeq = nextSeq - 1;
        const nextState: JournalWalState = { version: 1, nextSeq, ops };
        const serialized = JSON.stringify(nextState);
        if (serialized.length > JOURNAL_WAL_MAX_BYTES) {
          return { ok: false, reason: "oversize" };
        }

        if (localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY) !== beforeRaw) {
          continue;
        }
        localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY, serialized);
        if (localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY) === serialized) {
          this.updateGridFillIdsForChanges(changes);
          return { ok: true, maxSeq, opIds: writtenOpIds };
        }
      }

      return { ok: false, reason: "error" };
    } catch (err) {
      return {
        ok: false,
        reason: isQuotaExceededError(err) ? "quota" : "error",
      };
    }
  }

  /**
   * Prunes committed operations from the WAL by exact `opId` set (preferred)
   * or sequence watermark, keeping `nextSeq` monotonic (never deletes the key).
   */
  pruneWalOpsSync(committedOpIds: ReadonlySet<string>): void {
    if (!this.hasLocalStorage || committedOpIds.size === 0) return;
    const current = this.readWal();
    if (!current.ok) return;

    const remaining = current.state.ops.filter(
      (op) => !op.opId || !committedOpIds.has(op.opId),
    );
    this.writePrunedWal(current.state.nextSeq, remaining);
  }

  pruneWalUpToSync(committedMaxSeq: number): void {
    if (!this.hasLocalStorage || committedMaxSeq <= 0) return;
    const current = this.readWal();
    if (!current.ok) return;

    const remaining = current.state.ops.filter((op) => op.seq > committedMaxSeq);
    this.writePrunedWal(current.state.nextSeq, remaining);
  }

  private writePrunedWal(nextSeq: number, remaining: JournalWalOp[]): void {
    try {
      const nextState: JournalWalState = {
        version: 1,
        nextSeq,
        ops: remaining,
      };
      localStorage.setItem(
        CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY,
        JSON.stringify(nextState),
      );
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

  syncGridFillIdsFromEntries(
    entries: ReadonlyArray<{ id?: unknown; botId?: unknown; ruleId?: unknown; gridId?: unknown }>,
  ): void {
    if (!this.hasLocalStorage) return;
    const ids = new Set<string>();
    for (const entry of entries) {
      const id = extractValidId(entry);
      if (id !== null && isGridEntryRecord(entry)) {
        ids.add(id);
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
        const id = extractValidId(entry);
        if (id === null) continue;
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
    try {
      // 1. Fail-closed if WAL itself is corrupt or unreadable (ADR-0032).
      const walCheck = this.readWal();
      if (!walCheck.ok) {
        return walCheck.reason === "corrupt"
          ? { status: "unreadable", rawText: walCheck.rawText, source: "wal" }
          : { status: "error", error: walCheck.error };
      }

      // 2. Check legacy localStorage["tradeJournal"] before opening/mutating IDB.
      let legacyRaw: string | null = null;
      let legacyParsed: unknown[] | null = null;
      if (this.hasLocalStorage) {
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

      // 3. Read migration metadata.
      const metaTx = db.transaction(STORE_META, "readonly");
      const metaStore = metaTx.objectStore(STORE_META);
      const [migratedMeta, fingerprintMeta, quarantineMeta] = await Promise.all([
        idbRequestPromise<{ key: string; value?: boolean } | undefined>(
          metaStore.get(META_MIGRATED_KEY),
        ),
        idbRequestPromise<{ key: string; value?: string } | undefined>(
          metaStore.get(META_MIGRATION_FINGERPRINT_KEY),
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
      if (legacyParsed !== null && legacyRaw !== null && !alreadyMigrated) {
        const fingerprint = computeLegacyFingerprint(legacyRaw, legacyParsed.length);
        const normalized: JournalEntry[] = [];
        const newQuarantined: unknown[] = [];

        for (let i = 0; i < legacyParsed.length; i++) {
          const raw = legacyParsed[i];
          if (!isPlainObject(raw)) {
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
        if (quarantined.length > 0) {
          mStore.put({ key: META_QUARANTINE_KEY, value: quarantined });
        }
        await idbTxDone(migTx);

        // Verify persisted count BEFORE writing migration completion & fingerprint.
        const verifyTx = db.transaction(STORE_ENTRIES, "readonly");
        const count = await idbRequestPromise<number>(verifyTx.objectStore(STORE_ENTRIES).count());
        await idbTxDone(verifyTx);
        if (count < records.length) {
          throw new Error(
            `Journal migration verification failed: expected ${records.length}, got ${count}`,
          );
        }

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

        if (this.hasLocalStorage) {
          localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
        }
        migratedFromLegacy = true;
      } else if (
        legacyParsed !== null &&
        legacyRaw !== null &&
        alreadyMigrated &&
        this.hasLocalStorage
      ) {
        // Crash recovery: remove legacy key ONLY if its fingerprint matches the migrated one.
        const currentFingerprint = computeLegacyFingerprint(legacyRaw, legacyParsed.length);
        if (fingerprintMeta?.value === currentFingerprint) {
          localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
        }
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
        if ((idx + 1) % NORMALIZE_CHUNK_SIZE === 0) {
          await yieldToEventLoop();
        }
      }

      // 6. Replay any uncommitted WAL entries idempotently and flush to IDB.
      const replayedWalCount = walCheck.state.ops.length;
      if (replayedWalCount > 0) {
        const replayedOpIds = new Set<string>();
        let maxReplayedSeq = 0;
        const quarantineCountBefore = quarantined.length;
        const replayTx = db.transaction([STORE_ENTRIES, STORE_META], "readwrite");
        const replayStore = replayTx.objectStore(STORE_ENTRIES);
        const replayMeta = replayTx.objectStore(STORE_META);

        for (const op of walCheck.state.ops) {
          if (op.opId) replayedOpIds.add(op.opId);
          if (op.seq > maxReplayedSeq) maxReplayedSeq = op.seq;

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
              try {
                const { clean, order } = stripInternalOrder(rawEntry);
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
            try {
              const { clean, order: embeddedOrder } = stripInternalOrder(op.entry);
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

        if (quarantined.length > quarantineCountBefore) {
          replayMeta.put({ key: META_QUARANTINE_KEY, value: quarantined });
        }

        await idbTxDone(replayTx);
        if (replayedOpIds.size === walCheck.state.ops.length) {
          this.pruneWalOpsSync(replayedOpIds);
        } else {
          this.pruneWalUpToSync(maxReplayedSeq);
        }
      }

      const entries = [...entriesMap.values()];
      // Preserve readable receipt state; never clobber an unreadable receipt.
      if (this.readGridFillIdsSync() !== null) {
        this.syncGridFillIdsFromEntries(entries);
      }
      this.requestPersistentStorageOnce();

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
   * serially, preparing all records before opening the transaction.
   */
  commitChanges(
    changes: JournalCommitChanges,
    committedWal?: number | ReadonlySet<string>,
  ): Promise<void> {
    const task = this.commitQueue.then(() =>
      this.executeCommitChanges(changes, committedWal),
    );
    this.commitQueue = task.catch(() => {});
    return task;
  }

  private async executeCommitChanges(
    changes: JournalCommitChanges,
    committedWal?: number | ReadonlySet<string>,
  ): Promise<void> {
    // Prepare and serialize all records BEFORE opening an IDB transaction.
    let preparedReplace: StoredJournalRecord[] | null = null;
    const preparedUpserts: StoredJournalRecord[] = [];
    const preparedDeletes: string[] = [];

    if (changes.replaceAll !== undefined) {
      const unique = ensureUniqueIds([...changes.replaceAll]);
      this.knownOrderById.clear();
      this.nextOrder = unique.length;
      preparedReplace = unique.map((entry, idx) => {
        const rec = toStoredJournalRecord(entry, idx);
        this.knownOrderById.set(rec.id, idx);
        return rec;
      });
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
    const tx = db.transaction([STORE_ENTRIES], "readwrite");
    const entryStore = tx.objectStore(STORE_ENTRIES);

    try {
      if (preparedReplace !== null) {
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
    this.updateGridFillIdsForChanges(changes);

    if (typeof committedWal === "number") {
      this.pruneWalUpToSync(committedWal);
    } else if (committedWal instanceof Set) {
      this.pruneWalOpsSync(committedWal);
    }
  }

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
   * Clears all journal entries, WAL, and grid-ID receipts. Requires explicit
   * `confirmed: true` (`ADR-0032` save-then-confirm guard) and clears IDB first.
   */
  async clearAll(options: { confirmed: boolean }): Promise<void> {
    if (!options?.confirmed) {
      throw new Error("Journal clearAll requires explicit ADR-0032 confirmation");
    }
    this.knownOrderById.clear();
    this.nextOrder = 0;

    if (this.hasIndexedDB) {
      const db = await this.getDB();
      const tx = db.transaction([STORE_ENTRIES, STORE_META], "readwrite");
      tx.objectStore(STORE_ENTRIES).clear();
      tx.objectStore(STORE_META).delete(META_QUARANTINE_KEY);
      tx.objectStore(STORE_META).delete(META_MIGRATION_FINGERPRINT_KEY);
      tx.objectStore(STORE_META).put({ key: META_MIGRATED_KEY, value: true });
      await idbTxDone(tx);
    }

    if (this.hasLocalStorage) {
      localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY);
      localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY);
      localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY);
    }
  }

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
