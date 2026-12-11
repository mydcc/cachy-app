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
 * FEAT-0880 / ADR-0033 — the report of one backtest: the replay, the
 * liquidation path check of the same gate a live start passes (FEAT-0874), and
 * every factor the replay could not read. The paper replay never liquidates, so
 * the check says where a venue would have: the worst-case path of the ladder,
 * and the first closed candle that reached it.
 */

import { Decimal } from "decimal.js";
import { replayGrid, type GridReplayResult } from "../../lib/calculators/gridBacktest";
import type { GridFundingEstimate } from "../../lib/calculators/gridFundingEstimate";
import {
  gridLiquidationGate,
  type GridLiquidationGate,
} from "../../lib/calculators/gridLiquidationGate";
import type { GridDirection, GridDocument } from "../../lib/rules/types";
import type { PositionTier } from "../../stores/market/types";
import { deriveGridReplay, type GridBacktestRequest } from "./gridBacktestDocument";
import { protectiveStopPrices } from "./gridPriceStop";

export interface GridBacktestRun extends GridBacktestRequest {
  /** The fee rate the liquidation gate uses, as the runtime's `feeRate()`. */
  feeRate: Decimal;
  tiers?: readonly PositionTier[];
}

export interface GridLiquidationReach {
  direction: GridDirection;
  price: Decimal;
  /** The first closed candle whose range touched the price. */
  candleIndex: number;
}

export interface GridBacktestReport {
  replay: GridReplayResult;
  liquidation: {
    gate: GridLiquidationGate;
    /** Directions whose worst-case liquidation price a read candle touched. */
    reached: GridLiquidationReach[];
  };
  /** What the replay could not read: the engine's own list plus the document's. */
  unmodelled: string[];
  /**
   * FEAT-0904 — estimated funding, apart from the replay's figures. `null` when
   * the rate history does not cover the replay; absent when none was asked for.
   */
  funding?: GridFundingEstimate | null;
}

export type GridBacktestOutcome =
  | { ok: true; report: GridBacktestReport }
  | { ok: false; reason: string };

export const GRID_BACKTEST_LEVERAGE_REQUIRED = "leverage-required";

export function runGridBacktest(grid: GridDocument, run: GridBacktestRun): GridBacktestOutcome {
  if (grid.leverage === undefined) return { ok: false, reason: GRID_BACKTEST_LEVERAGE_REQUIRED };
  const derived = deriveGridReplay(grid, run);
  if (!derived.ok) return derived;

  const replay = replayGrid(derived.input);
  const gate = gridLiquidationGate({
    slots: derived.input.slots,
    leverage: new Decimal(grid.leverage),
    feeRate: run.feeRate,
    tiers: run.tiers,
    stops: protectiveStopPrices(derived.input.stops),
  });

  // The candles the replay read, by the same closed-candle rule it applies.
  const read = run.candles
    .filter((c) => c.open_time_ms + run.candleMs <= run.asOfMs)
    .slice(0, replay.candlesRead);
  const reached: GridLiquidationReach[] = [];
  for (const check of gate.checks) {
    if (check.liquidationPrice === null) continue;
    const price = check.liquidationPrice;
    const candleIndex = read.findIndex((c) =>
      check.direction === "long" ? new Decimal(c.low).lte(price) : new Decimal(c.high).gte(price),
    );
    if (candleIndex >= 0) reached.push({ direction: check.direction, price, candleIndex });
  }

  return {
    ok: true,
    report: {
      replay,
      liquidation: { gate, reached },
      unmodelled: [...replay.notModelled, ...derived.unmodelled],
    },
  };
}
