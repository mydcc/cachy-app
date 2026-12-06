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
 * FEAT-0879 stage 3 — the venue's book, cached (ADR-0031 decision 8).
 *
 * The private `order` channel keeps the cache fresh; REST is the truth after
 * a gap, a restart, a refusal or a rate-limit answer. Until the first read
 * the book is unreadable, and nothing is placed on it: an empty cache that
 * looks like "no orders" is how a grid would open a second ladder.
 */

import type { LiveBookOrder, LiveBookPosition } from "./liveGridBook";
import { logger } from "../logger";
import type { ReboundFill } from "./liveGridVenue";
import {
  type FillMarksStore,
  createLiveFillBook,
  gridClientIdOf,
  type LiveSlotFill,
  type VenueOrderEvent,
} from "./liveGridVenue";

export interface VenueSnapshot {
  orders: readonly LiveBookOrder[];
  positions: readonly LiveBookPosition[];
}

/** What the channel says about one order; a fill is booked off the cumulative size. */
export interface VenueOrderMessage extends VenueOrderEvent {
  symbol: string;
  side: "BUY" | "SELL";
  tradeSide?: "OPEN" | "CLOSE";
  reduceOnly?: boolean;
  qty: string;
  price?: string;
}

export type OrderMessageResult = "applied" | "ignored" | "unaccounted";

export interface LiveVenueBook {
  /** `false` when the read was dropped: it began under another account session. */
  applySnapshot(snapshot: VenueSnapshot): boolean;
  applyOrderMessage(message: VenueOrderMessage): OrderMessageResult;
  drainFills(gridId: string, account?: string): LiveSlotFill[];
  /** BUG-0888 — see `LiveFillBook.takeRebound`. */
  takeReboundFills(gridId: string, previous: string | undefined, bound: string): ReboundFill[];
  /** BUG-0885 — a drained fill is journalled on the device. */
  settleFill(fill: LiveSlotFill): void;
  /** BUG-0885 — the runtime has a fill the journal still lacks. */
  markFillDelivered(fill: LiveSlotFill): void;
  /** Whether `drainFills` with the same arguments would hand out a fill. */
  hasQueuedFills(gridId: string, account?: string): boolean;
  /** The grid's fills not yet settled, as this page remembers them. */
  unsettledFills(gridId: string): LiveSlotFill[];
  /**
   * An order the venue just accepted, listed from its answer: the channel's
   * echo comes later, and a pass in between would place the slot again.
   */
  notePlaced(message: VenueOrderMessage): void;
  orders(): readonly LiveBookOrder[];
  positions(): readonly LiveBookPosition[];
  /** `true` until the first read, and after a gap until the next one. */
  bookUnreadable(): boolean;
  needsReconcile(): boolean;
  /** BUG-0889 — see `LiveFillBook.unreadableFor`. */
  fillsUnreadable(gridId: string): boolean;
  markGap(): void;
  markRefused(): void;
  markRateLimited(): void;
  /**
   * A REST read starts. What the channel reports until the snapshot lands is
   * newer than that snapshot, so it is replayed over it rather than lost.
   */
  beginRead(): void;
  /** The read failed: stop holding messages for a snapshot that won't come. */
  abortRead(): void;
  /** BUG-0884 — changes with every account switch or session rotation. */
  accountEpoch(): number;
  /** The cumulative size already booked for an order. */
  bookedQty(orderId: string): string;
}

/** The venue reports a cumulative filled quantity; this keeps the last one. */
const cumulativeOf = (orders: readonly LiveBookOrder[], orderId: string): string | undefined => {
  const match = orders.find((order) => order.orderId === orderId);
  return match === undefined ? undefined : (match.filledQty ?? "0");
};

/**
 * `now` dates a fill recovered from a read that names no change time: the
 * arrival is at or after the fill, so a loss is counted on its day or later,
 * never on a day that is already over (a 1970 date left it out entirely).
 */
