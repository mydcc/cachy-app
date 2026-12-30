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
 * CSV rows that did not reach the journal (FEAT-1079). Class A: they stay on
 * this device. Plain module, so the daily-loss gate and the backup read them
 * without a store; every read goes to the stored text, so another tab's import
 * or discard counts at once.
 */
import { CONSTANTS } from "./constants";
import { CLOSED_JOURNAL_STATUSES, type JournalStatus } from "./journalStatus";
import { safeLocalStorage } from "../utils/storageWrapper";

export interface CsvRowFacts {
  /** The same line gives the same key. */
  key: string;
  row: number;
  id: string;
  symbol: string;
  status: string;
  amount: string;
  paper: boolean;
  open: boolean;
  /** Absent when the row states no readable close date. */
  exitAt?: string;
  /** The column that kept the row out; empty for a damaged line. */
  column?: string;
}

export const MAX_ID = 80;
export const MAX_TEXT = 40;
const MAX_ROWS = 2000;

const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max;

const isTime = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const time = new Date(value);
  return !Number.isNaN(time.getTime()) && time.toISOString() === value;
};

/** Stored text and backups are untrusted: anything off is not a row. */
function parseRow(value: unknown): CsvRowFacts | null {
  if (!value || typeof value !== "object") return null;
  const { key, row, id, symbol, status, amount, paper, open, exitAt, column } = value as Partial<CsvRowFacts>;
  if (!isText(key, MAX_ID) || !key || !Number.isSafeInteger(row)) return null;
  if (!isText(id, MAX_ID) || !isText(symbol, MAX_TEXT) || !isText(status, MAX_TEXT)) return null;
  if (!isText(amount, MAX_TEXT) || typeof paper !== "boolean" || typeof open !== "boolean") return null;
  if (column !== undefined && !isText(column, MAX_TEXT)) return null;
  if (exitAt !== undefined && !isTime(exitAt)) return null;
  // Only a row that says "open" is excused as open.
  if (open && status.toLowerCase() !== "open") return null;
  return {
    key,
    row: row as number,
    id,
    symbol,
    status,
    amount,
    paper,
    open,
    ...(exitAt === undefined ? {} : { exitAt }),
    ...(column === undefined ? {} : { column }),
  };
}

export function parseRows(raw: string | null): { rows: CsvRowFacts[]; damaged: boolean } {
  if (!raw) return { rows: [], damaged: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { rows: [], damaged: true };
    const rows = new Map<string, CsvRowFacts>();
    for (const value of parsed) {
      const row = parseRow(value);
      if (row) rows.set(row.key, row);
    }
    return { rows: [...rows.values()], damaged: rows.size !== parsed.length || parsed.length > MAX_ROWS };
  } catch {
    return { rows: [], damaged: true };
  }
}

// The key is a hash of the line, so two lines may share it: a row is told apart
// by what it says as well. `row` and `column` change between two files.
const lineOf = (r: CsvRowFacts) =>
  JSON.stringify([r.key.split("~")[0], r.id, r.symbol, r.status, r.amount, r.paper, r.open, r.exitAt ?? ""]);

const listeners = new Set<() => void>();
export const onUnresolvedChange = (listener: () => void) => {
  listeners.add(listener);
};

export function readUnresolved(): { rows: CsvRowFacts[]; damaged: boolean } {
  // Read here, not through the wrapper: it answers a failed read like an empty one.
  try {
    if (typeof localStorage === "undefined") return { rows: [], damaged: false };
    return parseRows(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_IMPORT_UNRESOLVED_KEY));
  } catch {
    return { rows: [], damaged: true };
  }
}

/**
 * Harmless for a day: the row says the trade is still open, or that it closed
 * before that day. Anything the row does not say readably could be today.
 */
export const mayCloseOn = (row: CsvRowFacts, dayStart: number): boolean => {
  if (row.open) return false;
  const exit = row.exitAt ? Date.parse(row.exitAt) : Number.NaN;
  return !(exit < dayStart);
};

