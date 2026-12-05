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
 * FEAT-0879 stage 3 — ADR-0031 decision 8, the venue's side of the runtime.
 *
 * The venue is the book and the runtime's view is a cache, so three small
 * pieces keep the cache honest: placements go out throttled below the venue's
 * limit and never before a reconcile, and fills are read off the order
 * channel by their deterministic `clientId`, so a partial fill books exactly
 * its own size and an order nobody accounts for stops the grid.
 */

import { Decimal } from "decimal.js";

import type { GridDocument } from "../../lib/rules/types";
import { gridPriceStops, protectiveStopPrices } from "./gridPriceStop";

/** The venue allows 10 requests a second per uid; stay below it. */
export const LIVE_GRID_PLACEMENT_INTERVAL_MS = 150;

export interface PlacementClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Runs placements one at a time, at most one per interval. Concurrent callers
 * queue behind each other: two placements from one pass must not leave the
 * device back to back.
 */
export function createPlacementThrottle(
  clock: PlacementClock,
  intervalMs: number = LIVE_GRID_PLACEMENT_INTERVAL_MS,
): { place: <T>(run: () => Promise<T>) => Promise<T> } {
  let lastAt: number | null = null;
  let tail: Promise<unknown> = Promise.resolve();

  const runOne = async <T>(run: () => Promise<T>): Promise<T> => {
    if (lastAt !== null) {
      const wait = lastAt + intervalMs - clock.now();
      if (wait > 0) await clock.sleep(wait);
    }
    try {
      return await run();
    } finally {
      // A failed placement still spent the request.
      lastAt = clock.now();
    }
  };

  return {
    place<T>(run: () => Promise<T>): Promise<T> {
      const next = tail.then(() => runOne(run));
      // The queue must survive a rejection: a refused order is not a reason to
      // strand every later placement.
      tail = next.catch(() => undefined);
      return next;
    },
  };
}

/** The slot an order belongs to, read off its deterministic `clientId`. */
export interface GridClientId {
  gridId: string;
  slotIndex: number;
  leg: "open" | "close";
}

/** `grid:<id>:s<n>:open|close`, the id every grid order carries. */
/**
 * The slot a stop-out's close is booked under. The ladder's slots count from
 * zero, so the two sides of a neutral grid take the indices below it: each
 * close is named on its own and its fill is journalled against its side.
 */
export function gridExitSlot(side: "long" | "short"): number {
  return side === "long" ? -1 : -2;
}

/** The side a stop-out slot closes, or `null` for one of the ladder's slots. */
export function gridExitSide(slotIndex: number): "long" | "short" | null {
  if (slotIndex === -1) return "long";
  if (slotIndex === -2) return "short";
  return null;
}

/** C5 — the clientId of a stop-out's close, read back by the fill intake. */
export function gridExitClientId(gridId: string, side: "long" | "short"): string {
  return `grid:${gridId}:s${gridExitSlot(side)}:close`;
}

export function gridClientIdOf(clientId: string): GridClientId | null {
  const match = /^grid:(.+):s(-?\d+):(open|close)$/.exec(clientId);
  if (match === null) return null;
  const slotIndex = Number(match[2]); // audit: safe — the slot index is a position in the ladder, not money
  if (!Number.isSafeInteger(slotIndex)) return null;
  return { gridId: match[1], slotIndex, leg: match[3] as "open" | "close" };
}

/** One message off the private `order` channel, reduced to what is read here. */
export interface VenueOrderEvent {
  clientId: string;
  /** The venue side; an opening BUY fills a long, an opening SELL a short. */
  side?: "BUY" | "SELL";
  orderId?: string;
  status: "NEW" | "PARTIALLY_FILLED" | "FILLED" | "CANCELED" | "REJECTED";
  /** Cumulative quantity filled so far, not the last trade's size. */
  filledQty: string | Decimal;
  avgPrice?: string | Decimal;
  /** The order's fee so far, as cumulative as its filled size. */
  fee?: string | Decimal;
  at: number;
}

/** A fill the runtime may book: a slot's leg, its size and its price. */
export interface LiveSlotFill {
  gridId: string;
  slotIndex: number;
  leg: "open" | "close";
  /** The side the order was placed at; an open BUY fills a long side. */
  side?: "BUY" | "SELL";
  orderId?: string;
  qty: Decimal;
  price: Decimal;
  at: number;
  /** This fill's share of the order's venue fee; absent when none was named. */
  fee?: Decimal;
  /** The order's filled size after this fill: with the order id, the fill's identity. */
  cumulative?: Decimal;
}

export type FillIntakeResult =
  | { kind: "fill"; fill: LiveSlotFill }
  | { kind: "ignored" }
  /** An order the runtime cannot account for: placements halt until it is read. */
  | { kind: "unaccounted" };

