/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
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
 * FEAT-0880 / ADR-0033 — replays one grid over closed candles under a stated,
 * pessimistic fill model. It only decides fills; the ladder, the sizing and
 * the stops it is given come from the same pure code the runtime uses
 * (`gridSlots`, `counterOrderOf`, `priceStopReached`'s stops).
 *
 * Within one candle, in this order:
 *  1. a price stop counts on touch and is booked before any level, at the
 *     open when the candle gaps beyond it;
 *  2. a resting order fills only when the candle trades *through* its price
 *     (a touch is not enough: the queue position is unknown), at the open when
 *     the candle gaps beyond it;
 *  3. an order a fill creates rests from the next candle on.
 */

import { Decimal } from "decimal.js";
import type { EvaluationCandle, GridDirection } from "../rules/types";
import {
  counterOrderOf,
  gridTrailedSlots,
  gridTrailShiftDue,
  type GridRange,
  type GridSlot,
} from "./gridLadder";
import type { GridPriceStop } from "../../services/alertEngine/gridPriceStop";

/**
 * FEAT-0872 — a trailing grid, as the runtime moves it (ADR-0027 point 15): on
 * a closed candle whose close passes the next line, within both bounds, the
 * window moves one step; its resting openings are cancelled and placed again
 * against that close; a level the window left keeps its closing order.
 */
export interface GridReplayTrail {
  side: GridDirection;
  range: GridRange;
  lines: readonly Decimal[];
  priceStep?: Decimal;
  maxShifts: number;
  limitPrice: Decimal;
  /** The price stops once the window has moved `shifts` steps; they move with it. */
  stopsAt?: (shifts: number) => readonly GridPriceStop[];
}

export interface GridReplayInput {
  slots: readonly GridSlot[];
  /** Slots whose opening order rests when the replay starts. */
  restingOpenings: readonly number[];
  /**
   * Slots whose opening order sits on the wrong side of the price at the start
   * (BUG-0875): not resting yet, released once a candle closes past the line.
   */
  heldBack?: readonly number[];
  /** Slots opened at once at the start, at their own line and a taker fee (`open_on_start`). */
  takerOpenings?: readonly number[];
  stops: readonly GridPriceStop[];
  /** Set for a trailing grid; `slots` are then the base window (zero shifts). */
  trail?: GridReplayTrail;
  candles: readonly EvaluationCandle[];
  candleMs: number;
  /** A candle is read only when it closed at or before this time. */
  asOfMs: number;
  makerFeeRate: Decimal;
  takerFeeRate: Decimal;
}

export interface GridReplayFill {
  candleIndex: number;
  slotIndex: number;
  leg: "open" | "close";
  side: "buy" | "sell";
  price: Decimal;
  quantity: Decimal;
  liquidity: "maker" | "taker";
  fee: Decimal;
}

export interface GridReplayResult {
  candlesRead: number;
  /** Closed candles the replay was given; more than `candlesRead` after a stop-out. */
  candlesAvailable: number;
  fills: GridReplayFill[];
  realisedPnl: Decimal;
  unrealisedPnl: Decimal;
  fees: { maker: Decimal; taker: Decimal };
  /** Realised PnL plus the held positions at the last close, minus fees. */
  equity: Decimal;
  /** `price` is where the positions closed, `level` the stop, `reached` the candle's extreme. */
  stopped: { candleIndex: number; price: Decimal; level: Decimal; reached: Decimal } | null;
  /** How many steps a trailing window moved; 0 for a fixed grid. */
  trailShifts: number;
  /** What this replay cannot know; reported as such, never as zero. */
  notModelled: string[];
}

export interface GridStartPlan {
  resting: number[];
  heldBack: number[];
  takerOpenings: number[];
}

/**
 * Splits the openings at the start price the way the runtime does: a level
 * whose line is on the resting side of the price rests, any other is held back
 * (a long level must lie below the price, a short one above; a line on the
 * price itself is held back), or taken at once with `open_on_start`.
 */
export function planGridStart(
  slots: readonly GridSlot[],
  startPrice: Decimal,
  openOnStart: boolean,
): GridStartPlan {
  const plan: GridStartPlan = { resting: [], heldBack: [], takerOpenings: [] };
  for (const slot of slots) {
    const rests =
      slot.side === "long" ? slot.openPrice.lt(startPrice) : slot.openPrice.gt(startPrice);
    if (rests) plan.resting.push(slot.index);
    else if (openOnStart) plan.takerOpenings.push(slot.index);
    else plan.heldBack.push(slot.index);
  }
  return plan;
}

/** The fill model a report names (ADR-0033 point 10); bump it when a fill rule changes. */
export const GRID_REPLAY_MODEL_VERSION = 1;

export const GRID_REPLAY_NOT_MODELLED = [
  "funding",
  "slippage",
  "partial-fills",
  "queue-position",
  "outages",
] as const;

interface RestingOrder {
  leg: "open" | "close";
  price: Decimal;
}

function sideOf(slot: GridSlot, leg: "open" | "close"): "buy" | "sell" {
  return (slot.side === "long") === (leg === "open") ? "buy" : "sell";
}

/** The stop the candle reaches first: a gap at the open, else the nearest to the open. */
function reachedStop(
  stops: readonly GridPriceStop[],
  c: { open: Decimal; high: Decimal; low: Decimal },
): { price: Decimal; level: Decimal; reached: Decimal } | null {
  let best: { price: Decimal; distance: Decimal; level: Decimal; reached: Decimal } | null = null;
  for (const { op, price } of stops) {
    const down = op === "lt" || op === "lte";
    const touched = down ? c.low.lte(price) : c.high.gte(price);
    if (!touched) continue;
    const gapped = down ? c.open.lte(price) : c.open.gte(price);
    const at = gapped ? c.open : price;
    const distance = gapped ? new Decimal(0) : at.minus(c.open).abs();
    if (best === null || distance.lt(best.distance)) best = { price: at, distance, level: price, reached: down ? c.low : c.high };
  }
  return best && { price: best.price, level: best.level, reached: best.reached };
}

export function replayGrid(input: GridReplayInput): GridReplayResult {
  const { slots, makerFeeRate, takerFeeRate, trail } = input;
  let stops = input.stops;
  const closed = input.candles.filter((c) => c.open_time_ms + input.candleMs <= input.asOfMs);
  const orders = new Map<number, RestingOrder>();
  const heldAt = new Map<number, Decimal>();
  // Every slot the replay has met: a window that moved on keeps the levels it
  // left, because one of them may still hold a position.
  const known = new Map<number, GridSlot>(slots.map((s) => [s.index, s]));
  let trailShifts = 0;
  for (const index of input.restingOpenings) {
    const slot = known.get(index);
    if (slot) orders.set(index, { leg: "open", price: slot.openPrice });
  }

  const held = new Set(input.heldBack ?? []);
  const fills: GridReplayFill[] = [];
  const fees = { maker: new Decimal(0), taker: new Decimal(0) };
  let realised = new Decimal(0);
  let stopped: GridReplayResult["stopped"] = null;
  let read = 0;
  let lastClose: Decimal | null = null;

  const book = (
    candleIndex: number,
    slot: GridSlot,
    leg: "open" | "close",
    price: Decimal,
    liquidity: "maker" | "taker",
  ) => {
    const rate = liquidity === "maker" ? makerFeeRate : takerFeeRate;
    const fee = price.times(slot.quantity).times(rate);
    fees[liquidity] = fees[liquidity].plus(fee);
    fills.push({ candleIndex, slotIndex: slot.index, leg, side: sideOf(slot, leg), price, quantity: slot.quantity, liquidity, fee });
    if (leg === "open") {
      heldAt.set(slot.index, price);
    } else {
      const entry = heldAt.get(slot.index) ?? price;
      const move = slot.side === "long" ? price.minus(entry) : entry.minus(price);
      realised = realised.plus(move.times(slot.quantity));
      heldAt.delete(slot.index);
    }
  };

  for (let i = 0; i < closed.length; i++) {
    const raw = closed[i];
    read = i + 1;
    const c = {
      open: new Decimal(raw.open),
      high: new Decimal(raw.high),
      low: new Decimal(raw.low),
    };
    lastClose = new Decimal(raw.close);

    // An order a fill creates joins the book only after the candle: it is never
    // eligible in the candle that created it (ADR-0033 rule 4).
    const created: [number, RestingOrder][] = [];
    if (i === 0) {
      // Taken at the start, before the candle's stop can act (pessimistic): the
      // order stands at the level's own line, so it fills there, never beyond.
      for (const index of input.takerOpenings ?? []) {
        const slot = known.get(index);
        if (!slot) continue;
        book(0, slot, "open", slot.openPrice, "taker");
        const next = counterOrderOf(slot, "open");
        created.push([index, { leg: next.leg, price: next.price }]);
      }
    }

    const stop = reachedStop(stops, c);
    if (stop !== null) {
      for (const slot of known.values()) {
        if (heldAt.has(slot.index)) book(i, slot, "close", stop.price, "taker");
      }
      orders.clear();
      stopped = { candleIndex: i, ...stop };
      break;
    }

    for (const slot of known.values()) {
      const order = orders.get(slot.index);
      if (!order) continue;
      const buy = sideOf(slot, order.leg) === "buy";
      const through = buy ? c.low.lt(order.price) : c.high.gt(order.price);
      if (!through) continue;
      const gapped = buy ? c.open.lt(order.price) : c.open.gt(order.price);
      book(i, slot, order.leg, gapped ? c.open : order.price, "maker");
      const next = counterOrderOf(slot, order.leg);
      orders.delete(slot.index);
      created.push([slot.index, { leg: next.leg, price: next.price }]);
    }
    for (const [index, order] of created) orders.set(index, order);

    // A held-back level rests from the next candle on once a candle has closed
    // on the line it would close on, so the line just crossed stays empty
    // (BUG-0896); the runtime watches ticks, this reads closed candles only.
    for (const index of [...held]) {
      const slot = known.get(index);
      if (!slot) continue;
      const close = new Decimal(raw.close);
      const passed = slot.side === "long" ? close.gte(slot.closePrice) : close.lte(slot.closePrice);
      if (!passed) continue;
      held.delete(index);
      orders.set(index, { leg: "open", price: slot.openPrice });
    }

    // One step at most per closed candle, read on the close (ADR-0027 point 15).
    if (
      trail !== undefined &&
      gridTrailShiftDue(
        trail.side,
        trail.range,
        trail.lines,
        trailShifts,
        lastClose,
        { maxShifts: trail.maxShifts, limitPrice: trail.limitPrice },
        trail.priceStep,
      )
    ) {
      const next = gridTrailedSlots(
        trail.side,
        trail.range,
        trail.lines,
        slots,
        trailShifts + 1,
        trail.priceStep,
        // A level the window left is already known; none is rebuilt.
        new Set<number>(),
      );
      // A window that cannot be built stays put, as in the runtime.
      if (next.ok) {
        trailShifts += 1;
        for (const slot of next.value.slots) known.set(slot.index, slot);
        stops = trail.stopsAt?.(trailShifts) ?? stops;
        // The runtime cancels the resting openings and places the window again
        // against the close: a level on the resting side rests, another is
        // held back; a level holding a position keeps its closing order.
        for (const [index, order] of [...orders]) if (order.leg === "open") orders.delete(index);
        held.clear();
        for (const slot of next.value.slots) {
          if (heldAt.has(slot.index)) continue;
          const rests =
            slot.side === "long" ? slot.openPrice.lt(lastClose) : slot.openPrice.gt(lastClose);
          if (rests) orders.set(slot.index, { leg: "open", price: slot.openPrice });
          else held.add(slot.index);
        }
      }
    }
  }

  let unrealised = new Decimal(0);
  if (lastClose !== null) {
    for (const slot of known.values()) {
      const entry = heldAt.get(slot.index);
      if (!entry) continue;
      const move = slot.side === "long" ? lastClose.minus(entry) : entry.minus(lastClose);
      unrealised = unrealised.plus(move.times(slot.quantity));
    }
  }

  return {
    candlesRead: read,
    candlesAvailable: closed.length,
    fills,
    realisedPnl: realised,
    unrealisedPnl: unrealised,
    fees,
    equity: realised.plus(unrealised).minus(fees.maker).minus(fees.taker),
    stopped,
    trailShifts,
    notModelled: [...GRID_REPLAY_NOT_MODELLED],
  };
}
