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
 * The private `order` and `position` channels already land in the order
 * management system, and the REST reads put what they learned there too. A
 * second cache would drift from it, so the live book reads the OMS: pending
 * sorts of questions ("is that order still resting?") have one answer.
 */

import { Decimal } from "decimal.js";

import type { OMSOrder, OMSPosition } from "../omsTypes";
import { gridClientIdOf } from "./liveGridVenue";
import { createLiveVenueBook, type LiveVenueBook } from "./liveVenueBook";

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
} {
  return {
    symbol: position.symbol,
    side: position.side,
    qty: position.amount.toString(),
    ...(position.positionId !== undefined ? { positionId: position.positionId } : {}),
    entryPrice: position.entryPrice.toString(),
    leverage: position.leverage.toString(),
  };
}

export interface OmsBookPorts {
  orders: () => readonly OMSOrder[];
  positions: () => readonly OMSPosition[];
  /**
   * Subscribes to the OMS's order transitions; the returned function removes
   * this listener only, never another one (the notifications listen too).
   */
  observeOrder: (fn: (order: OMSOrder) => void) => () => void;
  /** The clock for a fill the venue does not date; defaults to `Date.now`. */
  now?: () => number;
}

export interface OmsVenueBook extends LiveVenueBook {
  /** Attach to the OMS; returns the detach. */
  subscribe: () => () => void;
  /** The REST read has landed: take the OMS as the truth. */
  reconcile: () => void;
  /** The venue's own position stop was refused: halt placements. */
  markStopFailed: () => void;
}

/**
 * The book a live grid reads: the venue cache, fed by the OMS on every order
 * transition and replaced by it on every reconcile.
 */
export function createOmsVenueBook(ports: OmsBookPorts): OmsVenueBook {
  const now = ports.now ?? Date.now;
  const book = createLiveVenueBook(now);

  const snapshot = () => {
    book.applySnapshot({
      orders: ports.orders().flatMap((order) => {
        const mapped = mapOmsOrder(order);
        return mapped === null ? [] : [mapped];
      }),
      positions: ports.positions().map(mapOmsPosition),
    });
  };

  return {
    ...book,
    subscribe() {
      const listener = (order: OMSOrder) => {
        const mapped = mapOmsOrder(order);
        if (mapped === null) return;
        book.applyOrderMessage({
          clientId: mapped.clientId ?? "",
          orderId: mapped.orderId,
          status: mapped.status as "NEW" | "PARTIALLY_FILLED" | "FILLED" | "CANCELED" | "REJECTED",
          filledQty: mapped.filledQty ?? "0",
          // The fill's own average when the venue reports one; the limit
          // price is the fallback for an order that has not traded yet.
          avgPrice: mapped.avgPrice ?? mapped.price,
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
    reconcile() {
      snapshot();
    },
    markStopFailed() {
      book.markRefused();
    },
  };
}
