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
import { fundingFigure } from "../../lib/calculators/gridRunFunding";

import type { NormalizedOrder, NormalizedPosition } from "../../types/exchange";
import type { OMSPosition } from "../omsTypes";
import { PENDING_ORDERS_PAGE } from "../../utils/exchange/venueQueries";
import type { LiveBookOrder } from "./liveGridBook";
import { parseTimestamp } from "../../utils/utils";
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

/** How many orders a page repeats of the one before, which shows that none was missed between them. */
const PENDING_PAGE_OVERLAP = 10;
/** Reads of a list that moved too far between two pages, before it counts as unread. */
const MAX_PENDING_READS = 3;

const positive = (value: string | undefined): string | undefined => {
  if (value === undefined || value.trim() === "") return undefined;
  try {
    const parsed = new Decimal(value);
    return parsed.isFinite() && parsed.gt(0) ? value : undefined;
  } catch {
    return undefined;
  }
};

function liveOrderSide(raw: unknown): "BUY" | "SELL" {
  if (typeof raw !== "string") throw new Error("order-side-unknown");
  const upper = raw.trim().toUpperCase();
  if (upper === "BUY" || upper === "SELL") return upper;
  throw new Error("order-side-unknown");
}

export function liveBookOrderOf(order: NormalizedOrder): LiveBookOrder {
  const slot = order.clientId === undefined ? null : gridClientIdOf(order.clientId);
  const side = liveOrderSide(order.side);
  const avgPrice = positive(order.avgPrice);
  return {
    orderId: order.orderId,
    ...(order.clientId !== undefined ? { clientId: order.clientId } : {}),
    symbol: order.symbol,
    side,
    // Grid orders carry their leg in `clientId`; Bitunix `get_pending_orders`
    // does not document `tradeSide` (07_trade.md), and we do not invent
    // undocumented wire fields (BUG-0001). Non-grid REST closes echoed with
    // `reduceOnly: false` therefore have `isClosing() === false` and
    // conservatively trigger `directionConflict` until filled or cancelled
    // (intentional fail-closed trade-off; no money risk).
    ...(slot !== null ? { tradeSide: slot.leg === "open" ? "OPEN" : "CLOSE" } : {}),
    reduceOnly: order.reduceOnly === true,
    qty: order.amount,
    ...(order.price !== null ? { price: order.price } : {}),
    filledQty: order.filled,
    ...(avgPrice !== undefined ? { avgPrice } : {}),
    // The venue may date in seconds; the book compares this with Date.now.
    ...(typeof order.mtime === "number" && order.mtime > 0
      ? { updatedAt: parseTimestamp(order.mtime) }
      : {}),
    fee: order.fee,
    status: STATUS[order.status.toUpperCase()] ?? "NEW",
  };
}

/**
 * Reads every page of the account's pending orders, each order once.
 *
 * The venue counts `skip` from the newest order, so one that ends between two
 * pages moves the rest up and the next page would start too late (BUG-1036).
 * If a page repeats an order already read, no ended order opened a gap; if it
 * repeats none, one may have, and the list is read again. An order placed
 * after the first page was read can be missing: its push or the next read
 * brings it.
 */
export async function readAllPendingOrders(
  readPage: (skip: number) => Promise<readonly NormalizedOrder[]>,
): Promise<NormalizedOrder[]> {
  for (let attempt = 0; attempt < MAX_PENDING_READS; attempt += 1) {
    const all = await readJoinedPages(readPage);
    if (all !== null) return all;
  }
  throw new Error("pending-orders-moved");
}

/** `null` when two pages do not join. */
async function readJoinedPages(
  readPage: (skip: number) => Promise<readonly NormalizedOrder[]>,
): Promise<NormalizedOrder[] | null> {
  const all = new Map<string, NormalizedOrder>();
  for (let page = 0; page < MAX_PENDING_PAGES; page += 1) {
    const orders = await readPage(page * (PENDING_ORDERS_PAGE - PENDING_PAGE_OVERLAP));
    if (page > 0 && !orders.some((order) => all.has(order.orderId))) return null;
    for (const order of orders) all.set(order.orderId, order);
    if (orders.length < PENDING_ORDERS_PAGE) return [...all.values()];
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
    marginModeKnown: /^(cross|crossed|isolat)/i.test(position.marginMode ?? ""),
    liquidationPrice: optionalDecimal(position.liquidationPrice),
    margin: optionalDecimal(position.margin),
    markPrice: optionalDecimal(position.markPrice),
    positionId: position.positionId,
    // FEAT-0904: the venue's cumulative funding for this position, kept
    // apart from the unrealised PnL it is not part of.
    funding: optionalDecimal(position.funding),
    lastUpdated: now,
  };
}

/** How long a pushed size outweighs a read that contradicts it (BUG-1037). */
export const POSITION_PUSH_TRUST_MS = 5_000;

/**
 * Makes the OMS hold what the venue's read holds: every listed position is
 * written, and one the venue no longer lists is dropped. The private stream
 * keeps it current from here; it says nothing about what is gone.
 *
 * BUG-1037: a read answered right after a fill may still lag behind the push
 * that announced it. A position pushed moments ago is therefore kept over a
 * read that contradicts it. A read requested later than that is the venue's
 * word again. Returns the symbols that stay open that way; the caller reads
 * again.
 */
