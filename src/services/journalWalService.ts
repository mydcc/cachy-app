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
 * Synchronous Write-Ahead Log (`cachy_journal_wal_v1*`) and Grid-Fill ID
 * receipt (`cachy_journal_grid_ids_v1`) for `JournalStorageService` (ADR-0036).
 *
 * Uses per-tab WAL keys (`cachy_journal_wal_v1__<tabId>`) so concurrent tabs
 * never overwrite each other's synchronous writes (`BUG-0885`).
 */

import { browser } from "$app/env";
import { Decimal } from "decimal.js";
import { CONSTANTS } from "../lib/constants";
import type { JournalEntry } from "../stores/types";
import { generateId } from "../utils/utils";
import { INTERNAL_REV_FIELD } from "./journalConflict";

export const INTERNAL_ORDER_FIELD = "_order";
export const JOURNAL_WAL_MAX_OPS = 500;
/** 1 MB UTF-16 (~500k characters), safely within the ~5 MB localStorage origin cap. */
export const JOURNAL_WAL_MAX_BYTES = 1_000_000;
export const JOURNAL_GRID_RECEIPT_MAX_IDS = 1000;

export type StoredJournalRecord = Record<string, unknown> & { id: string };

/**
 * BUG-1081: `seen` is the revision the writing tab had read (`null`: not on the
 * device), `asOf` when it last read the journal. Absent before it has loaded.
 */
export type JournalWalOp =
  | { seq: number; opId: string; tabId?: string; op: "put"; entry: StoredJournalRecord; order?: number; seen?: string | null }
  | { seq: number; opId: string; tabId?: string; op: "delete"; id: string; seen?: string | null }
  // `known`: the ids the writer had seen on the device, to tell a deletion apart.
  | { seq: number; opId: string; tabId?: string; op: "replace"; entries: StoredJournalRecord[]; asOf?: number; known?: string[] }
  | { seq: number; opId: string; tabId?: string; op: "clear"; asOf?: number };

/** What this tab has read, for the WAL to carry. */
export interface JournalReadMarks {
  seenRev(id: string): string | null | undefined;
  asOf: number | undefined;
}

export interface JournalWalState {
  version: 1;
  nextSeq: number;
  ops: JournalWalOp[];
}

export interface TabWalEntry {
  storageKey: string;
  tabId: string;
  state: JournalWalState;
}

export type AllWalReadResult =
  | { ok: true; tabs: TabWalEntry[]; allOps: Array<JournalWalOp & { tabId: string; storageKey: string }> }
  | { ok: false; reason: "corrupt"; rawText: string; storageKey: string }
  | { ok: false; reason: "error"; error: unknown };

export type WalReadResult =
  | { ok: true; state: JournalWalState }
  | { ok: false; reason: "corrupt"; rawText: string }
  | { ok: false; reason: "error"; error: unknown };

export type WalWriteResult =
  | { ok: true; maxSeq: number; opIds: string[]; receiptCorrupt?: boolean }
  | { ok: false; reason: "quota" | "oversize" | "unreadable" | "reset" | "error"; rawText?: string };

export interface JournalCommitChanges {
  upserts?: readonly JournalEntry[];
  deletes?: readonly (string | number)[];
  replaceAll?: readonly JournalEntry[];
  orderById?: ReadonlyMap<string, number>;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED";
}

export function extractValidId(entry: { id?: unknown }): string | null {
  const rawId = entry.id;
  if (typeof rawId === "string" && rawId !== "") return rawId;
  if (typeof rawId === "number" && Number.isFinite(rawId)) return String(rawId);
  return null;
}

/**
 * Validates the minimum structural contract of a `JournalEntry` before
 * `normalizeJournalEntry()` runs so `{}` or partial objects cannot become
 * phantom `Closed` trades that permanently block `rmsService.assessDailyLoss()`.
 */
export function hasMinimumJournalShape(raw: unknown): raw is Record<string, unknown> {
  if (!isPlainObject(raw)) return false;
  if (extractValidId(raw) === null) return false;
  if (typeof raw.symbol !== "string" || raw.symbol.trim() === "") return false;
  if (typeof raw.date !== "string" || Number.isNaN(Date.parse(raw.date))) return false;
  return true;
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
  delete plain[INTERNAL_REV_FIELD];
  if (typeof order === "number" && Number.isFinite(order)) {
    plain[INTERNAL_ORDER_FIELD] = order;
  } else {
    delete plain[INTERNAL_ORDER_FIELD];
  }
  return plain as StoredJournalRecord;
}

