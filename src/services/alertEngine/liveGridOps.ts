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
 * FEAT-0879 stage 3 — the live grid's own actions at the venue (ADR-0031
 * decisions 5, 9, 10 and 12). Every function here is given its I/O, so the
 * runtime and its tests decide what "cancel" or "place the stop" means.
 */

import { Decimal } from "decimal.js";

import type { GridDocument } from "../../lib/rules/types";
import type { JournalEntry } from "../../stores/types";
import { ownedRestingOrders, type LiveBookOrder } from "./liveGridBook";
import type { LiveSlotFill } from "./liveGridVenue";
import { missingVenueStops, type LiveVenueStop } from "./liveGridVenue";
import type { PlacePositionTpSlParams } from "../trade/tpSlService";

/** Decision 5 — the venue stop on one position, with what the gate checks it against. */
export interface LivePositionStop {
  symbol: string;
  positionId: string;
  side: "long" | "short";
  price: Decimal;
  /** The position's entry: the gate refuses a stop it cannot place on a side of it. */
  entryPrice: Decimal;
  /** The grid the stop protects. */
  botId: string;
}

/**
 * Review 2, N1 — the request for a live grid's venue stop. The gate refuses a
 * TP/SL without the position's side and entry, so both travel with it; a
 * stop on the mark price, as decision 5 asks.
 */
export function positionStopParams(stop: LivePositionStop): PlacePositionTpSlParams {
  return {
    symbol: stop.symbol,
    positionId: stop.positionId,
    context: { side: stop.side, entryPrice: stop.entryPrice },
    stopLoss: { price: stop.price, stopType: "MARK_PRICE" },
    auditBotId: stop.botId,
  };
}

/** One order the venue is asked to cancel, named so nothing else can be hit. */
export interface LiveCancelTarget {
  orderId: string;
  clientId?: string;
  symbol: string;
  /** The grid that owns the order. */
  botId: string;
}

export type LiveCancelFn = (
  targets: readonly LiveCancelTarget[],
) => Promise<{ failed: readonly string[] }>;

/**
 * Decision 12 — withdraw this grid's resting openings. Only its own orders
 * are named, one by one: a live grid never sends `cancel-all`, so a manual
 * order on the same symbol is never touched.
 */
export async function withdrawOpeningOrders(
  gridId: string,
  orders: readonly LiveBookOrder[],
  cancel: LiveCancelFn,
): Promise<{ cancelled: number; failed: string[] }> {
  return withdrawOwnedOrders(gridId, orders, cancel, "open");
}

/**
 * Decisions 9 and 12 — withdraw this grid's own resting orders, one by one;
 * `leg` narrows it to its openings or its closes. A stop-out takes both: a
 * closing leg left resting would trade against whatever the venue holds next.
 */
export async function withdrawOwnedOrders(
  gridId: string,
  orders: readonly LiveBookOrder[],
  cancel: LiveCancelFn,
  leg?: "open" | "close",
): Promise<{ cancelled: number; failed: string[] }> {
  const targets: LiveCancelTarget[] = ownedRestingOrders(gridId, orders, leg).map((order) => ({
    orderId: order.orderId,
    clientId: order.clientId,
    symbol: order.symbol,
    botId: gridId,
  }));
  if (targets.length === 0) return { cancelled: 0, failed: [] };
  const { failed } = await cancel(targets);
  return { cancelled: targets.length, failed: [...failed] };
}

export type LivePlaceStopFn = (stop: LiveVenueStop) => Promise<void>;

/**
 * Decision 5 — put the position stop at the grid's price stop for each side
 * that has filled without one. A refused stop is reported: its openings halt,
 * because the venue would otherwise hold an unprotected position.
 */
export async function ensureVenueStops(
  grid: GridDocument,
  placed: ReadonlySet<"long" | "short">,
  place: LivePlaceStopFn,
  rangeStop?: Decimal,
  upperRangeStop?: Decimal,
): Promise<{ placed: ("long" | "short")[]; failed: ("long" | "short")[] }> {
  const done: ("long" | "short")[] = [];
  const failed: ("long" | "short")[] = [];
  for (const stop of missingVenueStops(grid, placed, rangeStop, upperRangeStop)) {
    try {
      await place(stop);
      done.push(stop.side);
    } catch {
      // The other side is independent; it still gets its stop.
      failed.push(stop.side);
    }
  }
  return { placed: done, failed };
}

