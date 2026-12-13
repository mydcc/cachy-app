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

export type RepairKind = "atr" | "mfe";
export type RepairFailureReason = "no-klines" | "api-error" | "truncated-window";

export interface RepairCooldownEntry {
  ts: number;
  reason: RepairFailureReason;
}

export const REPAIR_COOLDOWN_KEY = "cachy_repair_cooldown_v1";
export const REPAIR_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 60 * 1000;

const VALID_REASONS = new Set<RepairFailureReason>([
  "no-klines",
  "api-error",
  "truncated-window",
]);

let cachedRaw: string | null | undefined = undefined;
let cachedStore: Record<string, RepairCooldownEntry> = {};
let batchDepth = 0;
let batchDirty = false;

function isFreshEntry(entry: RepairCooldownEntry, now: number): boolean {
  const age = now - entry.ts;
  return age >= -MAX_FUTURE_SKEW_MS && age < REPAIR_COOLDOWN_MS;
}

function parseCooldownEntry(raw: unknown): RepairCooldownEntry | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return { ts: raw, reason: "no-klines" };
  }
  if (raw && typeof raw === "object") {
    const rec = raw as { ts?: unknown; reason?: unknown };
    if (typeof rec.ts === "number" && Number.isFinite(rec.ts)) {
      const reason =
        typeof rec.reason === "string" &&
        VALID_REASONS.has(rec.reason as RepairFailureReason)
          ? (rec.reason as RepairFailureReason)
          : "no-klines";
      return { ts: rec.ts, reason };
    }
  }
  return null;
}

function readCooldownStore(): Record<string, RepairCooldownEntry> {
  if (typeof localStorage === "undefined") return cachedStore;
  try {
    const raw = localStorage.getItem(REPAIR_COOLDOWN_KEY);
    if (raw === cachedRaw) return cachedStore;
    cachedRaw = raw;
    if (!raw) {
      cachedStore = {};
      return cachedStore;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      cachedStore = {};
      return cachedStore;
    }
    const out: Record<string, RepairCooldownEntry> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = parseCooldownEntry(val);
      if (entry) out[key] = entry;
    }
    cachedStore = out;
    return cachedStore;
  } catch {
    cachedRaw = undefined;
    cachedStore = {};
    return cachedStore;
  }
}

function writeCooldownStoreNow(store: Record<string, RepairCooldownEntry>): void {
  cachedStore = store;
  if (typeof localStorage === "undefined") return;
  try {
    if (Object.keys(store).length === 0) {
      localStorage.removeItem(REPAIR_COOLDOWN_KEY);
      cachedRaw = null;
    } else {
      const serialized = JSON.stringify(store);
      localStorage.setItem(REPAIR_COOLDOWN_KEY, serialized);
      cachedRaw = serialized;
    }
  } catch {
    // Ignore storage quota / private mode errors
  }
}

function commitCooldownStore(store: Record<string, RepairCooldownEntry>): void {
  cachedStore = store;
  if (batchDepth > 0) {
    batchDirty = true;
    return;
  }
  writeCooldownStoreNow(store);
}

function beginCooldownBatch(): void {
  batchDepth++;
}

function flushCooldownBatch(now = Date.now()): void {
  if (batchDepth > 0) batchDepth--;
  if (batchDepth === 0 && batchDirty) {
    batchDirty = false;
    for (const [k, v] of Object.entries(cachedStore)) {
      if (!isFreshEntry(v, now)) {
        delete cachedStore[k];
      }
    }
    writeCooldownStoreNow(cachedStore);
  }
}

/**
 * Defers `localStorage` serialization during multi-trade repair runs so a
 * batch writes once at the end, guaranteed even when `fn` throws.
 */
export async function withCooldownBatch<T>(
  fn: () => Promise<T> | T,
): Promise<T> {
  beginCooldownBatch();
  try {
    return await fn();
  } finally {
    flushCooldownBatch();
  }
}

/**
 * Synchronous variant of `withCooldownBatch` for atomic store batch mutations.
 */
export function withCooldownBatchSync<T>(fn: () => T): T {
  beginCooldownBatch();
  try {
    return fn();
  } finally {
    flushCooldownBatch();
  }
}

export function getRepairCooldownEntry(
  kind: RepairKind,
  id: string | number,
  now = Date.now(),
): RepairCooldownEntry | null {
  const key = `${kind}:${String(id)}`;
  const store = readCooldownStore();
  const entry = store[key];
  if (!entry) return null;
  if (isFreshEntry(entry, now)) return entry;
  delete store[key];
  return null;
}

export function isOnRepairCooldown(
  kind: RepairKind,
  id: string | number,
  now = Date.now(),
): boolean {
  return getRepairCooldownEntry(kind, id, now) !== null;
}

export function markRepairCooldown(
  kind: RepairKind,
  id: string | number,
  reason: RepairFailureReason = "no-klines",
  now = Date.now(),
): void {
  const key = `${kind}:${String(id)}`;
  const store = readCooldownStore();
  store[key] = { ts: now, reason };
  if (batchDepth === 0) {
    for (const [k, v] of Object.entries(store)) {
      if (!isFreshEntry(v, now)) {
        delete store[k];
      }
    }
  }
  commitCooldownStore(store);
}

export function clearRepairCooldown(kind: RepairKind, id: string | number): void {
  const key = `${kind}:${String(id)}`;
  const store = readCooldownStore();
  if (key in store) {
    delete store[key];
    commitCooldownStore(store);
  }
}

export function clearRepairCooldownForTrade(
  id: string | number,
  kinds: readonly RepairKind[] = ["atr", "mfe"],
): void {
  const strId = String(id);
  const store = readCooldownStore();
  let changed = false;
  for (const kind of kinds) {
    const key = `${kind}:${strId}`;
    if (key in store) {
      delete store[key];
      changed = true;
    }
  }
  if (changed) {
    commitCooldownStore(store);
  }
}

export function clearAllRepairCooldowns(): void {
  cachedStore = {};
  cachedRaw = null;
  batchDepth = 0;
  batchDirty = false;
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(REPAIR_COOLDOWN_KEY);
  } catch {
    // Ignore storage errors
  }
}