export function stripInternalOrder(raw: Record<string, unknown>): {
  clean: StoredJournalRecord;
  order: number | undefined;
} {
  const orderVal = raw[INTERNAL_ORDER_FIELD];
  const order =
    typeof orderVal === "number" && Number.isFinite(orderVal) ? orderVal : undefined;
  if (!(INTERNAL_ORDER_FIELD in raw) && !(INTERNAL_REV_FIELD in raw)) {
    return { clean: raw as StoredJournalRecord, order };
  }
  const copy = { ...raw };
  delete copy[INTERNAL_ORDER_FIELD];
  delete copy[INTERNAL_REV_FIELD];
  return { clean: copy as StoredJournalRecord, order };
}

export function isGridEntryRecord(rec: {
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

/**
 * Ensures unique string IDs deterministically without colliding with existing
 * `id__dup_N` entries.
 */
export function ensureUniqueIds(entries: JournalEntry[]): JournalEntry[] {
  const reserved = new Set<string>();
  for (const entry of entries) {
    const id = extractValidId(entry);
    if (id !== null) reserved.add(id);
  }
  const seen = new Set<string>();
  return entries.map((entry, idx) => {
    let id = extractValidId(entry) ?? `legacy_missing_${idx}`;
    if (seen.has(id)) {
      let candidate = `${id}__dup_${idx}`;
      let suffix = 1;
      while (seen.has(candidate) || reserved.has(candidate)) {
        candidate = `${id}__dup_${idx}_${suffix++}`;
      }
      id = candidate;
    }
    seen.add(id);
    reserved.add(id);
    if (entry.id === id) return entry;
    return { ...entry, id };
  });
}

function isValidWalOp(op: unknown): op is JournalWalOp {
  if (!isPlainObject(op)) return false;
  if (typeof op.seq !== "number" || !Number.isSafeInteger(op.seq) || op.seq < 1) {
    return false;
  }
  if (op.opId !== undefined && (typeof op.opId !== "string" || op.opId === "")) {
    return false;
  }
  if (op.order !== undefined && (typeof op.order !== "number" || !Number.isFinite(op.order))) {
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

function validateWalState(raw: string): WalReadResult {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !isPlainObject(parsed) ||
      parsed.version !== 1 ||
      typeof parsed.nextSeq !== "number" ||
      !Number.isSafeInteger(parsed.nextSeq) ||
      parsed.nextSeq < 1 ||
      !Array.isArray(parsed.ops) ||
      !parsed.ops.every(isValidWalOp)
    ) {
      return { ok: false, reason: "corrupt", rawText: raw };
    }
    let prevSeq = 0;
    for (const op of parsed.ops) {
      if (op.seq <= prevSeq || op.seq >= parsed.nextSeq) {
        return { ok: false, reason: "corrupt", rawText: raw };
      }
      prevSeq = op.seq;
    }
    return { ok: true, state: parsed as unknown as JournalWalState };
  } catch {
    return { ok: false, reason: "corrupt", rawText: raw };
  }
}

export function hasMixedCommitShapes(changes: JournalCommitChanges): boolean {
  return (
    changes.replaceAll !== undefined &&
    ((changes.upserts?.length ?? 0) > 0 || (changes.deletes?.length ?? 0) > 0)
  );
}

export function hasLocalStorageSafe(): boolean {
  try {
    return browser && typeof localStorage !== "undefined";
  } catch {
    return false;
  }
}

export function listAllWalKeys(): string[] {
  if (!hasLocalStorageSafe()) return [];
  const prefix = `${CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY}__`;
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key === CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY || (key && key.startsWith(prefix))) {
      keys.push(key);
    }
  }
  keys.sort();
  return keys;
}

export function tabIdFromWalKey(key: string): string {
  const prefix = `${CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY}__`;
  return key.startsWith(prefix) ? key.slice(prefix.length) : "shared";
}

export function measureLocalStorageBytes(): number {
  if (!hasLocalStorageSafe()) return 0;
  try {
    let chars = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      const v = localStorage.getItem(k);
      chars += k.length + (v ? v.length : 0);
    }
    return chars * 2;
  } catch {
    return 0;
  }
}

export class JournalWalHelper {
  readonly tabId = generateId();
  readonly tabWalKey = `${CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY}__${this.tabId}`;

  readWalForKey(storageKey: string): WalReadResult {
    if (!hasLocalStorageSafe()) {
      return { ok: true, state: { version: 1, nextSeq: 1, ops: [] } };
    }
    let raw: string | null;
    try {
      raw = localStorage.getItem(storageKey);
    } catch (error) {
      return { ok: false, reason: "error", error };
    }
    if (raw === null || raw === "") {
      return { ok: true, state: { version: 1, nextSeq: 1, ops: [] } };
    }
    return validateWalState(raw);
  }

