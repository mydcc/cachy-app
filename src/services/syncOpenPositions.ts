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

import type { JournalEntry } from "../stores/types";

/**
 * BUG-1047 — the journal entries the history sync wrote for positions that
 * were open at the time, and what becomes of them once the venue no longer
 * lists the position.
 */

/** Without a venue position id, an open position is known by symbol and opening time. */
export const openFallbackId = (position: { symbol: string; ctime?: number }): string =>
  `OPEN-${position.symbol}-${position.ctime}`;

const isFallbackId = (tradeId: string): boolean => tradeId.startsWith("OPEN-");

/** The note the sync writes on an open position; the trader's own never matches. */
export const openPositionNote = (funding: string): string => `Open Position. Funding: ${funding}`;
const OPEN_POSITION_NOTE = /^Open Position\. Funding: -?[\d.]+$/;

/**
 * Whether the sync wrote this entry for a position of this account whose
 * result is not booked. A grid, a bot, paper trading and the trader each keep
 * their own entries. A marked entry stays one whatever its status says: a
 * status is not a result.
 */
export function awaitsResult(entry: JournalEntry, accountId: string, provider: string): boolean {
  if (entry.isManual !== false || entry.isPaper === true) return false;
  if (entry.origin === "bot" || entry.botId || entry.venuePositionId || !entry.tradeId) return false;
  // The sync recorded no account before FEAT-0026, and never a provider.
  const ours =
    entry.accountId === undefined
      ? entry.provider === undefined || entry.provider === provider
      : entry.accountId === accountId;
  return ours && (entry.status === "Open" || entry.unresolvedSince !== undefined);
}

/** The id to ask the venue for, where it named one. */
export const venuePositionIdOf = (entry: JournalEntry): string | undefined =>
  entry.tradeId === undefined || isFallbackId(entry.tradeId) ? undefined : entry.tradeId;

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
