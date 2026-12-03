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
 * FEAT-0873 — the stops of a grid that are a pure price threshold (ADR-0027
 * point 16), read against every settled mark price instead of waiting for the
 * close of the evaluation timeframe.
 *
 * Pure: the stop of a relative range, and a top-level `stop_out` comparison or
 * cross of a price field (last or mark) against a constant. Anything else — an
 * indicator, an account value, a group, an external feed — has a meaning only
 * on a closed candle and stays there. The candle-close path still reads every
 * stop, so a price stop missed by the tick path is caught at the close.
 */

import { Decimal } from "decimal.js";
import type { CompareOp, Condition, GridDocument, Operand } from "../../lib/rules/types";

export type GridPriceStopOp = "lt" | "lte" | "gt" | "gte";

export interface GridPriceStop {
  op: GridPriceStopOp;
  price: Decimal;
}

const MIRRORED: Record<GridPriceStopOp, GridPriceStopOp> = {
  lt: "gt",
  lte: "gte",
  gt: "lt",
  gte: "lte",
};

function isPriceOperand(operand: Operand): boolean {
  return operand.kind === "price";
}

function constantOf(operand: Operand): Decimal | null {
  if (operand.kind !== "constant") return null;
  try {
    const value = new Decimal(operand.value);
    return value.isFinite() && value.gt(0) ? value : null;
  } catch {
    return null;
  }
}

function thresholdOp(op: CompareOp): GridPriceStopOp | null {
  return op === "lt" || op === "lte" || op === "gt" || op === "gte" ? op : null;
}

function priceStopOf(condition: Condition): GridPriceStop | null {
  if (condition.kind === "compare") {
    const op = thresholdOp(condition.op);
    if (op === null) return null;
    if (isPriceOperand(condition.left)) {
      const price = constantOf(condition.right);
      return price === null ? null : { op, price };
    }
    if (isPriceOperand(condition.right)) {
      const price = constantOf(condition.left);
      return price === null ? null : { op: MIRRORED[op], price };
    }
    return null;
  }
  if (condition.kind === "cross") {
    if (condition.direction === "any") return null;
    // Crossing below a line on a tick is being below it; a constant on the
    // left crossing above the price is the price crossing below it.
    if (isPriceOperand(condition.left)) {
      const price = constantOf(condition.right);
      if (price === null) return null;
      return { op: condition.direction === "below" ? "lt" : "gt", price };
    }
    if (isPriceOperand(condition.right)) {
      const price = constantOf(condition.left);
      if (price === null) return null;
      return { op: condition.direction === "below" ? "gt" : "lt", price };
    }
  }
  return null;
}

/**
 * Every pure price stop of `grid`; `rangeStop` is the run's resolved relative
 * stop, `upperRangeStop` a neutral grid's second one above the range.
 */
export function gridPriceStops(
  grid: Pick<GridDocument, "side" | "stop_out">,
  rangeStop?: Decimal,
  upperRangeStop?: Decimal,
): GridPriceStop[] {
  const stops: GridPriceStop[] = [];
  if (rangeStop !== undefined) {
    // A relative stop fires on a close at or through it (ADR-0027 point 12).
    // A neutral grid's `stop` is the one below its range (point 14).
    stops.push({ op: grid.side === "short" ? "gte" : "lte", price: rangeStop });
  }
  if (upperRangeStop !== undefined && grid.side === "neutral") {
    stops.push({ op: "gte", price: upperRangeStop });
  }
  for (const condition of grid.stop_out) {
    const stop = priceStopOf(condition);
    if (stop !== null) stops.push(stop);
  }
  return stops;
}

/** True when `price` has reached any of `stops`. */
export function priceStopReached(stops: readonly GridPriceStop[], price: Decimal): boolean {
  return stops.some(({ op, price: line }) => {
    switch (op) {
      case "lt":
        return price.lt(line);
      case "lte":
        return price.lte(line);
      case "gt":
        return price.gt(line);
      case "gte":
        return price.gte(line);
    }
  });
}

/**
 * FEAT-0874 — the price at which each direction's levels are stopped first:
 * for the long levels the highest stop the price reaches by falling, for the
 * short levels the lowest it reaches by rising. Any stop holding stops the
 * grid, so the first one reached is the one a liquidation must lie beyond.
 * `null` when no pure price stop guards that direction.
 */
export function protectiveStopPrices(stops: readonly GridPriceStop[]): {
  long: Decimal | null;
  short: Decimal | null;
} {
  let long: Decimal | null = null;
  let short: Decimal | null = null;
  for (const { op, price } of stops) {
    if (op === "lt" || op === "lte") {
      long = long === null || price.gt(long) ? price : long;
    } else {
      short = short === null || price.lt(short) ? price : short;
    }
  }
  return { long, short };
}