  readAllWals(): AllWalReadResult {
    if (!hasLocalStorageSafe()) {
      return { ok: true, tabs: [], allOps: [] };
    }
    try {
      const keys = listAllWalKeys();
      const tabs: TabWalEntry[] = [];
      const allOps: Array<JournalWalOp & { tabId: string; storageKey: string }> = [];
      for (const key of keys) {
        const res = this.readWalForKey(key);
        if (!res.ok) {
          return res.reason === "corrupt"
            ? { ok: false, reason: "corrupt", rawText: res.rawText, storageKey: key }
            : { ok: false, reason: "error", error: res.error };
        }
        const tabId = tabIdFromWalKey(key);
        tabs.push({ storageKey: key, tabId, state: res.state });
        for (const op of res.state.ops) {
          allOps.push({
            ...op,
            opId: op.opId ?? `${tabId}:${op.seq}`,
            tabId: op.tabId ?? tabId,
            storageKey: key,
          });
        }
      }
      return { ok: true, tabs, allOps };
    } catch (error) {
      return { ok: false, reason: "error", error };
    }
  }

  appendWalOpsSync(
    changes: JournalCommitChanges,
    resolveOrder: (id: string, explicit?: ReadonlyMap<string, number>) => number,
    resetOrderTracking: (entries: JournalEntry[]) => StoredJournalRecord[],
    deleteOrderTracking: (id: string) => void,
    isResetting: boolean,
    marks?: JournalReadMarks,
  ): WalWriteResult {
    try {
      if (isResetting) return { ok: false, reason: "reset" };
      if (!hasLocalStorageSafe()) return { ok: false, reason: "error" };
      if (hasMixedCommitShapes(changes)) return { ok: false, reason: "error" };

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

      // Check all existing WAL keys for corruption before writing (ADR-0032).
      const allCheck = this.readAllWals();
      if (!allCheck.ok) {
        return allCheck.reason === "corrupt"
          ? { ok: false, reason: "unreadable", rawText: allCheck.rawText }
          : { ok: false, reason: "error" };
      }

      const current = this.readWalForKey(this.tabWalKey);
      if (!current.ok) {
        return current.reason === "corrupt"
          ? { ok: false, reason: "unreadable", rawText: current.rawText }
          : { ok: false, reason: "error" };
      }

      let nextSeq = current.state.nextSeq;
      let ops: JournalWalOp[];
      const writtenOpIds: string[] = [];
      let maxWrittenSeq = 0;

      if (changes.replaceAll !== undefined) {
        for (const entry of changes.replaceAll) {
          if (extractValidId(entry) === null) return { ok: false, reason: "error" };
        }
        const stored = resetOrderTracking([...changes.replaceAll]);
        const seq = nextSeq++;
        maxWrittenSeq = seq;
        const opId = `${this.tabId}:${seq}`;
        writtenOpIds.push(opId);
        ops =
          stored.length === 0
            ? [{ seq, opId, tabId: this.tabId, op: "clear", asOf: marks?.asOf }]
            : [
                {
                  seq,
                  opId,
                  tabId: this.tabId,
                  op: "replace",
                  entries: stored,
                  asOf: marks?.asOf,
                  known: stored.map((record) => record.id).filter((id) => marks?.seenRev(id) != null),
                },
              ];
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
            if (id === null) return { ok: false, reason: "error" };
            const order = resolveOrder(id, changes.orderById);
            const record = toStoredJournalRecord(entry, order);
            const seq = nextSeq++;
            maxWrittenSeq = seq;
            const opId = `${this.tabId}:${seq}`;
            writtenOpIds.push(opId);
            upsertMap.set(record.id, {
              seq,
              opId,
              tabId: this.tabId,
              op: "put",
              entry: record,
              order,
              seen: marks?.seenRev(record.id),
            });
          }
        }
        if (changes.deletes) {
          for (const rawId of changes.deletes) {
            const id = String(rawId);
            if (id === "") return { ok: false, reason: "error" };
            deleteOrderTracking(id);
            const seq = nextSeq++;
            maxWrittenSeq = seq;
            const opId = `${this.tabId}:${seq}`;
            writtenOpIds.push(opId);
            upsertMap.set(id, { seq, opId, tabId: this.tabId, op: "delete", id, seen: marks?.seenRev(id) });
          }
        }

        ops = [...baseOps, ...upsertMap.values()].sort((a, b) => a.seq - b.seq);
      }

      if (ops.length > JOURNAL_WAL_MAX_OPS) {
        return { ok: false, reason: "oversize" };
      }

