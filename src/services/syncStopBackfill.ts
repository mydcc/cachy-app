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
 * BUG-1045 — the stops of a closed synced entry that were not there when it was
 * imported. The sync skips positions it has booked, so this is its own step.
 * Only absent stops are filled; a stored one is never replaced.
 */

import { Decimal } from "decimal.js";
import type { JournalEntry } from "../stores/types";
import { directionOfSide } from "../lib/tradeDirection";
import { endedStopOf, type TpSlStopRow } from "./syncCurrentStop";
import { entryStopOf, type EntryOrder } from "./syncEntryStop";
import { awaitsResult, priceOf, riskFigures } from "./syncOpenPositions";

interface OrderLists {
  trade: { orders: object[]; completeFrom: number };
  tpsl: { orders: object[]; completeFrom: number };
}

/** The entry with what the lists can add to it, or `undefined` when that is nothing. */
export function backfillStops(entry: JournalEntry, lists: OrderLists): JournalEntry | undefined {
  // Entries from before `resultIsNet` hold other figures (FEAT-1051). One whose
  // result sits elsewhere measures none, and only a position id names a position.
  const positionId = String(entry.tradeId ?? "");
  if (awaitsResult(entry) || entry.resultIsNet !== true || entry.resultInCloseRow === true) return undefined;
  if (positionId === "" || positionId.startsWith("OPEN-") || positionId.startsWith("HIST-")) return undefined;
  const openedAt = Date.parse(entry.entryDate ?? "");
  if (!(openedAt > 0)) return undefined;

  let filled: JournalEntry | undefined;
  const entryPrice = priceOf(entry.entryPrice);
  const size = priceOf(entry.positionSize);

  if (!priceOf(entry.stopLossPrice)) {
    const stop = entryStopOf(
      lists.trade.orders as EntryOrder[],
      { positionId, symbol: entry.symbol, side: directionOfSide(entry.tradeType), openedAt, entryPrice },
      lists.trade.completeFrom,
    );
    if (stop) {
      const figures = riskFigures(stop, entryPrice, size, new Decimal(entry.totalNetProfit ?? 0));
      filled = { ...entry, stopLossPrice: stop, ...figures };
    }
  }
  if (!priceOf(entry.currentStopPrice)) {
    const current = endedStopOf(lists.tpsl.orders as TpSlStopRow[], lists.tpsl.completeFrom, {
      positionId,
      symbol: entry.symbol,
      size,
      openedAt,
    });
    if (current.read && current.price) filled = { ...(filled ?? entry), currentStopPrice: current.price };
  }
  return filled;
}
