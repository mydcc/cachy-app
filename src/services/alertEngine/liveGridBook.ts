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
 * FEAT-0879 stage 3 — ADR-0031 decisions 7, 8, 9 and 12, read from the
 * venue's book instead of the paper one.
 *
 * Ownership on the venue is decided by the deterministic `clientId`: a grid
 * order always carries `grid:<id>:s<n>:open|close`, and nothing else can
 * forge it into another grid's. Positions carry no such id, so a position on
 * the slot is never read as this grid's.
 */

import { Decimal } from "decimal.js";

import { gridDirections, type GridDirection, type GridDocument } from "../../lib/rules/types";
import { gridClientIdOf } from "./liveGridVenue";

/** An order as the venue reports it, reduced to what the checks read. */
export interface LiveBookOrder {
  orderId: string;
  clientId?: string;
  symbol: string;
  side: "BUY" | "SELL";
  tradeSide?: "OPEN" | "CLOSE";
  reduceOnly?: boolean;
  qty: string;
  price?: string;
  /** Cumulative quantity filled so far, as the venue reports it. */
  filledQty?: string;
  /** The venue's own average fill price; the limit price is only a fallback. */
  avgPrice?: string;
  /** When the venue last changed the order, epoch ms — a fill's time. */
  updatedAt?: number;
  /** The order's venue fee so far, in quote. */
  fee?: string;
  status: string;
}

/** A position as the venue reports it. */
export interface LiveBookPosition {
  symbol: string;
  side: "long" | "short";
  qty: string;
  /**
   * The venue's own position id and entry. A close and the position stop need
   * them; a position the venue cannot name is not traded by the runtime.
   */
  positionId?: string;
  entryPrice?: string;
  leverage?: string;
  /**
   * FEAT-0904 — the venue's cumulative funding booked against this position.
   * Kept as the venue states it, per position id; a run counts it whole,
   * since a live start refuses a position already on the grid's side.
   */
  funding?: string;
}

/** A live grid that holds, or held, a slot on the venue. */
export interface LiveGridOnVenue {
  id: string;
  symbol: string;
  side: GridDocument["side"];
  running: boolean;
}

export type LiveSlotConflict =
  | { reason: "manual-position" | "manual-order" }
  | { reason: "other-grid"; ownerId: string };

const normSymbol = (symbol: string) => symbol.trim().toUpperCase();

/** The grid an order belongs to, read off its `clientId`; `null` otherwise. */
export function liveOrderOwner(clientId: string | undefined): string | null {
  if (clientId === undefined) return null;
  return gridClientIdOf(clientId)?.gridId ?? null;
}

function isClosing(order: LiveBookOrder): boolean {
  return order.tradeSide === "CLOSE" || order.reduceOnly === true;
}

export function isResting(order: LiveBookOrder): boolean {
  return order.status === "NEW" || order.status === "PARTIALLY_FILLED";
}

/**
 * Decision 9 — the orders a stop-out or an account switch may cancel: this
 * grid's own, still resting. `cancel-all` is never sent, so an order that is
 * not listed here is left alone.
 */
export function ownedRestingOrders(
  gridId: string,
  orders: readonly LiveBookOrder[],
  leg?: "open" | "close",
): LiveBookOrder[] {
  return orders.filter((order) => {
    if (!isResting(order)) return false;
    const parsed = order.clientId === undefined ? null : gridClientIdOf(order.clientId);
    if (parsed === null || parsed.gridId !== gridId) return false;
    return leg === undefined || parsed.leg === leg;
  });
}

function directionConflict(
  symbol: string,
  direction: GridDirection,
  grid: GridDocument,
  orders: readonly LiveBookOrder[],
  positions: readonly LiveBookPosition[],
  otherGrids: ReadonlyMap<string, LiveGridOnVenue>,
): LiveSlotConflict | null {
  const target = normSymbol(symbol);

  for (const other of otherGrids.values()) {
    if (
      other.running &&
      normSymbol(other.symbol) === target &&
      gridDirections(other.side).includes(direction)
    ) {
      return { reason: "other-grid", ownerId: other.id };
    }
  }

  for (const position of positions) {
    if (normSymbol(position.symbol) !== target || position.side !== direction) continue;
    // A position is never read as this grid's: the venue gives it no owner.
    return { reason: "manual-position" };
  }

  const openingSide = direction === "long" ? "BUY" : "SELL";
  for (const order of orders) {
    if (normSymbol(order.symbol) !== target) continue;
    // Only a resting order holds the slot; the cache keeps finished ones.
    if (!isResting(order)) continue;
    if (isClosing(order) || order.side !== openingSide) continue;
    if (liveOrderOwner(order.clientId) === grid.id) continue;
    const owner = liveOrderOwner(order.clientId);
    if (owner !== null && otherGrids.get(owner)?.running === true) {
      return { reason: "other-grid", ownerId: owner };
    }
    return { reason: "manual-order" };
  }

  return null;
}

/**
 * Decision 7 with ADR-0027 point 8 — a manual order or position, or another
 * running live grid, on the symbol and side this grid would open refuses the
 * start. The paper book says nothing about the venue, so only the venue's
 * orders, positions and the other live grids' records are read.
 */
export function findLiveSlotConflict(input: {
  grid: GridDocument;
  orders: readonly LiveBookOrder[];
  positions: readonly LiveBookPosition[];
  otherLiveGrids: readonly LiveGridOnVenue[];
}): LiveSlotConflict | null {
  const otherGrids = new Map(
    input.otherLiveGrids.filter((g) => g.id !== input.grid.id).map((g) => [g.id, g] as const),
  );
  for (const direction of gridDirections(input.grid.side)) {
    const conflict = directionConflict(
      input.grid.symbol,
      direction,
      input.grid,
      input.orders,
      input.positions,
      otherGrids,
    );
    if (conflict !== null) return conflict;
  }
  return null;
}

/**
 * Decision 6 — the budgets every other live grid holds, by grid id, or `null`
 * when the two stores cannot be read. `waiting` and `armed` grids hold nothing
 * yet, so they count nothing.
 */
export function otherLiveBudgets(
  grids: readonly GridDocument[],
  records: Readonly<Record<string, { status: string }>>,
  gridId: string,
): Decimal | null {
  try {
    return grids
      .filter((grid) => {
        if (grid.id === gridId || grid.consequence_level !== "send") return false;
        const status = records[grid.id]?.status ?? "armed";
        return status === "active" || status === "paused" || status === "stopping";
      })
      .reduce((sum, grid) => sum.plus(new Decimal(grid.sizing.amount)), new Decimal(0));
  } catch {
    return null;
  }
}