      const nextState: JournalWalState = { version: 1, nextSeq, ops };
      const serialized = JSON.stringify(nextState);
      if (serialized.length * 2 > JOURNAL_WAL_MAX_BYTES) {
        return { ok: false, reason: "oversize" };
      }

      localStorage.setItem(this.tabWalKey, serialized);
      if (localStorage.getItem(this.tabWalKey) !== serialized) {
        return { ok: false, reason: "error" };
      }
      const receiptOk = this.updateGridFillIdsForChanges(changes);
      return {
        ok: true,
        maxSeq: maxWrittenSeq,
        opIds: writtenOpIds,
        ...(receiptOk ? {} : { receiptCorrupt: true }),
      };
    } catch (err) {
      return {
        ok: false,
        reason: isQuotaExceededError(err) ? "quota" : "error",
      };
    }
  }

  pruneWalOpsSync(committedOpIds: ReadonlySet<string>): void {
    if (!hasLocalStorageSafe() || committedOpIds.size === 0) return;
    for (const key of listAllWalKeys()) {
      const current = this.readWalForKey(key);
      if (!current.ok) continue;
      const tabId = tabIdFromWalKey(key);
      const remaining = current.state.ops.filter((op) => {
        const effectiveOpId = op.opId ?? `${tabId}:${op.seq}`;
        return !committedOpIds.has(effectiveOpId);
      });
      if (remaining.length === current.state.ops.length) {
        continue; // No-op: skip write completely.
      }
      try {
        const nextState: JournalWalState = {
          version: 1,
          nextSeq: current.state.nextSeq,
          ops: remaining,
        };
        localStorage.setItem(key, JSON.stringify(nextState));
      } catch {
        // Best-effort prune; lastFlushedSeq protects against re-applying committed ops.
      }
    }
  }

  // -- Synchronous Grid-Fill ID Receipt (localStorage["cachy_journal_grid_ids_v1"]) --

  private readGridFillIdListSync(): string[] | null {
    if (!hasLocalStorageSafe()) return [];
    try {
      const raw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY);
      if (raw === null || raw === "") return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string")) {
        return null;
      }
      return parsed as string[];
    } catch {
      return null;
    }
  }

  readGridFillIdsSync(): Set<string> | null {
    const list = this.readGridFillIdListSync();
    return list === null ? null : new Set(list);
  }

  private pruneOrderedGridFillIds(
    ordered: Set<string>,
    maxIds = JOURNAL_GRID_RECEIPT_MAX_IDS,
  ): void {
    if (ordered.size <= maxIds) return;
    const protectedIds = readPendingGridFillIdsFromStorage();
    let nonProtectedCount = 0;
    for (const id of ordered) {
      if (!protectedIds.has(id)) nonProtectedCount++;
    }
    if (nonProtectedCount <= maxIds) return;
    for (const id of [...ordered]) {
      if (nonProtectedCount <= maxIds) break;
      if (protectedIds.has(id)) continue;
      ordered.delete(id);
      nonProtectedCount--;
    }
  }

  syncGridFillIdsFromEntries(
    entries: ReadonlyArray<{
      id?: unknown;
      botId?: unknown;
      ruleId?: unknown;
      gridId?: unknown;
      date?: unknown;
      exitDate?: unknown;
    }>,
    options?: { force?: boolean },
  ): boolean {
    if (!hasLocalStorageSafe()) return true;
    const existing = this.readGridFillIdsSync();
    if (existing === null && !options?.force) {
      return false;
    }
    const byId = new Map<string, { id: string; ts: number; idx: number }>();
    for (let idx = 0; idx < entries.length; idx++) {
      const entry = entries[idx];
      const id = extractValidId(entry);
      if (id !== null && isGridEntryRecord(entry)) {
        byId.set(id, { id, ts: parseReceiptRecencyMs(entry), idx });
      }
    }
    const sorted = [...byId.values()].sort((a, b) =>
      a.ts !== b.ts ? a.ts - b.ts : a.idx - b.idx,
    );
    const ordered = new Set(sorted.map((item) => item.id));
    this.pruneOrderedGridFillIds(ordered);
    return this.writeGridFillIdsSync(ordered);
  }

  updateGridFillIdsForChanges(changes: JournalCommitChanges): boolean {
    if (!hasLocalStorageSafe()) return true;
    if (changes.replaceAll !== undefined) {
      return this.syncGridFillIdsFromEntries(changes.replaceAll);
    }
    const existingList = this.readGridFillIdListSync();
    if (existingList === null) return false;
    const ordered = new Set(existingList);
    let changed = false;
    if (changes.upserts) {
      const newGridEntries: Array<{ id: string; ts: number; idx: number }> = [];
      for (let idx = 0; idx < changes.upserts.length; idx++) {
        const entry = changes.upserts[idx];
        const id = extractValidId(entry);
        if (id === null) continue;
        if (isGridEntryRecord(entry)) {
          if (!ordered.has(id)) {
            newGridEntries.push({ id, ts: parseReceiptRecencyMs(entry), idx });
          }
        } else if (ordered.delete(id)) {
          changed = true;
        }
      }
      if (newGridEntries.length > 0) {
        newGridEntries.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.idx - b.idx));
        for (const item of newGridEntries) {
          ordered.add(item.id);
        }
        changed = true;
      }
    }
    if (changes.deletes) {
      for (const rawId of changes.deletes) {
        if (ordered.delete(String(rawId))) {
          changed = true;
        }
      }
    }
    if (ordered.size > JOURNAL_GRID_RECEIPT_MAX_IDS) {
      const sizeBeforePrune = ordered.size;
      this.pruneOrderedGridFillIds(ordered);
      if (ordered.size < sizeBeforePrune) {
        changed = true;
      }
    }
    if (changed) {
      return this.writeGridFillIdsSync(ordered);
    }
    return true;
  }

  private writeGridFillIdsSync(ids: ReadonlySet<string>): boolean {
    if (!hasLocalStorageSafe()) return true;
    try {
      if (ids.size === 0) {
        localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY);
      } else {
        localStorage.setItem(
          CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY,
          JSON.stringify([...ids]),
        );
      }
      return true;
    } catch {
      return false;
    }
  }
}

