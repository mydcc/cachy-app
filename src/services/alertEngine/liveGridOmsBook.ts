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
 * FEAT-0879 stage 3 — the OMS as the live grid's book.
 *
 * The private `order` and `position` channels land in the order management
 * system, and the REST position read does too, so positions are read from
 * there as they are now. The REST pending-order list never reaches the OMS:
 * after a reload it would read as "no orders" and a grid would lay a second
 * ladder. Orders are therefore cached here, filled by a venue read
 * (`liveGridReconcile.ts`) and kept current by the order channel.
 */

import { Decimal } from "decimal.js";

import type { OMSOrder, OMSPosition } from "../omsTypes";
import { gridClientIdOf } from "./liveGridVenue";
import { createLiveVenueBook, type LiveVenueBook } from "./liveVenueBook";
import type { FillMarksStore } from "./liveGridVenue";

const STATUS: Record<OMSOrder["status"], "NEW" | "FILLED" | "CANCELED" | "REJECTED"> = {
  pending: "NEW",
  filled: "FILLED",
  cancelled: "CANCELED",
  expired: "CANCELED",
  rejected: "REJECTED",
};

/**
 * One OMS order as the book reads it, or `null` when it names no grid: an
 * order without a grid `clientId` is somebody else's, and pretending it is
 * the grid's would cancel a manual order.
 */
export function mapOmsOrder(order: OMSOrder): {
  orderId: string;
  clientId?: string;
  symbol: string;
  side: "BUY" | "SELL";
  tradeSide?: "OPEN" | "CLOSE";
  qty: string;
  price?: string;
  filledQty?: string;
  avgPrice?: string;
  updatedAt?: number;
  fee?: string;
  status: string;
} | null {
  if (order.clientOrderId === undefined) return null;
  const slot = gridClientIdOf(order.clientOrderId);
  if (slot === null) return null;
  const filled = order.filledAmount ?? new Decimal(0);
  const status =
    order.status === "pending" && filled.gt(0) ? "PARTIALLY_FILLED" : STATUS[order.status];
  return {
    orderId: order.id,
    clientId: order.clientOrderId,
    symbol: order.symbol,
    side: order.side === "buy" ? "BUY" : "SELL",
    tradeSide: slot.leg === "open" ? "OPEN" : "CLOSE",
    qty: order.amount.toString(),
    price: order.price.toString(),
    filledQty: filled.toString(),
    avgPrice: order.avgPrice?.toString(),
    ...(order.updatedAt !== undefined ? { updatedAt: order.updatedAt } : {}),
    ...(order.fee !== undefined ? { fee: order.fee.toString() } : {}),
    status,
  };
}

export function mapOmsPosition(position: OMSPosition): {
  symbol: string;
  side: "long" | "short";
  qty: string;
  positionId?: string;
  entryPrice?: string;
  leverage?: string;
  funding?: string;
} {
  return {
    symbol: position.symbol,
    side: position.side,
    qty: position.amount.toString(),
    ...(position.positionId !== undefined ? { positionId: position.positionId } : {}),
    // BUG-1037: the OMS keeps an unknown one as 0; here it stays absent.
    ...(position.entryPrice.gt(0) ? { entryPrice: position.entryPrice.toString() } : {}),
    ...(position.leverage.gt(0) ? { leverage: position.leverage.toString() } : {}),
    // FEAT-0904: absent stays absent, so "not read" never reads as zero.
    ...(position.funding !== undefined ? { funding: position.funding.toString() } : {}),
  };
}

export interface OmsBookPorts {
  positions: () => readonly OMSPosition[];
  /**
   * Subscribes to the OMS's order transitions; the returned function removes
   * this listener only, never another one (the notifications listen too).
   */
  observeOrder: (fn: (order: OMSOrder) => void) => () => void;
  /** The clock for a fill the venue does not date; defaults to `Date.now`. */
  now?: () => number;
  /**
   * Whether a symbol belongs to a running live grid. An order elsewhere
   * cannot have changed this grid's book, so it does not owe a read.
   */
  isWatchedSymbol?: (symbol: string) => boolean;
  /** Where each order's booked fill is kept on the device (review 2, N2). */
  marks?: FillMarksStore;
  /** BUG-0884 — the account that executes; `undefined` while none does. */
  accountId?: () => string | undefined;
  /** The account session; it rotates on every switch. */
  accountSession?: () => number;
}

export interface OmsVenueBook extends LiveVenueBook {
  /** Attach to the OMS; returns the detach. */
  subscribe: () => () => void;
  /** The venue's own position stop was refused: halt placements. */
  markStopFailed: () => void;
}

/**
 * The book a live grid reads: the venue's orders as last read and updated by
 * every OMS order transition since, and the OMS's positions.
 */
export function createOmsVenueBook(ports: OmsBookPorts): OmsVenueBook {
  const now = ports.now ?? Date.now;
  const book = createLiveVenueBook(now, ports.marks, ports.accountId, ports.accountSession);

  return {
    ...book,
    // The OMS is the venue's position state as it is now: the position
    // channel and the REST read both write there. The orders are not — the
    // OMS never holds the REST pending list — so those come from a read
    // (`liveGridReconcile.ts`) and the order channel.
    positions: () => ports.positions().map(mapOmsPosition),
    subscribe() {
      const listener = (order: OMSOrder) => {
        const mapped = mapOmsOrder(order);
        // R8: somebody else's order — a manual one, the venue's own stop —
        // is never adopted, but the book is no longer what was read. Only on
        // a symbol a live grid trades: elsewhere nothing of its book moved.
        if (mapped === null) {
          if (ports.isWatchedSymbol === undefined || ports.isWatchedSymbol(order.symbol)) {
            book.markGap();
          }
          return;
        }
        book.applyOrderMessage({
          clientId: mapped.clientId ?? "",
          orderId: mapped.orderId,
          status: mapped.status as "NEW" | "PARTIALLY_FILLED" | "FILLED" | "CANCELED" | "REJECTED",
          filledQty: mapped.filledQty ?? "0",
          // The fill's own average when the venue reports one; the limit
          // price is the fallback for an order that has not traded yet.
          avgPrice: mapped.avgPrice ?? mapped.price,
          fee: mapped.fee,
          // When the venue changed the order — the fill — or, unnamed, its
          // arrival here. `timestamp` is the creation: a resting order filled
          // today would date its loss to the day it was placed.
          at: order.updatedAt ?? now(),
          symbol: mapped.symbol,
          side: mapped.side,
          tradeSide: mapped.tradeSide,
          qty: mapped.qty,
          price: mapped.price,
        });
      };
      return ports.observeOrder(listener);
    },
    markStopFailed() {
      book.markRefused();
    },
  };
}
