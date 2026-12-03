import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import { gridPriceStops, priceStopReached } from "./gridPriceStop";
import type { Condition, GridDocument } from "../../lib/rules/types";

const priceVsConst = (op: "lt" | "lte" | "gt" | "gte", value: string): Condition => ({
  kind: "compare",
  left: { kind: "price", field: "close" },
  op,
  right: { kind: "constant", value },
  timeframe: "1h",
});

function grid(stopOut: Condition[], side: GridDocument["side"] = "long"): GridDocument {
  return {
    kind: "grid",
    schema_version: 1,
    id: "g",
    name: "g",
    symbol: "BTCUSDT",
    side,
    evaluation_timeframe: "1h",
    lower_price: "40000",
    upper_price: "44000",
    level_count: 4,
    spacing: "arithmetic",
    sizing: { basis: "quote_budget", amount: "4000" },
    stop_out: stopOut,
    consequence_level: "simulate",
    enabled: true,
    provenance: { source: "human", created_at_ms: 0 },
  };
}

const d = (v: string) => new Decimal(v);

describe("FEAT-0873 — pure price stops of a grid", () => {
  it("reads a price-vs-constant compare as a threshold with its own operator", () => {
    const stops = gridPriceStops(grid([priceVsConst("lt", "38000")]));
    expect(priceStopReached(stops, d("37999"))).toBe(true);
    expect(priceStopReached(stops, d("38000"))).toBe(false);
  });

  it("mirrors the operator when the constant stands on the left", () => {
    const stops = gridPriceStops(
      grid([
        {
          kind: "compare",
          left: { kind: "constant", value: "38000" },
          op: "gt",
          right: { kind: "price", field: "low", source: "mark" },
          timeframe: "1h",
        },
      ]),
    );
    expect(priceStopReached(stops, d("37999"))).toBe(true);
    expect(priceStopReached(stops, d("38001"))).toBe(false);
  });

  it("reads a cross below a constant as the price being below it", () => {
    const stops = gridPriceStops(
      grid([
        {
          kind: "cross",
          left: { kind: "price", field: "close" },
          direction: "below",
          right: { kind: "constant", value: "38000" },
          timeframe: "1h",
        },
      ]),
    );
    expect(priceStopReached(stops, d("37999"))).toBe(true);
    expect(priceStopReached(stops, d("38000"))).toBe(false);
  });

  it("adds a relative range's stop, at or through it on the losing side", () => {
    expect(priceStopReached(gridPriceStops(grid([]), d("38000")), d("38000"))).toBe(true);
    expect(priceStopReached(gridPriceStops(grid([], "short"), d("46000")), d("46000"))).toBe(true);
    expect(priceStopReached(gridPriceStops(grid([], "short"), d("46000")), d("45999"))).toBe(false);
  });

  it("leaves indicators, groups and an any-direction cross to the candle close", () => {
    const stops = gridPriceStops(
      grid([
        {
          kind: "compare",
          left: { kind: "indicator", indicator: { id: "rsi", params: { period: 14 } } },
          op: "lt",
          right: { kind: "constant", value: "30" },
          timeframe: "1h",
        },
        { kind: "group", op: "all", of: [priceVsConst("lt", "38000")] },
        {
          kind: "cross",
          left: { kind: "price", field: "close" },
          direction: "any",
          right: { kind: "constant", value: "38000" },
          timeframe: "1h",
        },
      ]),
    );
    expect(stops).toEqual([]);
  });
});

describe("FEAT-0871 — a neutral grid's relative stops", () => {
  it("watches the stop below and the one above its range", () => {
    const stops = gridPriceStops(grid([], "neutral"), d("88"), d("112"));
    expect(stops.map((s) => `${s.op}:${s.price}`)).toEqual(["lte:88", "gte:112"]);
    expect(priceStopReached(stops, d("100"))).toBe(false);
    expect(priceStopReached(stops, d("88"))).toBe(true);
    expect(priceStopReached(stops, d("112"))).toBe(true);
  });

  it("ignores an upper stop on a one-sided grid", () => {
    const stops = gridPriceStops(grid([], "long"), d("88"), d("112"));
    expect(stops.map((s) => `${s.op}:${s.price}`)).toEqual(["lte:88"]);
  });
});
