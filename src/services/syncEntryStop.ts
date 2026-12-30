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

import type { Decimal } from "decimal.js";
import type { TradeDirection } from "../lib/tradeDirection";
import { parseTimestamp } from "../utils/utils";
import { priceOf } from "./syncOpenPositions";

/** A row of the venue's order history, as far as the entry stop needs it. */
export interface EntryOrder {
  symbol: string;
  side?: string;
  tradeSide?: string;
  reduceOnly?: boolean;
  status?: string;
  positionId?: string;
  price?: string | number;
  slPrice?: string | number;
  ctime?: number;
  createTime?: number;
  mtime?: number;
}

export interface EnteredPosition {
  positionId?: string;
  symbol: string;
  side: TradeDirection | undefined;
  openedAt: number;
  entryPrice: Decimal | undefined;
}

/** The order whose fill opened the position was last changed when it opened. */
const FILL_SLACK_MS = 5_000;

const FILLED = new Set(["FILLED", "PART_FILLED", "PART_FILLED_CANCELED"]);

/**
 * BUG-1045 — the stop the entry order itself carried, the only one that counts
 * for R. A stop read later cannot: it can be moved in place. `completeFrom` is
 * the time from which no order of the list is missing. Unknown rather than
 * guessed: a wrong stop makes a wrong R that looks like a measured one.
 */
export function entryStopOf(
  orders: readonly EntryOrder[],
  position: EnteredPosition,
  completeFrom: number,
): Decimal | undefined {
  const { side, openedAt, entryPrice, positionId } = position;
  if (side === undefined || openedAt <= 0 || entryPrice === undefined) return undefined;
  const entrySide = side === "long" ? "BUY" : "SELL";

  const opening = orders.filter(
    (o) =>
      o.symbol === position.symbol &&
      o.side?.toUpperCase() === entrySide &&
      o.reduceOnly !== true &&
      o.tradeSide?.toUpperCase() !== "CLOSE" &&
      FILLED.has(String(o.status).toUpperCase()) &&
      Math.abs(parseTimestamp(o.mtime) - openedAt) <= FILL_SLACK_MS,
  );
  const linked = opening.filter((o) => positionId && o.positionId && String(o.positionId) === String(positionId));
  const alike = opening.filter(
    (o) =>
      !o.positionId &&
      priceOf(o.price)?.eq(entryPrice) &&
      // An order missing from the list could be the other candidate.
      parseTimestamp(o.ctime ?? o.createTime) >= completeFrom,
  );
  // Without a link only a single order that matches counts.
  const candidates = linked.length > 0 ? linked : alike.length === 1 ? alike : [];

  const stops = candidates.map((o) => priceOf(o.slPrice));
  const [stop] = stops;
  if (stop === undefined || !stops.every((other) => other?.eq(stop))) return undefined;
  // The venue takes no entry stop beyond the entry; one read so is not this trade's.
  return (side === "long" ? stop.lt(entryPrice) : stop.gt(entryPrice)) ? stop : undefined;
}
