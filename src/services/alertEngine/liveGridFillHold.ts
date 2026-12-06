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
import { queuedGridFills } from "./gridBookBus";
import { liveFillId, readMarkAmounts, readStoredFill, type FillMarksStore } from "./liveGridVenue";
import type { LiveSlotFill } from "./liveGridVenue";

export type GridJournalHold = "waiting" | "unreadable" | "journal-unreadable";

const MARKS_KEY = CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY;
const COPIES_KEY = CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_DAMAGE_KEY;

/** Whether the journal on the device holds a fill; `null` when it cannot be read. */
type Journalled = ((fill: LiveSlotFill) => boolean) | null;

function journalOnDevice(): Journalled {
  try {
    const journal: unknown = JSON.parse(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY) ?? "[]");
    if (!Array.isArray(journal)) return null;
    const ids = new Set(journal.map((entry) => String((entry as { id?: unknown } | null)?.id)));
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

interface ReadStore {
  /** What cannot be read, as text the trader can be shown. */
  damage: string[];
  /** The fills the engine can still hand out. */
  fills: LiveSlotFill[];
  /** The text without the damage; `null` when nothing of it can be read. */
  rest: string | null;
}

/**
 * One stored text of fill marks, as far as it concerns `gridId` (every grid
 * without one). A fill in a mark the engine drops is damage too unless the
 * journal already holds it: nothing would ever hand it out.
 */
function readStore(text: string, gridId: string | undefined, journalled: Journalled): ReadStore {
  const marks = asRecord(text);
  if (marks === null) return { damage: [text], fills: [], rest: null };
  const damage: string[] = [];
  const fills: LiveSlotFill[] = [];
  const rest: Record<string, unknown> = { ...marks };
  for (const [key, value] of Object.entries(marks)) {
    const queued = (value as { queued?: unknown } | null)?.queued;
    if (queued === undefined) continue;
    const mark = value as Record<string, unknown>;
    if (!Array.isArray(queued)) {
      damage.push(JSON.stringify({ [key]: value }));
      const { queued: _lost, ...kept } = mark;
      rest[key] = kept;
      continue;
    }
    const handedOut = readMarkAmounts(value) !== null;
    const kept = queued.filter((item) => {
      const owner = (item as { gridId?: unknown } | null)?.gridId;
      if (gridId !== undefined && typeof owner === "string" && owner !== gridId) return true;
      const fill = readStoredFill(item);
      if (fill !== null && handedOut) {
        fills.push(fill);
        return true;
      }
      if (fill !== null && journalled?.(fill) === true) return true;
      damage.push(JSON.stringify({ [key]: item }));
      return false;
    });
    if (kept.length < queued.length) rest[key] = { ...mark, queued: kept };
  }
  return { damage, fills, rest: JSON.stringify(rest) };
}

/** The damaged texts set aside before the engine rewrote its store. */
function copies(): { list: string[]; unreadable: string | null } {
  const raw = localStorage.getItem(COPIES_KEY);
  if (raw === null) return { list: [], unreadable: null };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
      return { list: parsed as string[], unreadable: null };
    }
  } catch {
    // Reported below as damage of its own.
  }
  return { list: [], unreadable: raw };
}

function inspect(gridId: string, journalled: Journalled) {
  const live = readStore(localStorage.getItem(MARKS_KEY) ?? "{}", gridId, journalled);
  const aside = copies();
  const damage = [
    ...live.damage,
    ...aside.list.flatMap((text) => readStore(text, gridId, journalled).damage),
    ...(aside.unreadable !== null ? [aside.unreadable] : []),
  ];
  return { live, aside, damage: [...new Set(damage)] };
}

export function gridJournalHold(gridId: string): GridJournalHold | null {
  try {
    const journalled = journalOnDevice();
    const { live, damage } = inspect(gridId, journalled);
    const fills = [...live.fills, ...queuedGridFills(gridId)];
    // Without the journal nothing tells a booked fill from one still owed.
    if (journalled === null && (fills.length > 0 || damage.length > 0)) return "journal-unreadable";
    if (damage.length > 0) return "unreadable";
    // The stored journal is the proof: a queued copy another tab still holds is stale.
    return fills.some((fill) => journalled?.(fill) !== true) ? "waiting" : null;
  } catch {
    return "unreadable";
  }
}

/** What of the stored fills keeps `gridId` from being read, or "". */
export function unreadableGridFills(gridId: string): string {
  const journalled = journalOnDevice();
  return journalled === null ? "" : inspect(gridId, journalled).damage.join("\n");
}

/**
 * Discards exactly what `unreadableGridFills` showed; `false`, with nothing
 * written, when the store changed since or cannot be written. Fills that can
 * be read stay.
 */
export function discardUnreadableGridFills(gridId: string, shown: string): boolean {
  const journalled = journalOnDevice();
  if (journalled === null || shown === "") return false;
  try {
    const { live, aside, damage } = inspect(gridId, journalled);
    if (damage.join("\n") !== shown) return false;
    if (live.damage.length > 0) {
      if (live.rest === null) localStorage.removeItem(MARKS_KEY);
      else localStorage.setItem(MARKS_KEY, live.rest);
    }
    // A copy stays only while it holds another grid's damage.
    const left = aside.list.flatMap((text) => {
      const { rest } = readStore(text, gridId, journalled);
      return rest !== null && readStore(rest, undefined, journalled).damage.length > 0 ? [rest] : [];
    });
    if (left.length === 0) localStorage.removeItem(COPIES_KEY);
    else localStorage.setItem(COPIES_KEY, JSON.stringify(left));
    logger.warn("alerts", `[LiveGrid] Unreadable stored fills were discarded for grid ${gridId}`);
    return true;
  } catch (e) {
    logger.error("alerts", "[LiveGrid] The unreadable fills could not be discarded", e);
    return false;
  }
}

/**
 * The fill marks on the device. A damaged text is set aside before the engine
 * rewrites it; while that fails, nothing is written over it.
 */
export function fillMarksStore(storage: Storage): FillMarksStore {
  return {
    read: () => asRecord(storage.getItem(MARKS_KEY) ?? "{}") ?? {},
    write: (all) => {
      const before = storage.getItem(MARKS_KEY);
      if (before !== null && readStore(before, undefined, journalOnDevice()).damage.length > 0) {
        const raw = storage.getItem(COPIES_KEY);
        const kept: unknown = raw === null ? [] : JSON.parse(raw);
        // Copies that cannot be read are never replaced: the write fails instead.
        if (!Array.isArray(kept)) throw new Error("The set-aside fill marks cannot be read");
        if (!kept.includes(before)) storage.setItem(COPIES_KEY, JSON.stringify([...kept, before]));
      }
      storage.setItem(MARKS_KEY, JSON.stringify(all));
    },
  };
}
