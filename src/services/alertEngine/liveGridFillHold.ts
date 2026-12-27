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
 * BUG-0887 — whether a grid may be removed: only its document can journal a
 * waiting fill. Read off the device, so it holds without a live engine and in
 * a tab that trades nothing, and it fails closed on anything unreadable.
 *
 * BUG-0889 — what cannot be read is kept as it is until the trader discards it.
 */

import { CONSTANTS } from "../../lib/constants";
import { logger } from "../logger";
import { journalStorageService } from "../journalStorageService";
import { queuedGridFills, settleGridFill } from "./gridBookBus";
import { liveFillId, readMarkAmounts, readStoredFill, type FillMarksStore } from "./liveGridVenue";
import type { LiveSlotFill } from "./liveGridVenue";

export type GridJournalHold = "waiting" | "unreadable" | "journal-unreadable" | "decision";

const MARKS_KEY = CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY;
const ASIDE_PREFIX = CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_DAMAGE_PREFIX;
const HELD_KEY = CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILLS_HELD_KEY;
const JOURNAL_KEY = CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY;
const JOURNAL_COPY_PREFIX = CONSTANTS.LOCAL_STORAGE_JOURNAL_COPY_PREFIX;

/** Something that cannot be read; `grid` is `null` when it names none. */
interface Damage {
  grid: string | null;
  /** As the trader is shown it. */
  text: string;
}

const concerns = (damage: Damage, gridId: string | undefined) =>
  gridId === undefined || damage.grid === null || damage.grid === gridId;

let cachedDeviceKey = "";
let cachedDeviceIds: Set<string> | null = null;

/** Whether the journal on the device holds a fill; `null` when it cannot be read. */
function journalOnDevice(): ((fill: LiveSlotFill) => boolean) | null {
  try {
    const legacyRaw = localStorage.getItem(JOURNAL_KEY);
    const receiptRaw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY);
    const walPrefix = `${CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY}__`;
    const walRawParts: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k === CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY || k.startsWith(walPrefix))) {
        walRawParts.push(`${k}=${localStorage.getItem(k) ?? ""}`);
      }
    }
    walRawParts.sort();
    const cacheKey = `${legacyRaw ?? ""}\u0000${receiptRaw ?? ""}\u0000${walRawParts.join("\u0001")}`;
    if (cachedDeviceIds !== null && cachedDeviceKey === cacheKey) {
      const ids = cachedDeviceIds;
      return (fill) => {
        const id = liveFillId(fill);
        return id !== null && ids.has(id);
      };
    }

    const walRes = journalStorageService.readAllWals();
    if (!walRes.ok) return null;

    const ids = new Set<string>();

    // 1. Legacy localStorage key (present before migration or in legacy tests).
    if (legacyRaw !== null) {
      const parsed: unknown = JSON.parse(legacyRaw);
      if (!Array.isArray(parsed)) return null;
      for (const entry of parsed) {
        const id = (entry as { id?: unknown } | null)?.id;
        if (id !== undefined && id !== null) ids.add(String(id));
      }
    }

    // 2. Grid-fill ID receipt maintained by journalStorageService / WAL (ADR-0036).
    const receiptIds = journalStorageService.readGridFillIdsSync();
    if (receiptIds === null) return null;
    for (const id of receiptIds) ids.add(id);

    // 3. Unflushed WAL ops across all tabs.
    for (const op of walRes.allOps) {
      if (op.op === "replace") {
        ids.clear();
        for (const entry of op.entries) {
          const id = (entry as { id?: unknown } | null)?.id;
          if (id !== undefined && id !== null) ids.add(String(id));
        }
      } else if (op.op === "clear") {
        ids.clear();
      } else if (op.op === "put") {
        const id = (op.entry as { id?: unknown } | null)?.id;
        if (id !== undefined && id !== null) ids.add(String(id));
      } else if (op.op === "delete") {
        ids.delete(op.id);
      }
    }

    cachedDeviceKey = cacheKey;
    cachedDeviceIds = ids;
    return (fill) => {
      const id = liveFillId(fill);
      return id !== null && ids.has(id);
    };
  } catch {
    return null;
  }
}

