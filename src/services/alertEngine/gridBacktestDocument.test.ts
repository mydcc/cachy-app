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
import { replayGrid } from "../../lib/calculators/gridBacktest";
import { deriveGridReplay, type GridBacktestRequest } from "./gridBacktestDocument";

const D = (v: string | number) => new Decimal(v);
const MIN = 60_000;

const priceBelow = (value: string) =>
  ({
    kind: "compare",
    left: { kind: "price", field: "close" },
    op: "lt",
    right: { kind: "constant", value },
    timeframe: "1h",
  }) as const;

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
    stop_out: [priceBelow("38000")],
    consequence_level: "simulate",
    enabled: true,
    provenance: { source: "human", created_at_ms: 1700000000000 },
    leverage: "10",
    ...overrides,
  };
}

function request(extra: Partial<GridBacktestRequest> = {}): GridBacktestRequest {
  return {
    startPrice: D(42500),
    steps: {},
    candles: [],
    candleMs: MIN,
    asOfMs: 1_000 * MIN,
    makerFeeRate: D("0.0002"),
    takerFeeRate: D("0.0006"),
    ...extra,
  };
}

function derived(grid: GridDocument, extra: Partial<GridBacktestRequest> = {}) {
  const result = deriveGridReplay(grid, request(extra));
  if (!result.ok) throw new Error(result.reason);
  return result;
}

describe("deriveGridReplay — a GridDocument becomes a replay input", () => {
  it("builds the runtime's ladder and splits the openings at the start price", () => {
    const { input } = derived(makeGrid());

    expect(input.slots.map((s) => [s.index, s.side, s.openPrice.toString(), s.closePrice.toString()])).toEqual([
      [0, "long", "40000", "41000"],
      [1, "long", "41000", "42000"],
      [2, "long", "42000", "43000"],
      [3, "long", "43000", "44000"],
    ]);
    expect(input.restingOpenings).toEqual([0, 1, 2]);
    expect(input.heldBack).toEqual([3]);
    expect(input.takerOpenings).toEqual([]);
    expect(input.stops.map((s) => [s.op, s.price.toString()])).toEqual([["lt", "38000"]]);
    expect(input.trail).toBeUndefined();
  });

  it("takes the losing-side levels at once with open_on_start", () => {
    const { input } = derived(makeGrid({ open_on_start: true }));

    expect(input.takerOpenings).toEqual([3]);
    expect(input.heldBack).toEqual([]);
  });

  it("gives a neutral grid long slots below and short slots above its start price", () => {
    const { input } = derived(makeGrid({ side: "neutral", stop_out: [priceBelow("38000")] }));
    const sides = input.slots.map((s) => s.side);

    expect(sides).toContain("long");
    expect(sides).toContain("short");
    expect(input.trail).toBeUndefined();
  });

  it("hands a trailing long grid its bounds and a stop function", () => {
    const { input } = derived(makeGrid({ trailing: { max_shifts: 2, limit_price: "50000" } }));

    expect(input.trail?.side).toBe("long");
    expect(input.trail?.maxShifts).toBe(2);
    expect(input.trail?.limitPrice.toString()).toBe("50000");
    expect(input.trail?.stopsAt?.(1).map((s) => s.price.toString())).toEqual(["38000"]);
  });

  it("names what a candle replay cannot read instead of dropping it", () => {
    const withFilter = derived(makeGrid({ trend_filter: priceBelow("1") }));
    const plain = derived(makeGrid());

    expect(withFilter.unmodelled).toEqual(["trend_filter"]);
    expect(plain.unmodelled).toEqual([]);
  });

  it("refuses a relative range without an anchor", () => {
    const grid = makeGrid({
      lower_price: undefined,
      upper_price: undefined,
      relative_range: { lower_pct: "5", upper_pct: "5" } as never,
    });

    expect(deriveGridReplay(grid, request())).toEqual({ ok: false, reason: "range-anchor-missing" });
  });

  it("feeds replayGrid: a candle through a resting level fills it", () => {
    const { input } = derived(makeGrid(), {
      candles: [{ open_time_ms: 0, open: "42500", high: "42600", low: "40900", close: "41000" }],
    });
    const result = replayGrid(input);

    expect(result.fills.map((f) => [f.slotIndex, f.leg, f.price.toString()])).toEqual([
      [1, "open", "41000"],
      [2, "open", "42000"],
    ]);
  });
});