/** Whether the day's realised result may be missing one of these rows. */
export function unresolvedBlocksDay(dayStart: number): boolean {
  const { rows, damaged } = readUnresolved();
  return damaged || rows.some((row) => mayCloseOn(row, dayStart));
}

/** False when the rows could not be stored. */
function write(rows: readonly CsvRowFacts[]): boolean {
  const storageKey = CONSTANTS.LOCAL_STORAGE_IMPORT_UNRESOLVED_KEY;
  const stored =
    rows.length === 0
      ? safeLocalStorage.removeItem(storageKey)
      : safeLocalStorage.setItem(storageKey, JSON.stringify(rows));
  listeners.forEach((listener) => listener());
  return stored;
}

/**
 * The stored rows plus the new ones; null if they cannot be kept. A stored row
 * is never overwritten, so nothing can rewrite it into a harmless one.
 */
function withAdded(rows: readonly CsvRowFacts[]): CsvRowFacts[] | null {
  const stored = readUnresolved();
  // Overwriting unreadable text would lose what it held.
  if (stored.damaged) return null;
  const merged = new Map(stored.rows.map((row) => [row.key, row]));
  const lines = new Set(stored.rows.map(lineOf));
  for (const row of rows) {
    if (lines.has(lineOf(row))) continue;
    lines.add(lineOf(row));
    let key = row.key;
    for (let n = 2; merged.has(key); n++) key = `${row.key}~${n}`;
    merged.set(key, { ...row, key });
  }
  return merged.size <= MAX_ROWS ? [...merged.values()] : null;
}

export function addUnresolved(rows: readonly CsvRowFacts[]): boolean {
  if (rows.length === 0) return true;
  const merged = withAdded(rows);
  return merged !== null && write(merged);
}

/** Removes the rows `drop` accepts. */
export function removeUnresolved(drop: (row: CsvRowFacts) => boolean): boolean {
  const stored = readUnresolved();
  if (stored.damaged) return false;
  const kept = stored.rows.filter((row) => !drop(row));
  return kept.length === stored.rows.length || write(kept);
}

/** The trader's "discard all"; it also clears unreadable text. */
export const clearUnresolved = () => write([]);

/** Holds every day until discarded. */
const BLOCKING_ROW: CsvRowFacts = {
  key: "damaged",
  row: 0,
  id: "",
  symbol: "",
  status: "",
  amount: "",
  paper: false,
  open: false,
};

/** What a backup carries: unreadable text travels as one row that still holds. */
export function exportUnresolved(): string | null {
  const { rows, damaged } = readUnresolved();
  const all = damaged
    ? [...rows.filter((row) => row.key !== BLOCKING_ROW.key).slice(0, MAX_ROWS - 1), BLOCKING_ROW]
    : rows;
  return all.length === 0 ? null : JSON.stringify(all);
}

/**
 * Which held rows an import may let go, given the journal as it stands saved:
 * the same line with its trade booked, or a corrected line whose trade is
 * finished. Paper entries count for nothing, so they release nothing.
 */
export function releasedBy(
  plan: { unresolved: readonly CsvRowFacts[]; settles: readonly { row: CsvRowFacts; id: string }[] },
  journal: readonly { id: unknown; status: JournalStatus; isPaper?: boolean; unresolvedSince?: string }[],
): (row: CsvRowFacts) => boolean {
  const held = new Set(plan.unresolved.map(lineOf));
  const real = new Map(journal.filter((e) => e.isPaper !== true).map((e) => [String(e.id).toLowerCase(), e]));
  const sameLine = new Set(plan.settles.filter((s) => real.has(s.id)).map((s) => lineOf(s.row)));
  const finished = new Set(
    plan.settles
      .map((s) => s.id)
      .filter((id) => {
        const entry = real.get(id);
        return !!entry && CLOSED_JOURNAL_STATUSES.has(entry.status) && !entry.unresolvedSince;
      }),
  );
  return (row) => !held.has(lineOf(row)) && (sameLine.has(lineOf(row)) || finished.has(row.id));
}
