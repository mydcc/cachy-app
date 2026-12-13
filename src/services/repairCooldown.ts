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

const VALID_REASONS = new Set<RepairFailureReason>([
  "no-klines",
  "api-error",
  "truncated-window",
]);

const cooldownMemory = new Map<string, RepairCooldownEntry>();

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
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(REPAIR_COOLDOWN_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, RepairCooldownEntry> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = parseCooldownEntry(val);
      if (entry) out[key] = entry;
    }
    return out;
  } catch {
    return {};
  }
}

function writeCooldownStore(store: Record<string, RepairCooldownEntry>): void {
  if (typeof localStorage === "undefined") return;
  try {
    if (Object.keys(store).length === 0) {
      localStorage.removeItem(REPAIR_COOLDOWN_KEY);
    } else {
      localStorage.setItem(REPAIR_COOLDOWN_KEY, JSON.stringify(store));
    }
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function getRepairCooldownEntry(
  kind: RepairKind,
  id: string | number,
  now = Date.now(),
): RepairCooldownEntry | null {
  const key = `${kind}:${String(id)}`;
  const mem = cooldownMemory.get(key);
  if (mem) {
    if (now - mem.ts < REPAIR_COOLDOWN_MS) return mem;
    cooldownMemory.delete(key);
  }
  const stored = readCooldownStore()[key];
  if (stored && now - stored.ts < REPAIR_COOLDOWN_MS) {
    cooldownMemory.set(key, stored);
    return stored;
  }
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
  const entry: RepairCooldownEntry = { ts: now, reason };
  cooldownMemory.set(key, entry);
  const store = readCooldownStore();
  store[key] = entry;
  for (const [k, v] of Object.entries(store)) {
    if (now - v.ts >= REPAIR_COOLDOWN_MS) {
      delete store[k];
    }
  }
  writeCooldownStore(store);
}

export function clearRepairCooldown(kind: RepairKind, id: string | number): void {
  const key = `${kind}:${String(id)}`;
  cooldownMemory.delete(key);
  if (typeof localStorage === "undefined") return;
  const store = readCooldownStore();
  if (key in store) {
    delete store[key];
    writeCooldownStore(store);
  }
}

export function clearRepairCooldownForTrade(
  id: string | number,
  kinds: readonly RepairKind[] = ["atr", "mfe"],
): void {
  const strId = String(id);
  let changed = false;
  for (const kind of kinds) {
    cooldownMemory.delete(`${kind}:${strId}`);
  }
  if (typeof localStorage === "undefined") return;
  const store = readCooldownStore();
  for (const kind of kinds) {
    const key = `${kind}:${strId}`;
    if (key in store) {
      delete store[key];
      changed = true;
    }
  }
  if (changed) {
    writeCooldownStore(store);
  }
}

export function clearAllRepairCooldowns(): void {
  cooldownMemory.clear();
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(REPAIR_COOLDOWN_KEY);
  } catch {
    // Ignore storage errors
  }
}