export interface LiveFillBook {
  apply(event: VenueOrderEvent): FillIntakeResult;
  /** The fills a grid has not been given yet. */
  drain(gridId: string): LiveSlotFill[];
}

/** The part of an order's cumulative fee this fill added; unknown stays unknown. */
function feeDelta(
  seen: Map<string, Decimal>,
  key: string,
  raw: string | Decimal | undefined,
): Decimal | undefined {
  if (raw === undefined || raw === "") return undefined;
  let total: Decimal;
  try {
    total = new Decimal(raw);
  } catch {
    return undefined;
  }
  if (!total.isFinite()) return undefined;
  const before = seen.get(key) ?? new Decimal(0);
  seen.set(key, total);
  return total.minus(before);
}

/**
 * Books the delta between two order-channel messages, by `clientId`, per
 * grid. A fill without a price is unaccounted rather than guessed: the
 * journal and the PnL would otherwise invent one.
 */
export function createLiveFillBook(): LiveFillBook {
  const seen = new Map<string, Decimal>();
  const feeSeen = new Map<string, Decimal>();
  const pending = new Map<string, LiveSlotFill[]>();

  return {
    apply(event) {
      const order = gridClientIdOf(event.clientId);
      if (order === null) return { kind: "unaccounted" };
      let cumulative: Decimal;
      try {
        cumulative = new Decimal(event.filledQty);
      } catch {
        return { kind: "unaccounted" };
      }
      if (!cumulative.isFinite() || cumulative.isNegative()) return { kind: "unaccounted" };
      // Keyed by the venue's order: a slot's clientId is the same in every
      // cycle, so keying by it would read the next cycle's fill as a replay
      // of the last one and never book it.
      const key = event.orderId ?? event.clientId;
      const before = seen.get(key) ?? new Decimal(0);
      if (cumulative.lte(before)) {
        // A replay (or an order the venue reports twice) books nothing new.
        return { kind: "ignored" };
      }
      let price: Decimal;
      try {
        price = new Decimal(event.avgPrice ?? Number.NaN);
      } catch {
        return { kind: "unaccounted" };
      }
      if (!price.isFinite() || !price.gt(0)) return { kind: "unaccounted" };

      seen.set(key, cumulative);
      const fee = feeDelta(feeSeen, key, event.fee);
      const fill: LiveSlotFill = {
        ...order,
        side: event.side,
        orderId: event.orderId,
        qty: cumulative.minus(before),
        cumulative,
        price,
        at: event.at,
        ...(fee !== undefined ? { fee } : {}),
      };
      const queue = pending.get(order.gridId) ?? [];
      queue.push(fill);
      pending.set(order.gridId, queue);
      return { kind: "fill", fill };
    },
    drain(gridId) {
      const queue = pending.get(gridId) ?? [];
      pending.set(gridId, []);
      return queue;
    },
  };
}

/** A stop the venue holds for one direction of a live grid's position. */
export interface LiveVenueStop {
  side: "long" | "short";
  price: Decimal;
}

/**
 * Decision 5 — the stops a live grid's position carries at the venue: at the
 * grid's own price stop, one per direction it opens. A grid whose stop-out
 * reads no price has none; the core refuses such a live grid, so an empty
 * list here means the document was edited past validation.
 */
export function liveGridVenueStops(
  grid: GridDocument,
  rangeStop?: Decimal,
  upperRangeStop?: Decimal,
): LiveVenueStop[] {
  // A relative range carries its stop in the range (ADR-0027 point 12), and a
  // trailing run's stop has moved: without these the ADR's preferred shape —
  // a triggered start on a relative range — would have no venue stop at all.
  const stops = protectiveStopPrices(gridPriceStops(grid, rangeStop, upperRangeStop));
  const out: LiveVenueStop[] = [];
  if ((grid.side === "long" || grid.side === "neutral") && stops.long !== null) {
    out.push({ side: "long", price: stops.long });
  }
  if ((grid.side === "short" || grid.side === "neutral") && stops.short !== null) {
    out.push({ side: "short", price: stops.short });
  }
  return out;
}

/**
 * Decision 5 — what still has to be placed for the directions this run has
 * filled in. A direction whose stop is missing halts its openings; the run
 * does not wait for one that never fills.
 */
export function missingVenueStops(
  grid: GridDocument,
  placed: ReadonlySet<"long" | "short">,
  rangeStop?: Decimal,
  upperRangeStop?: Decimal,
): LiveVenueStop[] {
  return liveGridVenueStops(grid, rangeStop, upperRangeStop).filter(
    (stop) => !placed.has(stop.side),
  );
}
