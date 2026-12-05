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
 * FEAT-0879 stage 3b (H3) — reading the venue's book into the cache.
 *
 * The cache starts unreadable and turns stale after a gap, a refusal or an
 * order nobody owns; nothing is placed until it was read again. The pending
 * list alone cannot recover a gap: an order that filled while nobody listened
 * is no longer pending, so it would simply vanish and its fill with it. Every
 * resting grid order missing from the list is therefore asked for by id.
 */

import { gridClientIdOf } from "./liveGridVenue";
import { isResting, type LiveBookOrder, type LiveBookPosition } from "./liveGridBook";
import type { LiveVenueBook, VenueSnapshot } from "./liveVenueBook";
import { Decimal } from "decimal.js";
import { tradesSummary, type VenueTrade } from "./liveGridVenueReads";

export interface VenueReadPorts {
  /** The account's pending orders, as the venue lists them now. */
  pendingOrders: () => Promise<readonly LiveBookOrder[]>;
  positions: () => Promise<readonly LiveBookPosition[]>;
  /** One order's final state; `null` when the venue does not know it. */
  orderDetail: (orderId: string) => Promise<LiveBookOrder | null>;
  /**
   * Review #3 — the trades of one order, for a fill the detail does not price
   * (a market close). Absent, such a fill stays unpriced and the book owed.
   */
  orderTrades?: (orderId: string, side: "BUY" | "SELL") => Promise<readonly VenueTrade[]>;
  /** BUG-0883 — the trader's word that an order without an answer no longer rests. */
  confirmedGone?: (orderId: string) => boolean;
  /** The size already booked for an order, which its trades must at least prove. */
  bookedQty?: (orderId: string) => string;
}

/**
 * BUG-0883 — resting grid orders that left the pending list and whose detail
 * the venue does not give. Their fate is unknown, so the book stays owed
 * until the venue answers or the trader confirms them.
 */
export class UnsettledOrdersError extends Error {
  constructor(
    readonly orders: readonly LiveBookOrder[],
    cause?: unknown,
  ) {
    super(`order-detail-missing:${orders.map((order) => order.orderId).join(",")}`, { cause });
  }
}

const positiveOrNull = (raw: string | undefined): Decimal | null => {
  if (raw === undefined || raw === "") return null;
  try {
    const value = new Decimal(raw);
    return value.isFinite() && value.gt(0) ? value : null;
  } catch {
    return null;
  }
};

/**
 * A filled order with neither an average nor a limit price, priced by its own
 * trades — only when they cover the whole fill, since part of a fill priced is
 * not its price.
 */
async function priceByTrades(
  order: LiveBookOrder,
  orderTrades: VenueReadPorts["orderTrades"],
): Promise<LiveBookOrder> {
  const filled = positiveOrNull(order.filledQty);
  if (filled === null || orderTrades === undefined) return order;
  if (positiveOrNull(order.avgPrice) !== null || positiveOrNull(order.price) !== null) return order;
  const summary = tradesSummary(await orderTrades(order.orderId, order.side));
  if (summary === null || !summary.qty.eq(filled)) return order;
  return { ...order, avgPrice: summary.price.toString(), fee: summary.fee.toString() };
}

/**
 * BUG-0883 — an order the trader confirmed as gone: what its trades prove is
 * booked as filled, the rest counts as cancelled. Trades that cannot be read,
 * name another order or prove less than was already booked settle nothing.
 */
async function settleByTrades(
  order: LiveBookOrder,
  orderTrades: VenueReadPorts["orderTrades"],
  booked: string,
): Promise<LiveBookOrder> {
  // Not an `UnsettledOrdersError`: that one would keep the trader's word.
  if (orderTrades === undefined) throw new Error(`order-trades-unavailable:${order.orderId}`);
  const trades = await orderTrades(order.orderId, order.side);
  if (trades.some((trade) => trade.orderId !== order.orderId)) {
    throw new Error(`order-trades-foreign:${order.orderId}`);
  }
  const summary = tradesSummary(trades);
  const filled = summary?.qty ?? new Decimal(0);
  // The cached row may lag what the channel already booked.
  if (filled.lt(Decimal.max(order.filledQty || "0", booked))) throw new Error(`order-trades-short:${order.orderId}`);
  if (summary === null) return { ...order, filledQty: "0", status: "CANCELED" };
  return {
    ...order,
    filledQty: filled.toString(),
    avgPrice: summary.price.toString(),
    fee: summary.fee.toString(),
    ...(summary.at > 0 ? { updatedAt: summary.at } : {}),
    status: filled.gte(order.qty) ? "FILLED" : "CANCELED",
  };
}