function parseReceiptRecencyMs(entry: { date?: unknown; exitDate?: unknown }): number {
  if (typeof entry.exitDate === "string" && entry.exitDate !== "") {
    const exitMs = Date.parse(entry.exitDate);
    if (!Number.isNaN(exitMs)) return exitMs;
  }
  if (typeof entry.date === "string" && entry.date !== "") {
    const dateMs = Date.parse(entry.date);
    if (!Number.isNaN(dateMs)) return dateMs;
  }
  return Number.NEGATIVE_INFINITY;
}

let cachedPendingKey = "";
let cachedPendingIds: Set<string> | null = null;

/**
 * Reads all queued or ADR-0032-held grid fill IDs currently stored on device
 * so receipt pruning never evicts an active fill that `liveGridFillHold` may still query.
 */
export function readPendingGridFillIdsFromStorage(): Set<string> {
  if (!hasLocalStorageSafe()) return new Set();

  let heldRaw: string | null;
  let marksRaw: string | null;
  try {
    heldRaw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILLS_HELD_KEY);
    marksRaw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY);
  } catch {
    return new Set();
  }

  const cacheKey = `${heldRaw ?? ""}\u0000${marksRaw ?? ""}`;
  if (cachedPendingIds !== null && cachedPendingKey === cacheKey) {
    return cachedPendingIds;
  }

  const protectedIds = new Set<string>();

  try {
    if (heldRaw !== null && heldRaw !== "") {
      const heldParsed: unknown = JSON.parse(heldRaw);
      if (Array.isArray(heldParsed)) {
        for (const id of heldParsed) {
          if (typeof id === "string" && id !== "") {
            protectedIds.add(id);
          }
        }
      }
    }
  } catch {
    // Corrupt held store is handled fail-closed by liveGridFillHold.
  }

  try {
    if (marksRaw !== null && marksRaw !== "") {
      const marksParsed: unknown = JSON.parse(marksRaw);
      if (isPlainObject(marksParsed)) {
        for (const mark of Object.values(marksParsed)) {
          if (!isPlainObject(mark) || !Array.isArray(mark.queued)) continue;
          for (const item of mark.queued) {
            if (!isPlainObject(item) || item.cumulative === undefined) continue;
            try {
              const cum = new Decimal(String(item.cumulative));
              if (!cum.isFinite()) continue;
              const order =
                typeof item.orderId === "string"
                  ? item.orderId
                  : `${String(item.gridId)}:${String(item.slotIndex)}:${String(item.leg)}:${String(item.at)}`;
              protectedIds.add(`live:${order}:${cum.toString()}`);
            } catch {
              // Ignore unparseable queued item; liveGridFillHold handles it fail-closed.
            }
          }
        }
      }
    }
  } catch {
    // Corrupt marks store is handled fail-closed by liveGridFillHold.
  }

  cachedPendingKey = cacheKey;
  cachedPendingIds = protectedIds;
  return protectedIds;
}