export function createLiveVenueBook(
  now: () => number = Date.now,
  marks?: FillMarksStore,
  /** BUG-0884 — the account that executes; `undefined` while none does. */
  accountId?: () => string | undefined,
  /** The account session; it rotates on every switch, even one switched back. */
  accountSession?: () => number,
): LiveVenueBook {
  const fills = createLiveFillBook(marks);
  let orders: LiveBookOrder[] = [];
  let positions: readonly LiveBookPosition[] = [];
  let read = false;
  let needsReconcile = true;
  let duringRead: VenueOrderMessage[] | null = null;
  let placedDuringRead: VenueOrderMessage[] = [];
  // A gap or refusal noted while a read runs: that read began before it and
  // cannot have seen what it lost, so the book stays owed after it lands.
  let owedSinceReadBegan = false;
  const markOwed = () => {
    needsReconcile = true;
    if (duringRead !== null) owedSinceReadBegan = true;
  };

  /*
   * BUG-0884 — orders are cached per account. Asking the venue about another
   * account's order would keep this one's book owed for good, and dropping
   * the cache would lose a fill that happened while it did not execute.
   */
  let owner: string | undefined;
  const parked = new Map<string, LiveBookOrder[]>();
  // Counted, not compared by id: a read the account left and came back to
  // was partly answered under the other account's keys.
  let epoch = 0;
  let readAt: number | undefined;
  let session = accountSession?.();
  /** Whatever was read or is being read belongs to a session that ended. */
  const invalidate = () => {
    epoch += 1;
    read = false;
    needsReconcile = true;
    duringRead = null;
    placedDuringRead = [];
    owedSinceReadBegan = false;
    positions = [];
  };
  const align = (): void => {
    const current = accountSession?.();
    if (current !== session) {
      session = current;
      invalidate();
    }
    const next = accountId?.();
    if (next === undefined || next === owner) return;
    if (owner !== undefined) {
      parked.set(owner, orders);
      orders = parked.get(next) ?? [];
      invalidate();
    }
    owner = next;
  };

  const applyEvent = (message: VenueOrderMessage): OrderMessageResult => {
    const outcome = fills.apply({
      clientId: message.clientId,
      orderId: message.orderId,
      side: message.side,
      status: message.status,
      filledQty: message.filledQty,
      fee: message.fee,
      // A limit order fills at its price; the channel sends its own average
      // when it trades better, which then wins.
      avgPrice: message.avgPrice ?? message.price,
      at: message.at,
      account: owner,
    });
    if (outcome.kind === "unaccounted") {
      // An order nobody owns: stop placing until the venue was read again.
      needsReconcile = true;
      return "unaccounted";
    }
    // BUG-0889: an order with an unreadable mark halts its grid, not the book:
    // a book owed for it could never be read, and no grid could even stop.
    return outcome.kind === "fill" ? "applied" : "ignored";
  };

  const applyOrderMessage = (message: VenueOrderMessage): OrderMessageResult => {
    if (duringRead !== null) duringRead.push(message);
    // An order nobody owns is not cached: adopting it would make it look
    // like the grid's own the next time the book is read.
    const outcome = applyEvent(message);
    if (outcome === "unaccounted") return outcome;
    const index = orders.findIndex((order) => order.orderId === message.orderId);
    const next = bookOrderOf(message);
    if (index === -1) orders = [...orders, next];
    else orders = orders.map((order, i) => (i === index ? next : order));
    return outcome;
  };

  const bookOrderOf = (message: VenueOrderMessage): LiveBookOrder => ({
    orderId: message.orderId ?? message.clientId,
    clientId: message.clientId,
    symbol: message.symbol,
    side: message.side,
    tradeSide: message.tradeSide,
    reduceOnly: message.reduceOnly,
    qty: message.qty,
    price: message.price,
    filledQty: String(message.filledQty),
    status: message.status,
  });

  /** Lists a placed order unless the venue has already said something about it. */
  const listPlaced = (message: VenueOrderMessage): void => {
    if (orders.some((order) => order.orderId === message.orderId)) return;
    orders = [...orders, bookOrderOf(message)];
  };

  return {
    applySnapshot(snapshot) {
      align();
      // BUG-0884: a read another account's keys began says nothing about this one.
      const stale = readAt !== undefined && readAt !== epoch;
      readAt = undefined;
      if (stale) return false;
      orders = snapshot.orders.map((order) => ({ ...order }));
      positions = snapshot.positions.map((position) => ({ ...position }));
      read = true;
      // Whatever filled while the channel was down is recovered here, and the
      // fill book's delta accounting keeps it from booking twice.
      let unaccountedGridOrder = false;
      for (const order of orders) {
        const outcome = applyEvent({
          clientId: order.clientId ?? "",
          orderId: order.orderId,
          status: order.status as VenueOrderEvent["status"],
          filledQty: order.filledQty ?? cumulativeOf(orders, order.orderId) ?? "0",
          avgPrice: order.avgPrice ?? order.price,
          fee: order.fee,
          at: order.updatedAt ?? now(),
          symbol: order.symbol,
          side: order.side,
          tradeSide: order.tradeSide,
          reduceOnly: order.reduceOnly,
          qty: order.qty,
        } as VenueOrderMessage);
        // Review #3: a grid's own order this read could not book (a market
        // close without a price) keeps placements halted. The trader's own
        // orders are in the snapshot too, and are not the grid's to book.
        if (outcome === "unaccounted" && gridClientIdOf(order.clientId ?? "") !== null) {
          unaccountedGridOrder = true;
          logger.warn("alerts", `[LiveGrid] Order ${order.orderId} could not be booked; placements stay halted`);
        }
      }
      needsReconcile = owedSinceReadBegan || unaccountedGridOrder;
      owedSinceReadBegan = false;
      const later = duringRead ?? [];
      duringRead = null;
      for (const message of later) applyOrderMessage(message);
      // Placed while the read ran: it may have been answered too early to list them.
      for (const message of placedDuringRead) listPlaced(message);
      placedDuringRead = [];
      return true;
    },
    applyOrderMessage(message) {
      align();
      return applyOrderMessage(message);
    },
    notePlaced(message) {
      align();
      if (duringRead !== null) placedDuringRead.push(message);
      listPlaced(message);
    },
    drainFills(gridId, account) {
      return fills.drain(gridId, account);
    },
    takeReboundFills(gridId, previous, bound) {
      return fills.takeRebound(gridId, previous, bound);
    },
    settleFill(fill) {
      fills.settle(fill);
    },
    markFillDelivered(fill) {
      fills.markDelivered(fill);
    },
    hasQueuedFills: (gridId, account) => fills.hasQueued(gridId, account),
    unsettledFills: (gridId) => fills.queued(gridId),
    orders() {
      align();
      return orders;
    },
    positions() {
      align();
      return positions;
    },
    bookUnreadable() {
      align();
      return !read;
    },
    fillsUnreadable: (gridId) => fills.unreadableFor(gridId),
    needsReconcile() {
      align();
      return needsReconcile;
    },
    markGap: markOwed,
    markRefused: markOwed,
    markRateLimited: markOwed,
    beginRead() {
      align();
      readAt = epoch;
      duringRead = [];
      placedDuringRead = [];
      owedSinceReadBegan = false;
    },
    accountEpoch() {
      align();
      return epoch;
    },
    bookedQty: (orderId) => fills.booked(orderId).toString(),
    abortRead() {
      readAt = undefined;
      duringRead = null;
      placedDuringRead = [];
      owedSinceReadBegan = false;
    },
  };
}
