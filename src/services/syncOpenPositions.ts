/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { Decimal } from "decimal.js";
import { unresolvedMarkTime } from "../lib/journalEntry";
import type { JournalEntry } from "../stores/types";
import { parseTimestamp } from "../utils/utils";

/**
 * BUG-1047 — the journal entries the history sync wrote for positions that
 * were open at the time, and what becomes of them once the venue no longer
 * lists the position.
 */

/** What the venue says about a position, as far as this module reads it. */
interface VenuePosition {
  positionId?: string;
  symbol: string;
  ctime?: number;
  mtime?: number;
  entryPrice?: string | number;
  leverage?: string | number;
  unrealizedPNL?: string | number;
  funding?: string | number;
  qty?: string | number;
  size?: string | number;
}

/** Without a venue position id, an open position is known by symbol and opening time. */
export const openFallbackId = (position: { symbol: string; ctime?: number }): string =>
  `OPEN-${position.symbol}-${position.ctime}`;

/** The note the sync writes on an open position; the trader's own never matches. */
export const openPositionNote = (funding: string): string => `Open Position. Funding: ${funding}`;
const OPEN_POSITION_NOTE = /^Open Position\. Funding: -?[\d.]+$/;

/**
 * Whether the sync wrote this entry for a position of this account. A grid, a
 * bot, paper trading and the trader each keep their own entries.
 */
export function isSyncedEntry(entry: JournalEntry, accountId: string, provider: string): boolean {
  if (entry.isManual !== false || entry.isPaper === true) return false;
  if (entry.origin === "bot" || entry.botId || entry.venuePositionId || !entry.tradeId) return false;
  // The sync recorded no account before FEAT-0026, and never a provider.
  return entry.accountId === undefined
    ? entry.provider === undefined || entry.provider === provider
    : entry.accountId === accountId;
}

/** A marked entry waits for its result whatever its status says: a status is not a result. */
export const awaitsResult = (entry: JournalEntry): boolean =>
  entry.status === "Open" || entry.unresolvedSince !== undefined;

/** The first entry of this position; without an id, symbol and opening time have to agree. */
export function entryOf(entries: readonly JournalEntry[], position: VenuePosition): JournalEntry | undefined {
  const openedAt = parseTimestamp(position.ctime);
  const ids = [
    ...(position.positionId ? [String(position.positionId)] : []),
    ...(openedAt > 0 ? [openFallbackId(position)] : []),
  ];
  return (
    entries.find(({ tradeId }) => ids.includes(String(tradeId))) ??
    (position.positionId || openedAt <= 0
      ? undefined
      : entries.find((e) => e.symbol === position.symbol && Date.parse(e.entryDate ?? e.date) === openedAt))
  );
}

/**
 * Whether the trader entered a result since `before` was read. Setting only
 * the status leaves the last figure from while the position was open.
 */
export const settledByHand = (before: JournalEntry, now: JournalEntry): boolean =>
  !awaitsResult(now) &&
  (before.unresolvedSince !== undefined ||
    !new Decimal(now.totalNetProfit ?? 0).eq(before.totalNetProfit ?? 0));

/** A second entry of a position whose result another entry holds: kept, but it counts nothing. */
export const closedElsewhere = (entry: JournalEntry): JournalEntry => ({
  ...entry,
  status: "Closed",
  totalNetProfit: new Decimal(0),
  resultInCloseRow: true,
  unresolvedSince: undefined,
});

/** Whether the venue says when it closed. A guessed day could move a loss out of today's limit. */
export const namesCloseTime = (closed: VenuePosition): boolean => parseTimestamp(closed.mtime) > 0;

/**
 * The entry of a position the venue still lists, with its live figures. One
 * closed by hand opens again: beside a closed status the live figure would
 * count as its result, and the real one would find the position booked.
 */
