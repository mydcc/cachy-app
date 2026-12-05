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
 * FEAT-0879 stage 3b — the venue's REST answers in the live book's terms.
 *
 * Order fields and statuses per docs/bitunix-api/07_trade.md (Get Pending
 * Orders, Get Order Detail). A status this code does not know is read as
 * still resting: holding a slot that is free costs a missed level, freeing
 * one that is held costs a doubled order.
 */

import { Decimal } from "decimal.js";

import type { NormalizedOrder, NormalizedPosition } from "../../types/exchange";
import type { OMSPosition } from "../omsTypes";
import { PENDING_ORDERS_PAGE } from "../../utils/exchange/venueQueries";
import type { LiveBookOrder } from "./liveGridBook";
import { gridClientIdOf } from "./liveGridVenue";

const STATUS: Record<string, string> = {
  INIT: "NEW",
  NEW: "NEW",
  PART_FILLED: "PARTIALLY_FILLED",
  FILLED: "FILLED",
  CANCELED: "CANCELED",
  PART_FILLED_CANCELED: "CANCELED",
};

/** No account rests more than this many orders: a list this long is read as broken. */
const MAX_PENDING_PAGES = 20;

const positive = (value: string | undefined): string | undefined => {
  if (value === undefined || value.trim() === "") return undefined;
  try {
    const parsed = new Decimal(value);
    return parsed.isFinite() && parsed.gt(0) ? value : undefined;
  } catch {
    return undefined;
  }
};

export function liveBookOrderOf(order: NormalizedOrder): LiveBookOrder {
  const slot = order.clientId === undefined ? null : gridClientIdOf(order.clientId);
  const side = order.side.toUpperCase().includes("SELL") ? "SELL" : "BUY";
  const avgPrice = positive(order.avgPrice);
  return {
    orderId: order.orderId,
    ...(order.clientId !== undefined ? { clientId: order.clientId } : {}),
    symbol: order.symbol,
    side,
    ...(slot !== null ? { tradeSide: slot.leg === "open" ? "OPEN" : "CLOSE" } : {}),
    reduceOnly: order.reduceOnly === true,
    qty: order.amount,
    ...(order.price !== null ? { price: order.price } : {}),
    filledQty: order.filled,
    ...(avgPrice !== undefined ? { avgPrice } : {}),
    ...(typeof order.mtime === "number" && order.mtime > 0 ? { updatedAt: order.mtime } : {}),
    fee: order.fee,
    status: STATUS[order.status.toUpperCase()] ?? "NEW",
  };
}

/** Reads every page of the account's pending orders. */
export async function readAllPendingOrders(
  readPage: (skip: number) => Promise<readonly NormalizedOrder[]>,
): Promise<NormalizedOrder[]> {
  const all: NormalizedOrder[] = [];
  for (let page = 0; page < MAX_PENDING_PAGES; page += 1) {
    const orders = await readPage(page * PENDING_ORDERS_PAGE);
    all.push(...orders);
    if (orders.length < PENDING_ORDERS_PAGE) return all;
  }
  throw new Error("pending-orders-unbounded");
}

function requiredDecimal(raw: string | undefined, field: string): Decimal {
  let value: Decimal;
  try {
    value = new Decimal(raw ?? Number.NaN);
  } catch {
    throw new Error(`position-unreadable:${field}`);
  }
  if (!value.isFinite()) throw new Error(`position-unreadable:${field}`);
  return value;
}