function asRecord(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const ownerOf = (item: unknown): string | null => {
  const owner = (item as { gridId?: unknown } | null)?.gridId;
  return typeof owner === "string" ? owner : null;
};

/** The one grid a mark's queued fills name, or `null`. */
function markOwner(value: unknown): string | null {
  const queued = (value as { queued?: unknown } | null)?.queued;
  if (!Array.isArray(queued)) return null;
  const owners = new Set(queued.map(ownerOf));
  return owners.size === 1 ? [...owners][0] : null;
}

interface ReadStore {
  damage: Damage[];
  /** The fills the engine can hand out. */
  fills: LiveSlotFill[];
  /** The text without the damage; `null` when nothing of it can be read. */
  rest: string | null;
}

/** The stored fill marks as far as they concern `gridId`, every grid without one. */
function readStore(text: string, gridId?: string): ReadStore {
  const marks = asRecord(text);
  if (marks === null) return { damage: [{ grid: null, text }], fills: [], rest: null };
  const damage: Damage[] = [];
  const fills: LiveSlotFill[] = [];
  const rest: Record<string, unknown> = { ...marks };
  for (const [key, value] of Object.entries(marks)) {
    // Without its amounts the engine drops the whole mark: what the order has
    // filled so far is lost with it, queued fills or not.
    if (readMarkAmounts(value) === null) {
      const found = { grid: markOwner(value), text: JSON.stringify({ [key]: value }) };
      if (!concerns(found, gridId)) continue;
      damage.push(found);
      delete rest[key];
      continue;
    }
    const mark = value as Record<string, unknown>;
    const queued = mark.queued;
    if (queued === undefined) continue;
    if (!Array.isArray(queued)) {
      damage.push({ grid: null, text: JSON.stringify({ [key]: value }) });
      const { queued: _lost, ...kept } = mark;
      rest[key] = kept;
      continue;
    }
    const kept = queued.filter((item) => {
      const grid = ownerOf(item);
      if (!concerns({ grid, text: "" }, gridId)) return true;
      const fill = readStoredFill(item);
      if (fill !== null) {
        fills.push(fill);
        return true;
      }
      damage.push({ grid, text: JSON.stringify({ [key]: item }) });
      return false;
    });
    if (kept.length < queued.length) rest[key] = { ...mark, queued: kept };
  }
  return { damage, fills, rest: JSON.stringify(rest) };
}

/** What was set aside before the engine rewrote its store, each under its own key. */
function setAside(storage: Storage): Array<Damage & { key: string; raw: string }> {
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? "");
  return keys
    .filter((key) => key.startsWith(ASIDE_PREFIX))
    .sort()
    .map((key) => {
      const raw = storage.getItem(key) ?? "";
      const v = asRecord(raw);
      return typeof v?.text === "string" && (v.grid === null || typeof v.grid === "string")
        ? { key, raw, grid: v.grid, text: v.text }
        : { key, raw, grid: null, text: raw };
    });
}

function inspect(gridId: string) {
  const live = readStore(localStorage.getItem(MARKS_KEY) ?? "{}", gridId);
  const aside = setAside(localStorage).filter((entry) => concerns(entry, gridId));
  const damage = [...new Set([...live.damage, ...aside].map((found) => found.text))].join("\n");
  return { live, aside, damage };
}

export function gridJournalHold(gridId: string): GridJournalHold | null {
  try {
    const { live, damage } = inspect(gridId);
    if (damage !== "") return "unreadable";
    // ADR-0032: a fill left by a journal reset waits for the trader, whatever the journal says.
    if (heldGridFills(gridId).length > 0) return "decision";
    const fills = [...live.fills, ...queuedGridFills(gridId)];
    if (fills.length === 0) return null;
    const journalled = journalOnDevice();
    // Without the journal nothing tells a booked fill from one still owed.
    if (journalled === null) return "journal-unreadable";
    // The stored journal is the proof: a queued copy another tab still holds is stale.
    return fills.some((fill) => !journalled(fill)) ? "waiting" : null;
  } catch {
    return "unreadable";
  }
}

/** BUG-1055 — the grids whose fills are not all in the journal, or cannot be told to be. */
export function gridsOwingFills(grids: readonly { id: string }[]): Set<string> {
  return new Set(grids.map(({ id }) => id).filter((id) => gridJournalHold(id) !== null));
}

/** What of the stored fills keeps `gridId` from being read; "" for nothing to show. */
export function unreadableGridFills(gridId: string): string {
  try {
    return inspect(gridId).damage;
  } catch {
    return "";
  }
}

/**
 * Discards exactly what `unreadableGridFills` showed; `false` when the store
 * changed since or cannot be written. Fills that can be read stay.
 */
