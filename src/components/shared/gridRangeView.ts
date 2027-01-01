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
 * FEAT-0851 — what a desk row shows as a grid's range.
 *
 * An absolute grid shows its prices. A relative grid shows the prices of the
 * run it anchored, and its percentages while it has no run — there are no
 * prices to show before the start.
 */
import { groupThousands } from "../../lib/i18n/formatDecimal";
import type { GridDocument } from "../../lib/rules/types";
import { resolveGridRunRange, trailedRunRange } from "../../services/alertEngine/gridRange";

/** Prices are display only; eight significant digits keep a resolved range readable. */
const DISPLAY_DIGITS = 8;

export type GridRangeView =
  | { kind: "prices"; lower: string; upper: string }
  | { kind: "relative"; below: string; above: string };

function storedPrices(grid: GridDocument): GridRangeView {
  return {
    kind: "prices",
    lower: groupThousands(grid.lower_price ?? "—"),
    upper: groupThousands(grid.upper_price ?? "—"),
  };
}

/**
 * FEAT-0872 — a trailing run shows the range it has moved to, not the one it
 * started on; `trailShifts` is the runtime record's count.
 */
export function gridRangeView(
  grid: GridDocument,
  rangeAnchor: string | undefined,
  trailShifts = 0,
): GridRangeView {
  const relative = grid.relative_range;
  if (relative === undefined && trailShifts <= 0) {
    return storedPrices(grid);
  }
  if (relative === undefined || rangeAnchor !== undefined) {
    try {
      const run = trailedRunRange(grid, resolveGridRunRange(grid, rangeAnchor), trailShifts);
      if (run.ok) {
        return {
          kind: "prices",
          lower: groupThousands(run.lower.toSignificantDigits(DISPLAY_DIGITS).toString()),
          upper: groupThousands(run.upper.toSignificantDigits(DISPLAY_DIGITS).toString()),
        };
      }
    } catch {
      // The core is not loaded: the percentages are still true.
    }
  }
  if (relative === undefined) {
    return storedPrices(grid);
  }
  return { kind: "relative", below: relative.below_pct, above: relative.above_pct };
}
