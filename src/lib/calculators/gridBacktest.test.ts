/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { describe, it, expect } from "vitest";
import { Decimal } from "decimal.js";
import type { GridSlot } from "./gridLadder";
import type { EvaluationCandle } from "../rules/types";
import { planGridStart, replayGrid, type GridReplayInput } from "./gridBacktest";

const MIN = 60_000;
const D = (v: string | number) => new Decimal(v);

/** One long slot: buy at 100, sell at 110, quantity 1. */
const longSlot: GridSlot = {
  index: 0,
  side: "long",
  openPrice: D(100),
  closePrice: D(110),
  quantity: D(1),
};

function candle(i: number, open: number, high: number, low: number, close: number): EvaluationCandle {
  return {
    open_time_ms: i * MIN,
    open: String(open),
    high: String(high),
    low: String(low),
    close: String(close),
  };
}

function input(candles: EvaluationCandle[], extra: Partial<GridReplayInput> = {}): GridReplayInput {
  return {
    slots: [longSlot],
    restingOpenings: [0],
    stops: [],
    candles,
    candleMs: MIN,
    asOfMs: 1_000 * MIN,
    makerFeeRate: D("0.001"),
    takerFeeRate: D("0.002"),
    ...extra,
  };
}

describe("replayGrid — ADR-0033 fill model", () => {
  it("never reads a candle that has not closed at the evaluation point", () => {
    const future = candle(5, 100, 120, 90, 110);
    const result = replayGrid(input([candle(0, 105, 106, 104, 105), future], { asOfMs: 5 * MIN }));

    expect(result.candlesRead).toBe(1);
    expect(result.fills).toHaveLength(0);
  });

  it("does not fill a resting order that is only touched", () => {
    const result = replayGrid(input([candle(0, 105, 106, 100, 104)]));

    expect(result.fills).toHaveLength(0);
  });

  it("fills a resting buy once a candle trades through it", () => {
    const result = replayGrid(input([candle(0, 105, 106, 99, 104)]));

    expect(result.fills.map((f) => [f.leg, f.price.toString(), f.liquidity])).toEqual([["open", "100", "maker"]]);
  });

  it("does not fill the counter-order in the candle that created it", () => {
    // The candle trades through 100 (buy) and through 110 (sell): only the buy fills.
    const result = replayGrid(input([candle(0, 105, 111, 99, 108)]));

    expect(result.fills.map((f) => f.leg)).toEqual(["open"]);
  });

  it("fills the counter-order from the next candle on, and books the round trip", () => {
    const result = replayGrid(input([candle(0, 105, 106, 99, 104), candle(1, 104, 111, 103, 110)]));

    expect(result.fills.map((f) => f.leg)).toEqual(["open", "close"]);
    expect(result.realisedPnl.toString()).toBe("10");
    // maker on both legs: 0.001 × (100 + 110)
    expect(result.fees.maker.toString()).toBe("0.21");
    expect(result.fees.taker.toString()).toBe("0");
  });

  it("fills at the open when the candle gaps beyond a resting order", () => {
    const result = replayGrid(input([candle(0, 95, 96, 94, 95)]));

    expect(result.fills[0].price.toString()).toBe("95");
  });

  it("books the stop first when one candle touches a level and the stop", () => {
    const result = replayGrid(
      input([candle(0, 105, 106, 89, 92)], { stops: [{ op: "lte", price: D(90) }] }),
    );

    expect(result.fills).toHaveLength(0);
    expect(result.stopped).toEqual({ candleIndex: 0, price: D(90) });
  });

  it("closes what is held at the stop with a taker fee, and stops reading", () => {
    const result = replayGrid(
      input(
        [candle(0, 105, 106, 99, 104), candle(1, 104, 105, 89, 91), candle(2, 91, 130, 90, 120)],
        { stops: [{ op: "lte", price: D(90) }] },
      ),
    );

    expect(result.fills.map((f) => [f.leg, f.liquidity])).toEqual([
      ["open", "maker"],
      ["close", "taker"],
    ]);
    expect(result.realisedPnl.toString()).toBe("-10");
    expect(result.fees.taker.toString()).toBe("0.18");
    expect(result.candlesRead).toBe(2);
  });

  it("closes at the open when the candle gaps beyond the stop", () => {
    const result = replayGrid(
      input([candle(0, 105, 106, 99, 104), candle(1, 80, 85, 78, 82)], { stops: [{ op: "lte", price: D(90) }] }),
    );

    expect(result.stopped?.price.toString()).toBe("80");
  });

  it("values what is still held at the last closed candle", () => {
    const result = replayGrid(input([candle(0, 105, 106, 99, 104), candle(1, 104, 108, 103, 107)]));

    expect(result.unrealisedPnl.toString()).toBe("7");
    expect(result.equity.toString()).toBe(
      D(0).plus(result.realisedPnl).plus(result.unrealisedPnl).minus(result.fees.maker).minus(result.fees.taker).toString(),
    );
  });

  it("names what it does not model instead of reporting zero", () => {
    const result = replayGrid(input([candle(0, 105, 106, 104, 105)]));

    expect(result.notModelled).toEqual(
      expect.arrayContaining(["funding", "slippage", "partial-fills", "queue-position", "outages"]),
    );
  });
});