export function refreshOpenEntry(entry: JournalEntry, position: VenuePosition): JournalEntry {
  const funding = new Decimal(position.funding || 0);
  const openedAt = parseTimestamp(position.ctime);
  return {
    ...entry,
    entryPrice: new Decimal(position.entryPrice || 0),
    leverage: new Decimal(position.leverage || 0),
    totalNetProfit: new Decimal(position.unrealizedPNL || 0),
    positionSize: new Decimal(position.qty || position.size || 0),
    totalFees: funding.abs(),
    fundingFee: funding,
    ...(entry.status === "Open" && entry.unresolvedSince === undefined
      ? {}
      : {
          status: "Open" as const,
          date: openedAt > 0 ? new Date(openedAt).toISOString() : (entry.entryDate ?? entry.date),
          exitDate: undefined,
          resultInCloseRow: undefined,
          unresolvedSince: undefined,
        }),
  };
}

/** What the history route accepts as a position id; an imported entry can carry anything. */
const POSITION_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The venue takes ten reads a second per account, and a live grid shares them. */
const READ_PACE_MS = 150;
const READ_BUDGET_MS = 60_000;
const MAX_FAILED_READS = 3;
const ASK_AGAIN_MS = 7 * 24 * 3600 * 1000;

/** A result the venue has not named within a week is the trader's to enter. */
export function stillAsked(entry: JournalEntry, now = Date.now()): boolean {
  const markedAt = unresolvedMarkTime(entry);
  return markedAt === null || now - markedAt < ASK_AGAIN_MS;
}

/**
 * Asks the venue for each closed position by its id, one after the other.
 * Entries not asked before come first, then the latest opened. `complete` is
 * false when a read failed or time ran out; what is missing then stays
 * unresolved.
 */
export async function readClosedPositions<T>(
  open: readonly JournalEntry[],
  read: (positionId: string) => Promise<T | undefined>,
  hooks: { current: () => boolean; progress: (done: number, total: number) => void },
): Promise<{ closed: T[]; complete: boolean }> {
  const asked = open
    .filter((entry) => {
      const id = String(entry.tradeId);
      return stillAsked(entry) && POSITION_ID.test(id) && !id.startsWith("OPEN-");
    })
    .sort((a, b) => {
      const asked = (entry: JournalEntry) => (entry.unresolvedSince === undefined ? 0 : 1);
      return asked(a) - asked(b) || Date.parse(b.date) - Date.parse(a.date);
    });
  const closed: T[] = [];
  const deadline = Date.now() + READ_BUDGET_MS;
  let failed = 0;
  for (const [index, entry] of asked.entries()) {
    if (index > 0) await new Promise((r) => setTimeout(r, READ_PACE_MS));
    if (!hooks.current() || Date.now() > deadline) return { closed, complete: false };
    hooks.progress(index, asked.length);
    try {
      const answer = await read(String(entry.tradeId));
      if (answer !== undefined) closed.push(answer);
    } catch (e) {
      console.warn("[Sync] A closed position could not be read; its entry stays unresolved", e);
      failed += 1;
      if (failed >= MAX_FAILED_READS) break;
    }
  }
  return { closed, complete: failed === 0 };
}

/** The open entry as the closed trade: the venue's figures, the trader's own words and settings. */
export function closeOpenEntry(open: JournalEntry, closed: JournalEntry): JournalEntry {
  const ownTimeframe = open.timeframe !== undefined && open.timeframe !== closed.timeframe;
  return {
    ...open,
    ...closed,
    id: open.id,
    notes: OPEN_POSITION_NOTE.test(open.notes ?? "") ? closed.notes : open.notes,
    tags: open.tags,
    targets: open.targets,
    calculatedTpDetails: open.calculatedTpDetails,
    accountSize: open.accountSize,
    riskPercentage: open.riskPercentage,
    fees: open.fees,
    maxPotentialProfit: open.maxPotentialProfit,
    // An ATR belongs to its timeframe (ADR-0034): the sync's own is dropped with it.
    ...(ownTimeframe ? { timeframe: open.timeframe, atrValue: open.atrValue } : {}),
    unresolvedSince: undefined,
  };
}
