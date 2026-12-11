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
 * FEAT-0880 / ADR-0033 — turns a `GridDocument` into the input of
 * `replayGrid`. Every rule it applies is the runtime's own: the range
 * (`resolveGridRunRange`), the ladder (`buildGridLadder`), the start split
 * (`planGridStart`), the stops (`gridPriceStops`) and the trailed window
 * (`trailedRunRange`). What the replay cannot read from candles is named in
 * `unmodelled`, never silently dropped.
 */

import { Decimal } from "decimal.js";
import {
  planGridStart,
  type GridReplayInput,
  type GridReplayTrail,
} from "../../lib/calculators/gridBacktest";
import type { EvaluationCandle, GridDocument } from "../../lib/rules/types";
import { buildGridLadder, type GridLadderSteps } from "./gridDocumentLadder";
import { gridPriceStops } from "./gridPriceStop";
import { resolveGridRunRange, trailedRunRange } from "./gridRange";

export interface GridBacktestRequest {
  /** The anchor close of a relative range; absent for an absolute one. */
  rangeAnchor?: string;
  /** The price the run starts at: splits the openings, fixes a neutral grid's buffer line. */
  startPrice: Decimal;
  steps: GridLadderSteps;
  candles: readonly EvaluationCandle[];
  candleMs: number;
  asOfMs: number;
  makerFeeRate: Decimal;
  takerFeeRate: Decimal;
}

export type GridBacktestDerivation =
  | { ok: true; input: GridReplayInput; unmodelled: string[] }
  | { ok: false; reason: string };

export function deriveGridReplay(
  grid: GridDocument,
  request: GridBacktestRequest,
): GridBacktestDerivation {
  const range = resolveGridRunRange(grid, request.rangeAnchor);
  if (!range.ok) return range;
  const ladder = buildGridLadder(grid, range, request.steps, {
    startPrice: request.startPrice.toString(),
  });
  if (!ladder.ok) return ladder;

  const start = planGridStart(ladder.slots, request.startPrice, grid.open_on_start === true);
  const stops = gridPriceStops(grid, range.stop, range.upperStop);

  let trail: GridReplayTrail | undefined;
  if (grid.trailing !== undefined && grid.side !== "neutral") {
    trail = {
      side: grid.side,
      range: ladder.range,
      lines: ladder.lines,
      priceStep: ladder.priceStep,
      maxShifts: grid.trailing.max_shifts,
      limitPrice: new Decimal(grid.trailing.limit_price),
      stopsAt: (shifts) => {
        const moved = trailedRunRange(grid, range, shifts);
        return moved.ok ? gridPriceStops(grid, moved.stop, moved.upperStop) : stops;
      },
    };
  }

  const unmodelled: string[] = [];
  if (grid.start_trigger !== undefined) unmodelled.push("start_trigger");
  if (grid.trend_filter !== undefined) unmodelled.push("trend_filter");
  if (gridPriceStops(grid).length < grid.stop_out.length) unmodelled.push("stop_out_indicator");

  return {
    ok: true,
    unmodelled,
    input: {
      slots: ladder.slots,
      restingOpenings: start.resting,
      heldBack: start.heldBack,
      takerOpenings: start.takerOpenings,
      stops,
      ...(trail !== undefined ? { trail } : {}),
      candles: request.candles,
      candleMs: request.candleMs,
      asOfMs: request.asOfMs,
      makerFeeRate: request.makerFeeRate,
      takerFeeRate: request.takerFeeRate,
    },
  };
}
