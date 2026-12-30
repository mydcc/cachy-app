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
  avgPrice?: string | number;
  averagePrice?: string | number;
  slPrice?: string | number;
  ctime?: number;
  createTime?: number;
  mtime?: number;
}

export interface EntryStopOutcome {
  stop: Decimal | undefined;
  /** An entry order carried a stop that could not be assigned to this position. */
  unassigned: boolean;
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

/** Whether the order names a stop at all. An unreadable one counts, a zero in any spelling does not. */
const hasPresentStop = (o: EntryOrder): boolean => !/^-?0*\.?0*$/.test(String(o.slPrice ?? "").trim());

/**
 * BUG-1045 — the stop the entry order itself carried, the only one that counts
 * for R. A stop read later cannot: it can be moved in place. `completeFrom` is
 * the time from which no order of the list is missing. Unknown rather than
 * guessed: a wrong stop makes a wrong R that looks like a measured one.
 */
export function entryStopOutcomeOf(
  orders: readonly EntryOrder[],
  position: EnteredPosition,
  completeFrom: number,
): EntryStopOutcome {
  const { side, openedAt, entryPrice, positionId } = position;
  if (side === undefined || openedAt <= 0 || entryPrice === undefined) {
    // Nothing to match by; an order that names the position still says there was a stop.
    const named = orders.some((o) => positionId && String(o.positionId) === String(positionId) && hasPresentStop(o));
    return { stop: undefined, unassigned: named };
  }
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
  // What it filled at; a market order names no other price.
  const filledAt = (o: EntryOrder) => priceOf(o.avgPrice, o.averagePrice, o.price);
  // One without any price could be the order as well as one that matches.
  // Where the position names no id, an order that names one is a candidate too.
  const rivals = opening.filter((o) => (!positionId || !o.positionId) && (filledAt(o)?.eq(entryPrice) ?? true));
  const [only] = rivals;
  const alike =
    rivals.length === 1 &&
    filledAt(only) !== undefined &&
    // An order missing from the list could be the other candidate.
    parseTimestamp(only.ctime ?? only.createTime) >= completeFrom
      ? rivals
      : [];
  // Without a link only a single order that matches counts.
  const candidates = linked.length > 0 ? linked : alike;
  const near = candidates.length > 0 ? candidates : rivals;
  const stops = candidates.map((o) => priceOf(o.slPrice));
  const [stop] = stops;
  // The venue takes no entry stop beyond the entry; one read so is not this trade's.
  const taken =
    stop !== undefined &&
    stops.every((other) => other?.eq(stop)) &&
    (side === "long" ? stop.lt(entryPrice) : stop.gt(entryPrice));
  return {
    stop: taken ? stop : undefined,
    unassigned: !taken && near.some(hasPresentStop),
  };
}

export function entryStopOf(
  orders: readonly EntryOrder[],
  position: EnteredPosition,
  completeFrom: number,
): Decimal | undefined {
  return entryStopOutcomeOf(orders, position, completeFrom).stop;
}