function optionalDecimal(raw: string | undefined): Decimal | undefined {
  if (raw === undefined || raw === "") return undefined;
  try {
    const value = new Decimal(raw);
    return value.isFinite() ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * FEAT-0879 review #7 — one position as the venue's REST read states it, in
 * the OMS's shape and with the venue's own position id. A size it cannot read
 * throws: reading it as flat would hide a position from the slot check.
 */
export function omsPositionOf(position: NormalizedPosition, now: number): OMSPosition {
  const side = position.side.trim().toLowerCase();
  return {
    symbol: position.symbol,
    side: side === "short" || side === "sell" ? "short" : "long",
    amount: requiredDecimal(position.size, "size"),
    entryPrice: optionalDecimal(position.entryPrice) ?? new Decimal(0),
    unrealizedPnl: optionalDecimal(position.unrealizedPnL) ?? new Decimal(0),
    leverage: optionalDecimal(position.leverage) ?? new Decimal(0),
    marginMode: (position.marginMode || "").toLowerCase().startsWith("isolat") ? "isolated" : "cross",
    liquidationPrice: optionalDecimal(position.liquidationPrice),
    margin: optionalDecimal(position.margin),
    markPrice: optionalDecimal(position.markPrice),
    positionId: position.positionId,
    lastUpdated: now,
  };
}

/**
 * Makes the OMS hold what the venue's read holds: every listed position is
 * written, and one the venue no longer lists is dropped. The private stream
 * keeps it current from here; it says nothing about what is gone.
 */
export function syncOmsPositions(
  fresh: readonly OMSPosition[],
  current: readonly OMSPosition[],
  oms: {
    update: (position: OMSPosition) => void;
    remove: (symbol: string, side: "long" | "short") => void;
  },
): void {
  const listed = new Set(fresh.map((p) => `${p.symbol}:${p.side}`));
  for (const position of current) {
    if (!listed.has(`${position.symbol}:${position.side}`)) oms.remove(position.symbol, position.side);
  }
  for (const position of fresh) oms.update(position);
}

/**
 * FEAT-0879 review #6 — the stop-loss prices of a position's pending TP/SL
 * orders (`docs/bitunix-api/06_tp_sl.md`, Get Pending TP/SL Order). An
 * answer that is neither a list nor carries one is unread, not empty.
 */
export function positionStopPricesOf(json: unknown): Decimal[] {
  const rows = Array.isArray(json)
    ? json
    : json !== null && typeof json === "object" && Array.isArray((json as { rows?: unknown }).rows)
      ? (json as { rows: unknown[] }).rows
      : null;
  if (rows === null) throw new Error("position-stops-unreadable");
  const prices: Decimal[] = [];
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const sl = optionalDecimal(String((row as { slPrice?: unknown }).slPrice ?? ""));
    if (sl !== undefined && sl.gt(0)) prices.push(sl);
  }
  return prices;
}


/** FEAT-0879 review #3/#5 — one fill as the venue's trade history states it. */
export interface VenueTrade {
  tradeId: string;
  orderId: string;
  /** The order's own `clientId`; absent for an order Cachy did not name (a venue stop). */
  clientId?: string;
  side: "BUY" | "SELL";
  qty: Decimal;
  price: Decimal;
  /** The fee the venue charged for this trade, in quote. */
  fee: Decimal;
  at: number;
  reduceOnly?: boolean;
}

function tradeDecimal(raw: unknown): Decimal {
  try {
    const value = new Decimal(String(raw ?? ""));
    if (value.isFinite()) return value;
  } catch {
    // Falls through to the refusal below.
  }
  throw new Error("trades-unreadable");
}

/**
 * The trades in an `/api/sync` answer. Anything it cannot read refuses the
 * whole answer: a trade read as absent would price a close at the wrong price
 * or not book it at all.
 */
export function venueTradesOf(json: unknown): VenueTrade[] {
  const rows = (json as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) throw new Error("trades-unreadable");
  return rows.map((row: Record<string, unknown>) => {
    const side = String(row?.side ?? "").toUpperCase();
    if (side !== "BUY" && side !== "SELL") throw new Error("trades-unreadable");
    const qty = tradeDecimal(row.qty);
    const price = tradeDecimal(row.price);
    if (!qty.gt(0) || !price.gt(0)) throw new Error("trades-unreadable");
    const clientId = typeof row.clientId === "string" && row.clientId !== "" ? row.clientId : undefined;
    const at = Number(row.ctime); // audit: safe — a timestamp, not money
    return {
      tradeId: String(row.tradeId ?? ""),
      orderId: String(row.orderId ?? ""),
      ...(clientId !== undefined ? { clientId } : {}),
      side,
      qty,
      price,
      // A cost however the venue signs it (review 2, N9), as the history sync reads it.
      fee: row.fee === undefined || row.fee === "" ? new Decimal(0) : tradeDecimal(row.fee).abs(),
      at: Number.isFinite(at) ? at : 0,
      ...(typeof row.reduceOnly === "boolean" ? { reduceOnly: row.reduceOnly } : {}),
    };
  });
}

/** The size-weighted price, total fee and last time of some trades; `null` for none. */
export function tradesSummary(
  trades: readonly VenueTrade[],
): { qty: Decimal; price: Decimal; fee: Decimal; at: number } | null {
  if (trades.length === 0) return null;
  let qty = new Decimal(0);
  let notional = new Decimal(0);
  let fee = new Decimal(0);
  let at = 0;
  for (const trade of trades) {
    qty = qty.plus(trade.qty);
    notional = notional.plus(trade.qty.times(trade.price));
    fee = fee.plus(trade.fee);
    at = Math.max(at, trade.at);
  }
  return { qty, price: notional.div(qty), fee, at };
}

/** The venue's page size for trades (`docs/bitunix-api/07_trade.md`: max 100). */
const TRADES_PAGE = 100;
/** Beyond this many pages a position's history is not read whole, and not guessed. */
const MAX_TRADE_PAGES = 20;

/**
 * Every trade the reader names, walked back by time from the newest: the
 * venue lists at most a page, newest first. A page boundary inside one
 * millisecond is read again and de-duplicated by trade id.
 */
export async function readAllTrades(
  readPage: (endTime?: number) => Promise<unknown>,
): Promise<VenueTrade[]> {
  const seen = new Map<string, VenueTrade>();
  let endTime: number | undefined;
  for (let page = 0; page < MAX_TRADE_PAGES; page++) {
    const trades = venueTradesOf(await readPage(endTime));
    let added = 0;
    for (const trade of trades) {
      if (seen.has(trade.tradeId)) continue;
      seen.set(trade.tradeId, trade);
      added++;
    }
    if (trades.length < TRADES_PAGE) return [...seen.values()];
    // A full page that added nothing cannot move further back.
    if (added === 0) throw new Error("trades-unbounded");
    endTime = Math.min(...trades.map((t) => t.at));
  }
  throw new Error("trades-unbounded");
}