export function discardUnreadableGridFills(gridId: string, shown: string): boolean {
  if (shown === "") return false;
  try {
    const { live, aside, damage } = inspect(gridId);
    if (damage !== shown) return false;
    if (live.damage.length > 0) {
      if (live.rest === null) localStorage.removeItem(MARKS_KEY);
      else localStorage.setItem(MARKS_KEY, live.rest);
    }
    for (const entry of aside) localStorage.removeItem(entry.key);
    logger.warn("alerts", `[LiveGrid] Unreadable stored fills were discarded for grid ${gridId}`);
    return true;
  } catch (e) {
    logger.error("alerts", "[LiveGrid] The unreadable fills could not be discarded", e);
    return false;
  }
}

/**
 * The fill marks on the device. A mark the engine cannot read stays where it
 * is; whatever else a write would lose is set aside first, and while that
 * fails nothing is written.
 */
export function fillMarksStore(storage: Storage): FillMarksStore {
  // Asked before every placement: the marks are parsed only when they changed.
  let parsed: { raw: string; damage: Damage[] } | undefined;
  const liveDamage = (): Damage[] => {
    const raw = storage.getItem(MARKS_KEY) ?? "{}";
    if (parsed?.raw !== raw) parsed = { raw, damage: readStore(raw).damage };
    return parsed.damage;
  };
  return {
    read: () => asRecord(storage.getItem(MARKS_KEY) ?? "{}") ?? {},
    // What names the grid, and a whole text that cannot be read: any order may
    // be in that one. Other damage naming none holds deletions, not trading.
    holdsUnreadable: (gridId) =>
      [...liveDamage(), ...setAside(storage)].some(
        (found) => found.grid === gridId || (found.grid === null && asRecord(found.text) === null),
      ) || heldOf(storage, gridId).length > 0,
    // ADR-0032: the engine hands out no fill the trader has not answered for.
    held: (fillId) => heldIds(storage).has(fillId),
    write: (all) => {
      const before = storage.getItem(MARKS_KEY);
      const next: Record<string, unknown> = { ...all };
      if (before !== null) {
        for (const [key, value] of Object.entries(asRecord(before) ?? {})) {
          if (!(key in next) && readMarkAmounts(value) === null) next[key] = value;
        }
        const surviving = new Set(readStore(JSON.stringify(next)).damage.map((found) => found.text));
        const lost = readStore(before).damage.filter((found) => !surviving.has(found.text));
        const kept = new Set(lost.length > 0 ? setAside(storage).map((entry) => entry.raw) : []);
        for (const { grid, text } of lost) {
          const raw = JSON.stringify({ grid, text });
          if (kept.has(raw)) continue;
          const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
          storage.setItem(`${ASIDE_PREFIX}${suffix}`, raw);
        }
      }
      storage.setItem(MARKS_KEY, JSON.stringify(next));
    },
  };
}

export interface HeldGridFill {
  id: string;
  fill: LiveSlotFill;
}

const fillIds = (fills: readonly LiveSlotFill[]): string[] =>
  fills.map(liveFillId).filter((id): id is string => id !== null);

/** The fills a journal reset left for the trader's answer; while the record cannot be read, all of them. */
function heldIds(storage: Storage): Set<string> {
  const raw = storage.getItem(HELD_KEY);
  if (raw === null) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((id) => typeof id === "string")) return new Set(parsed as string[]);
  } catch {
    // Falls through: nothing is let go by guessing.
  }
  return new Set(fillIds(readStore(storage.getItem(MARKS_KEY) ?? "{}").fills));
}

function setHeld(storage: Storage, ids: ReadonlySet<string>): void {
  if (ids.size === 0) storage.removeItem(HELD_KEY);
  else storage.setItem(HELD_KEY, JSON.stringify([...ids].sort()));
}

function heldOf(storage: Storage, gridId: string): HeldGridFill[] {
  if (storage.getItem(HELD_KEY) === null) return [];
  const held = heldIds(storage);
  const seen = new Set<string>();
  const out: HeldGridFill[] = [];
  const stored = readStore(storage.getItem(MARKS_KEY) ?? "{}", gridId).fills;
  for (const fill of [...stored, ...queuedGridFills(gridId)]) {
    const id = liveFillId(fill);
    if (fill.gridId !== gridId || id === null || !held.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, fill });
  }
  return out;
}

/** ADR-0032 — the journal ids of every fill that still waits for the trader's answer. */
export function heldFillIds(): Set<string> {
  try {
    return heldIds(localStorage);
  } catch {
    return new Set();
  }
}

/** ADR-0032 — the fills of `gridId` that still wait for the trader to journal or discard them. */
export function heldGridFills(gridId: string): HeldGridFill[] {
  try {
    return heldOf(localStorage, gridId);
  } catch {
    return [];
  }
}

