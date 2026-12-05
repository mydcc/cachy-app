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
 * FEAT-0879 stage 3 — the environment a live grid runs on (ADR-0031
 * decisions 4, 5, 8, 9, 10 and 12).
 *
 * While an exchange account executes, the book is the venue's: positions and
 * orders are read from it, fills come off the order channel by `clientId`, a
 * cancel names this grid's own orders one by one, the position stop goes out
 * after the first fill of a direction, and every fill is journalled at once.
 * While the paper book executes, the paper environment is returned untouched.
 */

import { Decimal } from "decimal.js";
import { logger } from "../logger";

import type { GridDocument } from "../../lib/rules/types";
import type { JournalEntry } from "../../stores/types";
import type { PaperFill, PaperOrder, PaperPosition } from "../../stores/paperTrading.svelte";
import type { GridRuntimeEnvironment } from "./gridRuntime";
import type { GridRuntimeRecord } from "./gridStore";
import {
  liveOrderOwner,
  ownedRestingOrders,
  type LiveBookOrder,
  type LiveBookPosition,
  isResting,
} from "./liveGridBook";
import { ensureVenueStops, liveGridJournalEntry, withdrawOwnedOrders } from "./liveGridOps";
import type { LiveCancelFn } from "./liveGridOps";
import {
  createPlacementThrottle,
  gridClientIdOf,
  gridExitSide,
  type LiveSlotFill,
} from "./liveGridVenue";

/** The venue's own book, as the runtime reads it. */
export interface LiveVenueBook {
  orders: () => readonly LiveBookOrder[];
  positions: () => readonly LiveBookPosition[];
  bookUnreadable: () => boolean;
  /** A gap, a refusal or an order nobody owns: read the venue before placing. */
  needsReconcile: () => boolean;
  /** The grid's fills since the last read; a read consumes them. */
  drainFills: (gridId: string) => LiveSlotFill[];
}

export interface LiveEnvironmentDeps {
  /** Whether an exchange account executes now (paper off and one bound). */
  isLiveActive: () => boolean;
  venue: LiveVenueBook;
  grid: (gridId: string) => GridDocument | undefined;
  grids: () => readonly GridDocument[];
  records: () => Readonly<Record<string, GridRuntimeRecord>>;
  cancelOrders: LiveCancelFn;
  placePositionStop: (stop: { side: "long" | "short"; price: Decimal }) => Promise<void>;
  journal: { addEntry: (entry: JournalEntry) => boolean };
  accountSize: () => Decimal;
  /**
   * The executing account's available balance as the venue measured it;
   * `null` while unmeasured. A start sized against the paper balance would
   * reserve money the account may not have.
   */
  liveBalance: () => Decimal | null;
  /** The executing account's taker rate, the one a grid's exposure is reserved at. */
  liveFeeRate: () => Decimal;
  accountId: () => string;
  /** FEAT-0806 — the strategy hash the run fills under. */
  strategyHash: (grid: GridDocument) => string;
  nextJournalId: () => string | number;
  /** The venue fee of a fill in quote currency. */
  feeOf?: (fill: LiveSlotFill) => Decimal;
  /**
   * The run's resolved range stops (a relative range, a trailed ladder): the
   * grid document alone does not carry them, and the venue stop must.
   */
  rangeStops?: (gridId: string) => { stop?: Decimal; upperStop?: Decimal };
  /** Reads the venue into the book (`liveGridReconcile.ts`); shared, never doubled. */
  reconcile?: () => Promise<boolean>;
  /** Keeps placements below the venue's rate limit; one per interval by default. */
  throttle?: { place: <T>(run: () => Promise<T>) => Promise<T> };
}

/** H4 — a placement refused while the venue's book is owed a read. */
export const RECONCILE_PENDING = "reconcile-pending";

