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

import { describe, it, expect } from "vitest";
import { Decimal } from "decimal.js";
import type { GridDocument } from "../../lib/rules/types";
import { runGridBacktest, type GridBacktestRun } from "./gridBacktestReport";

const D = (v: string | number) => new Decimal(v);
const MIN = 60_000;

function makeGrid(overrides: Partial<GridDocument> = {}): GridDocument {
  return {
    kind: "grid",
    schema_version: 1,
    id: "grid-1",
    name: "BTC Range Grid",
    symbol: "BTCUSDT",
    side: "long",
    evaluation_timeframe: "1h",
    lower_price: "40000",
    upper_price: "44000",
    level_count: 4,
    spacing: "arithmetic",
    sizing: { basis: "quote_budget", amount: "4000" },
    stop_out: [
      {
        kind: "compare",
        left: { kind: "price", field: "close" },
        op: "lt",
        right: { kind: "constant", value: "38000" },
        timeframe: "1h",
      },
    ],
    consequence_level: "simulate",
    enabled: true,
    provenance: { source: "human", created_at_ms: 1700000000000 },
    leverage: "2",
    ...overrides,
  };
}

const candleAt = (i: number, open: number, high: number, low: number, close: number) => ({
  open_time_ms: i * MIN,
  open: String(open),
  high: String(high),
  low: String(low),
  close: String(close),
});

function run(extra: Partial<GridBacktestRun> = {}): GridBacktestRun {
  return {
    startPrice: D(42500),
    steps: {},
    candles: [candleAt(0, 42500, 42600, 40900, 41000), candleAt(1, 41000, 41100, 40500, 40800)],
    candleMs: MIN,
    asOfMs: 1_000 * MIN,
    makerFeeRate: D("0.0002"),
    takerFeeRate: D("0.0006"),
    feeRate: D("0.0006"),
    ...extra,
  };
}

function report(grid: GridDocument, extra: Partial<GridBacktestRun> = {}) {
  const outcome = runGridBacktest(grid, run(extra));
  if (!outcome.ok) throw new Error(outcome.reason);
  return outcome.report;
}

describe("runGridBacktest — replay, liquidation path and unmodelled factors", () => {
  it("replays the document and names what it could not read", () => {
    const r = report(makeGrid());

    expect(r.replay.fills.length).toBeGreaterThan(0);
    expect(r.unmodelled).toEqual(expect.arrayContaining(["funding", "slippage", "queue-position"]));
  });

  it("adds the factors of the document the candles cannot show", () => {
    const filter = makeGrid().stop_out[0];
    const r = report(makeGrid({ trend_filter: filter }));

    expect(r.unmodelled).toContain("trend_filter");
  });

  it("asks the live gate: the stop is known, so only the unknown tiers remain a risk to confirm", () => {
    const r = report(makeGrid());

    expect(r.liquidation.gate.verdict).toBe("confirm");
    expect(r.liquidation.gate.verdict === "confirm" && r.liquidation.gate.risks).toEqual(["tiers-unknown"]);
  });

  it("refuses to say anything about a grid that states no leverage", () => {
    const grid = makeGrid();
    delete grid.leverage;

    expect(runGridBacktest(grid, run())).toEqual({ ok: false, reason: "leverage-required" });
  });

  it("reports the first closed candle that reached the worst-case liquidation price", () => {
    // At 100x the worst-case path liquidates at 42595.8, near the top level; candle 0 dips below it.
    const r = report(makeGrid({ leverage: "100" }));
    const long = r.liquidation.gate.checks.find((c) => c.direction === "long");

    expect(long?.liquidationPrice).not.toBeNull();
    expect(r.liquidation.reached.map((x) => [x.direction, x.candleIndex])).toEqual([["long", 0]]);
  });

  it("does not report a liquidation the candles never touched", () => {
    const r = report(makeGrid({ leverage: "100" }), {
      candles: [candleAt(0, 42800, 42900, 42700, 42800)],
    });

    expect(r.liquidation.reached).toEqual([]);
  });
});
