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
 * BUG-1081: what one tab may write while others share the journal.
 *
 * Every stored record carries the revision of its last write. A tab remembers
 * the revision it read, and checks it in the transaction that writes.
 */

/**
 * `<milliseconds>:<tabId>:<count>` on a stored record; absent on older data.
 * A combined record carries `merged-<tabId>` instead, so that it does not count
 * as the writing tab's own: that tab's memory still lacks the other changes.
 */
export const INTERNAL_REV_FIELD = "_rev";

/** The version of a record this tab last read or wrote. */
export interface SeenRecord {
  rev: string;
  /** A copy of the record as it was then, the common ancestor of a later merge. */
  record: Record<string, unknown>;
}

type Plain = Record<string, unknown>;

export type Verdict =
  | { kind: "write" }
  | { kind: "merged"; record: Plain }
  | { kind: "conflict" };

export function revOf(raw: unknown): string {
  const rev = (raw as Plain | undefined)?.[INTERNAL_REV_FIELD];
  return typeof rev === "string" ? rev : "";
}

function writtenBy(rev: string, tabId: string): boolean {
  return rev.split(":")[1] === tabId;
}

/** When a revision was written; 0 for data older than revisions. */
export function revTime(rev: string): number {
  const time = Number(rev.split(":")[0]);
  return Number.isFinite(time) ? time : 0;
}

/** Whether another tab wrote this record since `seen` was taken. */
export function changedElsewhere(stored: unknown, seenRev: string | null | undefined, tabId: string): boolean {
  const rev = revOf(stored);
  return !writtenBy(rev, tabId) && rev !== seenRev;
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (!sameValue((a as Plain)[key], (b as Plain)[key])) return false;
  }
  return true;
}

function changedKeys(from: Plain, to: Plain): string[] {
  const keys = new Set([...Object.keys(from), ...Object.keys(to)]);
  return [...keys].filter((key) => !sameValue(from[key], to[key]));
}

/**
 * Whether `mine` may replace `theirs`. All records are clean, without order or
 * revision, and compared in the same representation; `kept` is the stored one
 * as it is, which a merge builds on. Changes to different fields are combined;
 * the same field changed both ways is left to the trader.
 */
export function judgeUpsert(input: {
  stored: unknown;
  theirs: Plain | undefined;
  kept: Plain | undefined;
  mine: Plain;
  seen: { rev: string; record: Plain } | undefined;
  tabId: string;
}): Verdict {
  const { stored, theirs, kept, mine, seen, tabId } = input;
  // Read once and gone now: another tab deleted it.
  if (theirs === undefined) return seen ? { kind: "conflict" } : { kind: "write" };
  if (!changedElsewhere(stored, seen?.rev, tabId) || sameValue(theirs, mine)) return { kind: "write" };
  if (!seen) return { kind: "conflict" };

  const changedByMe = changedKeys(seen.record, mine);
  const changedByThem = new Set(changedKeys(seen.record, theirs));
  if (changedByMe.some((key) => changedByThem.has(key) && !sameValue(mine[key], theirs[key]))) {
    return { kind: "conflict" };
  }
  const record: Plain = { ...(kept ?? theirs) };
  for (const key of changedByMe) {
    if (mine[key] === undefined) delete record[key];
    else record[key] = mine[key];
  }
  return { kind: "merged", record };
}