/** Everything the journal entry needs, passed in so nothing is guessed. */
export interface LiveJournalInput {
  id: string | number;
  fill: LiveSlotFill;
  grid: GridDocument;
  /** Which way the slot opened: a neutral grid fills both. */
  direction: "long" | "short";
  accountId: string;
  accountSize: Decimal;
  /** The venue fee of this fill, already in quote currency. */
  fee: Decimal;
  strategyHash: string;
  /** The venue stop of that side, when it is known. */
  stopPrice: Decimal | null;
  /** The slot's opening fill; required for a close. */
  /** The venue position the fill belongs to, when it has been seen (review #8). */
  venuePositionId?: string;
  /** The slot's opening; its `fee` is what the opening fills cost in all. */
  opening?: { price: Decimal; qty: Decimal; at: number; fee?: Decimal };
}

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Decision 10 — the entry for one live fill. Written for the venue's money,
 * not the simulator's: `isPaper` stays false so FEAT-0013's daily-loss
 * counter sees it, and the bot's attribution is recorded as a fact.
 */
export function liveGridJournalEntry(input: LiveJournalInput): JournalEntry {
  const { fill, grid, direction } = input;
  const closing = fill.leg === "close";
  const opening = input.opening;
  const entryPrice = closing && opening ? opening.price : fill.price;
  // The size of *this* fill: a partial close books its own part, not the
  // whole position (and the rest books its own later).
  const positionSize = fill.qty;
  const riskAmount = input.stopPrice
    ? entryPrice.minus(input.stopPrice).abs().times(positionSize)
    : new Decimal(0);
  const signedMove =
    direction === "long" ? fill.price.minus(entryPrice) : entryPrice.minus(fill.price);
  // Review #9: an open entry counts nothing towards the day's loss, so the
  // close carries its share of the opening fee as well as its own.
  const openingFeeShare =
    closing && opening?.fee !== undefined && opening.qty.gt(0)
      ? opening.fee.times(positionSize).div(opening.qty)
      : new Decimal(0);
  const fees = closing ? input.fee.plus(openingFeeShare) : input.fee;
  const realizedPnl = closing ? signedMove.times(positionSize).minus(fees) : new Decimal(0);
  const base: JournalEntry = {
    id: input.id,
    date: iso(closing && opening ? opening.at : fill.at),
    entryDate: iso(closing && opening ? opening.at : fill.at),
    symbol: grid.symbol,
    tradeType: direction,
    status: closing ? (realizedPnl.gt(0) ? "Won" : realizedPnl.lt(0) ? "Lost" : "Closed") : "Open",
    accountSize: input.accountSize,
    riskPercentage: input.accountSize.gt(0) ? riskAmount.div(input.accountSize).times(100) : new Decimal(0),
    leverage: new Decimal(grid.leverage ?? "1"),
    fees,
    entryPrice,
    stopLossPrice: input.stopPrice ?? new Decimal(0),
    totalRR: riskAmount.gt(0) ? realizedPnl.div(riskAmount) : new Decimal(0),
    totalNetProfit: realizedPnl,
    riskAmount,
    totalFees: fees,
    entryFee: closing ? undefined : input.fee,
    exitFee: closing ? input.fee : undefined,
    entryFeeType: closing ? undefined : "taker",
    exitFeeType: closing ? "taker" : undefined,
    maxPotentialProfit: new Decimal(0),
    notes: "",
    targets: [],
    calculatedTpDetails: [],
    positionSize,
    origin: "bot",
    botId: grid.id,
    ruleId: grid.id,
    strategyHash: input.strategyHash,
    accountId: input.accountId,
    provider: "bitunix",
    timeframe: grid.evaluation_timeframe,
    // Not a history-sync import: Cachy writes this from the venue's fill
    // report. `isManual: false` is the sync's mark — it would make the day's
    // loss counter demand a same-day sync before any opening, and the next
    // sync would delete this row while it is still open.
    isManual: true,
    isPaper: false,
    ...(input.venuePositionId !== undefined ? { venuePositionId: input.venuePositionId } : {}),
  };
  if (!closing) return base;
  return {
    ...base,
    exitPrice: fill.price,
    exitDate: iso(fill.at),
    realizedPnl,
    exitOrigin: "bot",
  };
}
