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
 * FEAT-0851 — a grid's range in prices for one run (ADR-0027 point 12).
 *
 * An absolute grid reads its own fields. A relative grid has no range until a
 * run anchors it; the core resolves it from the anchor the runtime record
 * holds. The runtime and the chart overlay both ask here, so a ladder and the
 * lines drawn for it cannot disagree.
 */

import { Decimal } from "decimal.js";
import { isRuleRefusedError, ruleSchema } from "../../lib/rules/ruleSchema";
import { gridShiftedPrice } from "../../lib/calculators/gridLadder";
import type { GridDocument } from "../../lib/rules/types";

export type GridRunRange =
  | { ok: true; lower: Decimal; upper: Decimal; stop?: Decimal; upperStop?: Decimal }
  | { ok: false; reason: string };

export function resolveGridRunRange(
  grid: GridDocument,
  rangeAnchor: string | undefined,
): GridRunRange {
  if (grid.relative_range === undefined) {
    if (grid.lower_price === undefined || grid.upper_price === undefined) {
      return { ok: false, reason: "range-missing" };
    }
    return { ok: true, lower: new Decimal(grid.lower_price), upper: new Decimal(grid.upper_price) };
  }
  if (rangeAnchor === undefined) return { ok: false, reason: "range-anchor-missing" };
  try {
    const resolved = ruleSchema.resolveGridRange(grid, rangeAnchor);
    return {
      ok: true,
      lower: new Decimal(resolved.lower),
      upper: new Decimal(resolved.upper),
      ...(resolved.stop !== undefined ? { stop: new Decimal(resolved.stop) } : {}),
      // FEAT-0871 — a neutral grid's second stop, above the range.
      ...(resolved.upper_stop !== undefined ? { upperStop: new Decimal(resolved.upper_stop) } : {}),
    };
  } catch (e) {
    if (isRuleRefusedError(e)) return { ok: false, reason: e.translationKey };
    throw e;
  }
}

/**
 * FEAT-0872 — a run range after `shifts` trailing steps (ADR-0027 point 15):
 * up for a long grid, down for a short one, by the ladder's own step. The
 * relative range's stop moves along, so the distance between the outer line
 * and the stop stays what the trader configured; `stop_out` conditions do
 * not move. Zero shifts, a neutral grid or an unresolved range answer the
 * range unchanged.
 */
export function trailedRunRange(
  grid: Pick<GridDocument, "side" | "level_count" | "spacing">,
  range: GridRunRange,
  shifts: number,
): GridRunRange {
  if (!range.ok || shifts <= 0 || grid.side === "neutral") return range;
  const ladder = {
    lower: range.lower,
    upper: range.upper,
    levelCount: grid.level_count,
    spacing: grid.spacing,
  };
  const steps = grid.side === "long" ? shifts : -shifts;
  const move = (price: Decimal) => gridShiftedPrice(ladder, price, steps);
  return {
    ok: true,
    lower: move(range.lower),
    upper: move(range.upper),
    ...(range.stop !== undefined ? { stop: move(range.stop) } : {}),
  };
}