/** ADR-0032 — the stored journal/WAL text when it exists and cannot be read; `null` otherwise. */
export function unreadableJournal(): string | null {
  try {
    const raw = localStorage.getItem(JOURNAL_KEY);
    if (raw !== null) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return raw;
      } catch {
        return raw;
      }
    }

    const walRes = journalStorageService.readAllWals();
    if (!walRes.ok && walRes.reason === "corrupt") {
      return walRes.rawText;
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * ADR-0032 — replaces the unreadable journal or WAL text the trader was shown.
 * The raw text is kept on the device first, every fill still stored is held for
 * the trader's answer, and nothing is replaced while a grid may still trade or
 * when any step cannot be written.
 */
export function resetUnreadableJournal(shown: string, gridsIdle: boolean): boolean {
  if (!gridsIdle || shown === "") return false;
  let copyKey: string | null = null;
  let replaced = false;
  const before = localStorage.getItem(HELD_KEY);
  try {
    if (unreadableJournal() !== shown) return false;
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    copyKey = `${JOURNAL_COPY_PREFIX}${suffix}`;
    localStorage.setItem(copyKey, shown);
    if (localStorage.getItem(copyKey) !== shown) throw new Error("the journal text was not kept");
    const owed = heldIds(localStorage);
    for (const id of fillIds(readStore(localStorage.getItem(MARKS_KEY) ?? "{}").fills)) owed.add(id);
    setHeld(localStorage, owed);
    if (localStorage.getItem(JOURNAL_KEY) === shown) {
      localStorage.setItem(JOURNAL_KEY, "[]");
    } else {
      // Unreadable WAL: remove only the corrupt WAL key(s) after preserving
      // their raw text in `copyKey`, keeping healthy IndexedDB entries intact (H5).
      const walRes = journalStorageService.readAllWals();
      if (!walRes.ok && walRes.reason === "corrupt" && walRes.rawText === shown) {
        localStorage.removeItem(walRes.storageKey);
      } else {
        const walPrefix = `${CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY}__`;
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k && (k === CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY || k.startsWith(walPrefix))) {
            if (localStorage.getItem(k) === shown) {
              localStorage.removeItem(k);
            }
          }
        }
      }
    }
    cachedDeviceKey = "";
    cachedDeviceIds = null;
    replaced = true;
    logger.warn("alerts", "[LiveGrid] An unreadable journal was replaced; its text is kept on the device");
    return true;
  } catch (e) {
    logger.error("alerts", "[LiveGrid] The unreadable journal could not be replaced", e);
    return false;
  } finally {
    if (!replaced) {
      try {
        if (before === null) localStorage.removeItem(HELD_KEY);
        else localStorage.setItem(HELD_KEY, before);
        if (copyKey !== null) localStorage.removeItem(copyKey);
      } catch {
        // The journal is untouched; a leftover hold only asks the trader again.
      }
    }
  }
}

/** ADR-0032 — the trader chose to journal this fill: the engine hands it out as any other. */
export function releaseHeldGridFill(gridId: string, id: string): boolean {
  try {
    if (!heldOf(localStorage, gridId).some((held) => held.id === id)) return false;
    const held = heldIds(localStorage);
    held.delete(id);
    setHeld(localStorage, held);
    return true;
  } catch (e) {
    logger.error("alerts", "[LiveGrid] A held fill could not be released", e);
    return false;
  }
}

/** ADR-0032 — the trader chose to discard this fill: it leaves the device without being journalled. */
export function discardHeldGridFill(gridId: string, id: string): boolean {
  try {
    const target = heldOf(localStorage, gridId).find((held) => held.id === id);
    if (!target) return false;
    // A live engine in this tab would write its own copy back.
    settleGridFill(target.fill);
    const marks = asRecord(localStorage.getItem(MARKS_KEY) ?? "{}");
    if (marks !== null) {
      const next: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(marks)) {
        const queued = (value as { queued?: unknown } | null)?.queued;
        next[key] = Array.isArray(queued)
          ? {
              ...(value as object),
              queued: queued.filter((item) => {
                const fill = readStoredFill(item);
                return !(fill !== null && fill.gridId === gridId && liveFillId(fill) === id);
              }),
            }
          : value;
      }
      localStorage.setItem(MARKS_KEY, JSON.stringify(next));
    }
    const held = heldIds(localStorage);
    held.delete(id);
    setHeld(localStorage, held);
    logger.warn("alerts", `[LiveGrid] A held fill of grid ${gridId} was discarded on the trader's word`);
    return true;
  } catch (e) {
    logger.error("alerts", "[LiveGrid] A held fill could not be discarded", e);
    return false;
  }
}