export function syncOmsPositions(
  fresh: readonly OMSPosition[],
  current: readonly OMSPosition[],
  oms: {
    update: (position: OMSPosition) => void;
    remove: (symbol: string, side: "long" | "short") => void;
  },
  requestedAt: number = Date.now(),
): string[] {
  const keyOf = (p: OMSPosition) => `${p.symbol}:${p.side}`;
  const listed = new Map(fresh.map((p) => [keyOf(p), p]));
  const lagging = new Map<string, string>();
  const laggingIds = new Set<string>();
  for (const position of current) {
    const read = listed.get(keyOf(position));
    const agrees =
      read !== undefined &&
      read.amount.eq(position.amount) &&
      (position.positionId === undefined || read.positionId === position.positionId);
    if (!agrees && position.pushedAt !== undefined && requestedAt - position.pushedAt < POSITION_PUSH_TRUST_MS) {
      lagging.set(keyOf(position), position.symbol);
      if (position.positionId !== undefined) laggingIds.add(position.positionId);
    } else if (read === undefined) {
      oms.remove(position.symbol, position.side);
    }
  }
  for (const position of fresh) {
    // A position that turned is still listed on its old side: never hold both.
    const outdated = position.positionId !== undefined && laggingIds.has(position.positionId);
    if (!outdated && !lagging.has(keyOf(position))) oms.update(position);
  }
  return [...new Set(lagging.values())];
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
/**
 * What is known about the trades being read, when the venue leaves their
 * side out (review 2, N10: the documented example has none).
 */
export interface TradeSideHint {
  /** The trades of one order: all of them were made at its side. */
  orderSide?: "BUY" | "SELL";
  /** The trades of one position: opening it, or closing it. */
  positionSide?: "long" | "short";
}

/**
 * A trade's side: the venue's own when it names one; otherwise only what
 * proves it — the order it belongs to, a grid order's leg, a reduce-only
 * close of the position, or an opportunistic `tradeSide` fallback when a
 * venue supplies it (note: `get_history_trades` in `docs/bitunix-api/07_trade.md`
 * does not document `tradeSide`, so when omitted live this still fails closed
 * with `trades-side-unknown`). `reduceOnly: true` always wins over `tradeSide`
 * so a closing fill can never be flipped into an opening.
 */
function tradeSide(row: Record<string, unknown>, hint: TradeSideHint | undefined): "BUY" | "SELL" {
  const named = String(row.side ?? "").toUpperCase();
  if (named === "BUY" || named === "SELL") return named;
  if (named !== "") throw new Error("trades-unreadable");
  if (hint?.orderSide !== undefined) return hint.orderSide;
  if (hint?.positionSide !== undefined) {
    const opening = hint.positionSide === "long" ? "BUY" : "SELL";
    const closing = opening === "BUY" ? "SELL" : "BUY";
    const leg = typeof row.clientId === "string" ? gridClientIdOf(row.clientId)?.leg : undefined;
    if (leg === "open") return opening;
    if (leg === "close") return closing;
    if (row.reduceOnly === true) return closing;
    const ts = String(row.tradeSide ?? "").toUpperCase();
    if (ts === "OPEN") return opening;
    if (ts === "CLOSE") return closing;
  }
  throw new Error("trades-side-unknown");
}

export function venueTradesOf(json: unknown, hint?: TradeSideHint): VenueTrade[] {
  const rows = (json as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) throw new Error("trades-unreadable");
  return rows.map((row: Record<string, unknown>) => {
    if (row === null || typeof row !== "object") throw new Error("trades-unreadable");
    const side = tradeSide(row, hint);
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
 * Every trade the reader names, a page at a time by the documented `skip`
 * (review 2, N11): whether the venue's `endTime` is inclusive is not
 * documented, and a count does not depend on it. A trade that lands while
 * the pages are read pushes the list on by one, so the next page may repeat
 * one; trades are kept by id.
 */
export async function readAllTrades(
  readPage: (skip: number) => Promise<unknown>,
  hint?: TradeSideHint,
): Promise<VenueTrade[]> {
  const seen = new Map<string, VenueTrade>();
  for (let page = 0; page < MAX_TRADE_PAGES; page++) {
    const trades = venueTradesOf(await readPage(page * TRADES_PAGE), hint);
    for (const trade of trades) if (!seen.has(trade.tradeId)) seen.set(trade.tradeId, trade);
    if (trades.length < TRADES_PAGE) return [...seen.values()];
  }
  throw new Error("trades-unbounded");
}

/**
 * FEAT-0904 — the funding the position history states for one closed position;
 * `undefined` while it lists no such row or no readable figure.
 */
export function closedPositionFundingOf(
  json: unknown,
  positionId: string,
  expected?: ClosedPositionExpectation,
): string | undefined {
  const rows = (json as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) throw new Error("positions-history-unreadable");
  const row = rows.find((r: Record<string, unknown> | null) => String(r?.positionId) === positionId) as
    | { funding?: unknown; side?: unknown; ctime?: unknown; mtime?: unknown }
    | undefined;
  if (row === undefined) return undefined;
  // An id alone does not say it is this run's position: a row of the other
  // side, opened before the run or changed after it, is not taken, and neither
  // is one that does not say.
  if (expected !== undefined) {
    if (String(row.side).toLowerCase() !== expected.side) return undefined;
    const { since, until } = expected;
    if (since !== undefined && !(Number(row.ctime) >= since - CLOCK_SKEW_MS)) return undefined; // audit: safe — epoch-ms timestamp
    if (until !== undefined && !(Number(row.mtime) <= until + END_SKEW_MS)) return undefined; // audit: safe — epoch-ms timestamp
  }
  return fundingFigure(row.funding)?.toFixed();
}

/** FEAT-0904 — what the history row of a run's position must agree with. */
export interface ClosedPositionExpectation {
  side: "long" | "short";
  /** The run's start, device clock. */
  since?: number;
  /** An ended run's end, device clock. */
  until?: number;
}

/** How far the venue's and the device's clocks may differ. */
export const CLOCK_SKEW_MS = 5 * 60_000;
/** Tighter after a run's end: what the venue changes later is not the run's. */
const END_SKEW_MS = 60_000;
