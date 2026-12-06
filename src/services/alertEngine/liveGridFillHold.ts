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
 */

import { CONSTANTS } from "../../lib/constants";
import { queuedGridFills } from "./gridBookBus";
import { liveFillId, storedQueuedFills } from "./liveGridVenue";

export type GridJournalHold = "waiting" | "unreadable";

/** The stored value under `key`, `fallback` when nothing is stored; throws when unread. */
function stored(key: string, fallback: unknown): unknown {
  const raw = localStorage.getItem(key);
  return raw === null ? fallback : (JSON.parse(raw) as unknown);
}

export function gridJournalHold(gridId: string): GridJournalHold | null {
  try {
    const marks = stored(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY, {});
    if (marks === null || typeof marks !== "object" || Array.isArray(marks)) return "unreadable";
    const onDevice = storedQueuedFills(marks as Record<string, unknown>, gridId);
    if (onDevice.unreadable) return "unreadable";
    const fills = [...onDevice.fills, ...queuedGridFills(gridId)];
    if (fills.length === 0) return null;
    const journal = stored(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, []);
    if (!Array.isArray(journal)) return "unreadable";
    const ids = new Set(journal.map((entry) => String((entry as { id?: unknown } | null)?.id)));
    // The stored journal is the proof: a queued copy another tab still holds is stale.
    const owed = fills.some((fill) => {
      const id = liveFillId(fill);
      return id === null || !ids.has(id);
    });
    return owed ? "waiting" : null;
  } catch {
    return "unreadable";
  }
}