const ladder: GridSlot[] = [100, 110, 120].map((p, index) => ({
  index,
  side: "long" as const,
  openPrice: D(p),
  closePrice: D(p + 10),
  quantity: D(1),
}));
const shortLadder: GridSlot[] = ladder.map((s) => ({ ...s, side: "short" as const, openPrice: s.closePrice, closePrice: s.openPrice }));

describe("planGridStart — which openings rest at the start (BUG-0875, ADR-0027 point 13)", () => {
  it("rests the long levels below the start price and holds back the others", () => {
    const plan = planGridStart(ladder, D(115), false);

    expect(plan.resting).toEqual([0, 1]);
    expect(plan.heldBack).toEqual([2]);
    expect(plan.takerOpenings).toEqual([]);
  });

  it("holds back a level that sits exactly on the start price", () => {
    expect(planGridStart(ladder, D(110), false).heldBack).toEqual([1, 2]);
  });

  it("rests the short levels above the start price", () => {
    const plan = planGridStart(shortLadder, D(115), false);

    expect(plan.resting).toEqual([1, 2]);
    expect(plan.heldBack).toEqual([0]);
  });

  it("takes the losing-side levels at once with open_on_start", () => {
    const plan = planGridStart(ladder, D(115), true);

    expect(plan.resting).toEqual([0, 1]);
    expect(plan.takerOpenings).toEqual([2]);
    expect(plan.heldBack).toEqual([]);
  });
});

describe("replayGrid — held-back levels and open_on_start", () => {
  it("rests a held-back level only after a candle closes past its line, from the next candle on", () => {
    const base = { slots: [ladder[2]], restingOpenings: [], heldBack: [2] };
    const early = replayGrid(input([candle(0, 125, 126, 100, 119)], base));
    expect(early.fills).toHaveLength(0);

    const released = replayGrid(
      input([candle(0, 121, 122, 121, 121), candle(1, 121, 121, 120, 120), candle(2, 120, 120, 118, 119)], base),
    );
    // released by candle 0's close (121 > 120); candle 1 only touches 120; candle 2 trades through
    expect(released.fills.map((f) => [f.candleIndex, f.leg])).toEqual([[2, "open"]]);
  });

  it("does not release a held-back level on a wick past its line when the candle closes short of it", () => {
    const result = replayGrid(
      input([candle(0, 119, 125, 118, 119), candle(1, 119, 119, 112, 113)], {
        slots: [ladder[2]],
        restingOpenings: [],
        heldBack: [2],
      }),
    );

    expect(result.fills).toHaveLength(0);
  });

  it("does not fill a held-back level in the candle that releases it", () => {
    const result = replayGrid(
      input([candle(0, 121, 122, 118, 121)], { slots: [ladder[2]], restingOpenings: [], heldBack: [2] }),
    );

    expect(result.fills).toHaveLength(0);
  });

  it("books a taker opening at its own line in the first candle, and rests its counter-order from the next", () => {
    const result = replayGrid(
      input([candle(0, 115, 131, 114, 130), candle(1, 130, 131, 129, 130)], {
        slots: [ladder[2]],
        restingOpenings: [],
        takerOpenings: [2],
      }),
    );

    expect(result.fills.map((f) => [f.candleIndex, f.leg, f.price.toString(), f.liquidity])).toEqual([
      [0, "open", "120", "taker"],
      [1, "close", "130", "maker"],
    ]);
    expect(result.fees.taker.toString()).toBe("0.24");
  });
});