export async function readVenueSnapshot(
  cached: readonly LiveBookOrder[],
  ports: VenueReadPorts,
): Promise<VenueSnapshot> {
  const [pending, positions] = await Promise.all([ports.pendingOrders(), ports.positions()]);
  const listed = new Set(pending.map((order) => order.orderId));
  const vanished = cached.filter(
    (order) =>
      isResting(order) &&
      !listed.has(order.orderId) &&
      order.clientId !== undefined &&
      gridClientIdOf(order.clientId) !== null,
  );
  const unsettled: LiveBookOrder[] = [];
  let failure: unknown;
  const answers = await Promise.all(
    vanished.map(async (order) => {
      let detail: LiveBookOrder | null = null;
      try {
        detail = await ports.orderDetail(order.orderId);
      } catch (error) {
        failure = error;
      }
      if (detail !== null) return priceByTrades(detail, ports.orderTrades);
      if (ports.confirmedGone?.(order.orderId)) {
        return settleByTrades(order, ports.orderTrades, ports.bookedQty?.(order.orderId) ?? "0");
      }
      // Without it the fill (or the cancel) stays unknown, and a book that
      // guesses either way places against a ladder that is not there.
      unsettled.push(order);
      return null;
    }),
  );
  if (unsettled.length > 0) throw new UnsettledOrdersError(unsettled, failure);
  const finals = answers.filter((order) => order !== null);
  return { orders: [...pending, ...finals], positions };
}

export interface VenueReconciler {
  /**
   * Reads the venue when the book owes a read; `true` once the book is
   * current. Concurrent callers share one read.
   */
  ensure(): Promise<boolean>;
  /** BUG-0883 — the orders whose unknown fate keeps the book owed. */
  unsettled(): readonly LiveBookOrder[];
  /**
   * The trader's word for one of them; the next read settles it by its trades.
   * A settlement that fails, or an account switch, spends the word.
   */
  confirmGone(orderId: string): void;
}

export function createVenueReconciler(
  book: Pick<
    LiveVenueBook,
    "orders" | "applySnapshot" | "needsReconcile" | "beginRead" | "abortRead" | "accountEpoch" | "bookedQty"
  >,
  ports: VenueReadPorts,
  onError: (error: unknown) => void = () => undefined,
): VenueReconciler {
  let running: Promise<boolean> | null = null;
  let unsettled: readonly LiveBookOrder[] = [];
  let unsettledAt = 0;
  // Order id to the account epoch it was confirmed in.
  const confirmed = new Map<string, number>();
  const named = (): readonly LiveBookOrder[] => (book.accountEpoch() === unsettledAt ? unsettled : []);

  const run = async (): Promise<boolean> => {
    book.beginRead();
    const epoch = book.accountEpoch();
    try {
      const snapshot = await readVenueSnapshot(book.orders(), {
        ...ports,
        confirmedGone: (orderId) => confirmed.get(orderId) === epoch,
        bookedQty: (orderId) => book.bookedQty(orderId),
      });
      const applied = book.applySnapshot(snapshot);
      confirmed.clear();
      if (applied) unsettled = [];
      return applied;
    } catch (error) {
      book.abortRead();
      // Any other failure says nothing new about the orders already named.
      if (error instanceof UnsettledOrdersError) {
        unsettled = error.orders;
        unsettledAt = epoch;
      } else {
        confirmed.clear();
      }
      // The book stays owed: placements remain refused until a read lands.
      onError(error);
      return false;
    }
  };

  return {
    unsettled: named,
    confirmGone(orderId) {
      if (named().some((order) => order.orderId === orderId)) confirmed.set(orderId, unsettledAt);
    },
    ensure() {
      if (running !== null) return running;
      if (!book.needsReconcile()) return Promise.resolve(true);
      running = run().finally(() => {
        running = null;
      });
      return running;
    },
  };
}