const realClock = {
  now: () => Date.now(),
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

/** H6 — an opening refused while the venue holds no stop for the grid. */
export const VENUE_STOP_MISSING = "venue-stop-missing";

/** The slot a venue position belongs to, when a running live grid holds it. */
function ownerOfPosition(
  position: LiveBookPosition,
  grids: readonly GridDocument[],
  records: Readonly<Record<string, GridRuntimeRecord>>,
  accountId: string,
): GridDocument | undefined {
  const symbol = position.symbol.trim().toUpperCase();
  return grids.find((grid) => {
    if (grid.consequence_level !== "send" || grid.symbol.trim().toUpperCase() !== symbol) return false;
    // Decision 3: a grid bound to another account owns nothing on this one.
    if (records[grid.id]?.liveAccountId !== accountId) return false;
    const status = records[grid.id]?.status;
    if (status !== "active" && status !== "paused" && status !== "stopping") return false;
    return grid.side === "neutral" || grid.side === position.side;
  });
}

function asPaperPosition(position: LiveBookPosition, grid: GridDocument): PaperPosition {
  return {
    // The venue's id, so a close and the position stop address the position
    // the venue actually holds; without one it could only be guessed.
    positionId: position.positionId ?? "",
    symbol: position.symbol,
    side: position.side,
    amount: position.qty,
    entryPrice: position.entryPrice ?? "0",
    leverage: position.leverage ?? grid.leverage ?? "1",
    origin: "bot",
    botId: grid.id,
    ruleId: grid.id,
    gridOwnedAmount: position.qty,
  } as unknown as PaperPosition;
}

function asPaperOrder(order: LiveBookOrder, gridId: string): PaperOrder {
  return {
    orderId: order.orderId,
    symbol: order.symbol,
    side: order.side,
    tradeSide: order.tradeSide ?? "OPEN",
    reduceOnly: order.reduceOnly === true,
    qty: order.qty,
    price: order.price,
    status: order.status,
    clientOrderId: order.clientId,
    origin: "bot",
    botId: gridId,
  } as unknown as PaperOrder;
}

function asPaperFill(fill: LiveSlotFill): PaperFill {
  return {
    fillId: `${fill.orderId ?? fill.gridId}:${fill.slotIndex}:${fill.leg}:${fill.at}`,
    orderId: fill.orderId ?? "",
    clientOrderId: undefined,
    symbol: "",
    side: fill.leg === "open" ? "BUY" : "SELL",
    tradeSide: fill.leg === "open" ? "OPEN" : "CLOSE",
    orderType: "LIMIT",
    qty: fill.qty.toString(),
    price: fill.price.toString(),
    fee: "0",
    realizedPnl: "0",
    positionId: "",
    createdAt: fill.at,
    origin: "bot",
    botId: fill.gridId,
  } as unknown as PaperFill;
}

/**
 * The direction a slot trades: the grid's own for a long or a short; for a
 * neutral grid the side its opening order was placed at, because the same
 * grid fills longs below and shorts above. Reading a short fill as a long
 * would turn its loss into a win in the journal.
 */
function directionOfOpen(fill: LiveSlotFill, grid: GridDocument): "long" | "short" {
  if (grid.side !== "neutral") return grid.side;
  return fill.side === "SELL" ? "short" : "long";
}

/**
 * The live environment: the paper one with the venue's book while an
 * exchange account executes, decided anew on every read.
 */
export function createLiveGridEnvironment(
  base: GridRuntimeEnvironment,
  deps: LiveEnvironmentDeps,
): GridRuntimeEnvironment {
  const active = () => deps.isLiveActive();
  const throttle = deps.throttle ?? createPlacementThrottle(realClock);
  const stopsPlaced = new Map<string, Set<"long" | "short">>();
  const openDirections = new Map<string, "long" | "short">();
  /** The fill that opened a slot, so its close knows its entry and its size. */
  const openingFills = new Map<string, { price: Decimal; qty: Decimal; at: number }>();

  const liveGrids = () => deps.grids().filter((grid) => grid.consequence_level === "send");

  /**
   * The cancels sent per grid and not yet settled. The runtime's cancel
   * returns a count at once; a stop-out awaits these before it closes, so a
   * close never races an order still resting at the venue.
   */
  const pendingCancels = new Map<string, Promise<{ failed: number }>>();
  /** Grids whose venue stop was refused: they open nothing until it holds. */
  const unprotected = new Set<string>();
  const protecting = new Set<string>();
  const withdraw = (botId: string, leg?: "open" | "close"): number => {
    const targets = ownedRestingOrders(botId, deps.venue.orders(), leg);
    const sent = withdrawOwnedOrders(botId, targets, deps.cancelOrders, leg).then(
      (result) => ({ failed: result.failed.length }),
      // A call that threw settled nothing: every target counts as failed.
      () => ({ failed: targets.length }),
    );
    const before = pendingCancels.get(botId) ?? Promise.resolve({ failed: 0 });
    pendingCancels.set(
      botId,
      Promise.all([before, sent]).then(([a, b]) => ({ failed: a.failed + b.failed })),
    );
    return targets.length;
  };

  /**
   * Decision 5 — put the venue stop for every direction still without one. A
   * refusal is not swallowed: the grid's openings are withdrawn and refused
   * until a later read places the stop, so no position grows unprotected.
   */
  const protect = (grid: GridDocument): void => {
    if (protecting.has(grid.id)) return;
    protecting.add(grid.id);
    const placed = stopsPlaced.get(grid.id) ?? new Set<"long" | "short">();
    stopsPlaced.set(grid.id, placed);
    const range = deps.rangeStops?.(grid.id);
    const refuse = (sides: readonly string[]) => {
      logger.error(
        "alerts",
        `[LiveGrid] The venue refused the stop of grid ${grid.id} (${sides.join(", ")}); openings halted`,
      );
      unprotected.add(grid.id);
      withdraw(grid.id, "open");
    };
    void ensureVenueStops(
      grid,
      placed,
      async (stop) => {
        await deps.placePositionStop(stop);
        placed.add(stop.side);
      },
      range?.stop,
      range?.upperStop,
    )
      .then(
        (result) => {
          if (result.failed.length > 0) refuse(result.failed);
          else unprotected.delete(grid.id);
        },
        () => refuse(["unknown"]),
      )
      .finally(() => protecting.delete(grid.id));
  };

  const book: GridRuntimeEnvironment = {
    ...base,
    bookUnreadable: () => active() && deps.venue.bookUnreadable(),
    // Unmeasured reads as nothing available, so a start is refused rather
    // than sized against a number nobody read.
    availableBalance: () => (active() ? (deps.liveBalance() ?? new Decimal(0)) : base.availableBalance()),
    feeRate: () => (active() ? deps.liveFeeRate() : base.feeRate()),
    positions: () => {
      if (!active()) return base.positions();
      const grids = liveGrids();
      const records = deps.records();
      const accountId = deps.accountId();
      return deps.venue
        .positions()
        .map((position) => {
          const owner = ownerOfPosition(position, grids, records, accountId);
          // Without the venue's position id a close would address a guess.
          if (owner === undefined || position.positionId === undefined) return null;
          return asPaperPosition(position, owner);
        })
        .filter((position): position is PaperPosition => position !== null);
    },
    orders: () => {
      if (!active()) return base.orders();
      return deps.venue.orders().flatMap((order) => {
        // Only what still rests: a filled or cancelled order listed here
        // would read as the slot's order and keep it from being re-placed.
        if (!isResting(order)) return [];
        const owner = liveOrderOwner(order.clientId);
        return owner === null ? [] : [asPaperOrder(order, owner)];
      });
    },
    cancelOrdersOwnedBy: (botId) =>
      active() ? withdraw(botId) : base.cancelOrdersOwnedBy(botId),
    cancelOpeningOrdersOwnedBy: (botId) =>
      active() ? withdraw(botId, "open") : base.cancelOpeningOrdersOwnedBy(botId),
    placeGridOrder: async (params) => {
      if (!active()) return base.placeGridOrder(params);
      // Either leg: a stale book may already hold this slot's order or its
      // close, and a second one is the doubled ladder the read exists to stop.
      if (deps.venue.needsReconcile()) {
        void deps.reconcile?.();
        throw new Error(RECONCILE_PENDING);
      }
      if (params.leg === "open" && unprotected.has(params.attribution.botId)) {
        throw new Error(VENUE_STOP_MISSING);
      }
      return throttle.place(() => base.placeGridOrder(params));
    },
    closePosition: async (params) => {
      if (!active()) return base.closePosition(params);
      const parsed = params.clientId === undefined ? null : gridClientIdOf(params.clientId);
      const exitSide = parsed === null ? null : gridExitSide(parsed.slotIndex);
      if (parsed !== null && exitSide !== null) {
        // The close's fill comes back without an entry: keep the position's
        // own, so the stop-out books its real result (C5).
        const symbol = params.symbol.trim().toUpperCase();
        const held = deps.venue
          .positions()
          .find((p) => p.symbol.trim().toUpperCase() === symbol && p.side === exitSide);
        const slot = `${parsed.gridId}:${parsed.slotIndex}`;
        openDirections.set(slot, exitSide);
        if (held?.entryPrice !== undefined) {
          openingFills.set(slot, {
            price: new Decimal(held.entryPrice),
            qty: params.amount ?? new Decimal(held.qty),
            at: base.now?.() ?? Date.now(),
          });
        }
      }
      return base.closePosition(params);
    },
    settleCancels: async (botId) => {
      const pending = pendingCancels.get(botId);
      if (pending === undefined) return { failed: 0 };
      pendingCancels.delete(botId);
      return pending;
    },
    fills: () => {
      if (!active()) return base.fills();
      if (deps.venue.needsReconcile()) void deps.reconcile?.();
      const out: PaperFill[] = [];
      for (const grid of liveGrids()) {
        for (const fill of deps.venue.drainFills(grid.id)) {
          const slot = `${fill.gridId}:${fill.slotIndex}`;
          if (fill.leg === "open") {
            openDirections.set(slot, directionOfOpen(fill, grid));
            openingFills.set(slot, { price: fill.price, qty: fill.qty, at: fill.at });
          }
          const direction =
            openDirections.get(slot) ?? (grid.side === "neutral" ? "long" : grid.side);
          const opening = fill.leg === "close" ? openingFills.get(slot) : undefined;
          const entry = liveGridJournalEntry({
            id: deps.nextJournalId(),
            fill,
            grid,
            direction,
            accountId: deps.accountId(),
            accountSize: deps.accountSize(),
            fee: deps.feeOf ? deps.feeOf(fill) : new Decimal(0),
            strategyHash: deps.strategyHash(grid),
            stopPrice: null,
            opening,
          });
          deps.journal.addEntry(entry);
          out.push(asPaperFill(fill));
          if (fill.leg === "open") protect(grid);
        }
        // A refused stop is retried on every read until it holds.
        if (unprotected.has(grid.id)) protect(grid);
      }
      return out;
    },
  };
  // Every read decides on its own whether an account executes: the runtime
  // builds its environment once, and an account switched on after that must
  // not leave a live grid reading — and closing against — the paper book.
  return book;
}
