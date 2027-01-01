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
import { gridLines, gridSlots, type GridRange, type GridSlot } from "./gridLadder";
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
    expect(result.stopped).toMatchObject({ candleIndex: 0, price: D(90) });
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
  it("rests a held-back level only after a candle closes on the line above it, from the next candle on", () => {
    const base = { slots: [ladder[2]], restingOpenings: [], heldBack: [2] };
    const early = replayGrid(input([candle(0, 125, 126, 100, 119)], base));
    expect(early.fills).toHaveLength(0);

    const released = replayGrid(
      input([candle(0, 121, 131, 121, 130), candle(1, 130, 130, 119, 121), candle(2, 121, 121, 118, 119)], base),
    );
    // released by candle 0's close on 130, the slot's selling line; candle 1 trades through 120
    // (a close on 125, between the opening and the closing line, would release nothing: next test)
    expect(released.fills.map((f) => [f.candleIndex, f.leg])).toEqual([[1, "open"]]);
  });

  it("does not release a held-back level on a close between its opening and closing line", () => {
    const result = replayGrid(
      input([candle(0, 121, 126, 121, 125), candle(1, 125, 125, 119, 121)], {
        slots: [ladder[2]],
        restingOpenings: [],
        heldBack: [2],
      }),
    );

    expect(result.fills).toHaveLength(0);
  });

  it("keeps the line last crossed empty: a close past it but short of the next line releases nothing", () => {
    const result = replayGrid(
      input([candle(0, 121, 122, 121, 121), candle(1, 121, 121, 120, 120), candle(2, 120, 120, 118, 119)], {
        slots: [ladder[2]],
        restingOpenings: [],
        heldBack: [2],
      }),
    );

    expect(result.fills).toHaveLength(0);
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

describe("replayGrid — a trailing window (FEAT-0872, ADR-0027 point 15)", () => {
  // Long grid 100–200 in steps of 25: the first shift is due on a close above 225.
  const range: GridRange = { lower: D(100), upper: D(200), levelCount: 4, spacing: "arithmetic" };
  const lines = (() => {
    const l = gridLines(range);
    if (!l.ok) throw new Error(l.reason);
    return l.value;
  })();
  const base = (() => {
    const s = gridSlots("long", lines, D(1000));
    if (!s.ok) throw new Error(s.reason);
    return s.value;
  })();
  const trailInput = (candles: EvaluationCandle[], extra: Partial<GridReplayInput> = {}, limit = 300) =>
    input(candles, {
      slots: base,
      restingOpenings: [0, 1, 2, 3],
      trail: { side: "long", range, lines, maxShifts: 3, limitPrice: D(limit) },
      ...extra,
    });
  const flat = (i: number) => candle(i, 210, 211, 209, 210);
  const jump = (i: number, close: number) => candle(i, 210, close + 1, 209, close);

  it("moves the window one step on a close past the next line and rests the shifted-in level", () => {
    const result = replayGrid(trailInput([flat(0), jump(1, 230), candle(2, 230, 231, 199, 230)]));

    expect(result.trailShifts).toBe(1);
    expect(result.fills.map((f) => [f.slotIndex, f.leg, f.price.toString()])).toEqual([[4, "open", "200"]]);
  });

  it("does not move on a close at the next line, nor past the limit price", () => {
    const at = replayGrid(trailInput([flat(0), jump(1, 225)]));
    const capped = replayGrid(trailInput([flat(0), jump(1, 230)], {}, 224));

    expect(at.trailShifts).toBe(0);
    expect(capped.trailShifts).toBe(0);
  });

  it("keeps the closing order of a level the window left", () => {
    // Candle 1 fills levels 0 and 1 on its way down, then closes at 230: the
    // window moves and level 0 leaves it while it still holds a position.
    const result = replayGrid(
      trailInput([candle(0, 150, 151, 149, 150), candle(1, 150, 240, 99, 230), candle(2, 230, 231, 229, 230)]),
    );

    expect(result.trailShifts).toBe(1);
    const closes = result.fills.filter((f) => f.leg === "close").map((f) => f.slotIndex);
    expect(closes).toContain(0);
  });

  it("cancels the opening of a level the window left, so it never opens again", () => {
    const result = replayGrid(trailInput([flat(0), jump(1, 230), candle(2, 230, 231, 90, 100)]));

    expect(result.fills.map((f) => f.slotIndex)).not.toContain(0);
    expect(result.fills.map((f) => f.slotIndex)).toContain(1);
  });

  it("moves the price stop with the window", () => {
    const stopsAt = (shifts: number) => [{ op: "lte" as const, price: D(100).plus(25 * shifts) }];
    const result = replayGrid(
      trailInput([flat(0), jump(1, 230), candle(2, 230, 231, 124, 230)], {
        stops: stopsAt(0),
        trail: { side: "long", range, lines, maxShifts: 3, limitPrice: D(300), stopsAt },
      }),
    );

    expect(result.stopped).toMatchObject({ candleIndex: 2, price: D(125), level: D(125) });
  });
});

describe("BUG-1032: what was available and what stopped the run", () => {
  it("counts every closed candle and names stop and reaching price after a first-candle stop", () => {
    const candle = (i: number, low: string) => ({
      open_time_ms: i * 60_000,
      open: "70",
      high: "71",
      low,
      close: "70",
      volume: "1",
    });
    const result = replayGrid({
      slots: [],
      restingOpenings: [],
      stops: [{ op: "lte", price: new Decimal("68") }],
      candles: [candle(0, "67"), candle(1, "69"), candle(2, "69")],
      candleMs: 60_000,
      asOfMs: 3 * 60_000,
      makerFeeRate: new Decimal(0),
      takerFeeRate: new Decimal(0),
    });

    expect([result.candlesRead, result.candlesAvailable]).toEqual([1, 3]);
    expect(result.stopped?.level.toString()).toBe("68");
    expect(result.stopped?.reached.toString()).toBe("67");
  });
});

describe("BUG-1032: level and reaching price of a stop", () => {
  const stopped = (stops: Parameters<typeof replayGrid>[0]["stops"], open: string, high: string, low: string) => {
    const result = replayGrid({
      slots: [],
      restingOpenings: [],
      stops,
      candles: [{ open_time_ms: 0, open, high, low, close: open, volume: "1" }],
      candleMs: 60_000,
      asOfMs: 60_000,
      makerFeeRate: new Decimal(0),
      takerFeeRate: new Decimal(0),
    }).stopped;
    return [result?.price.toString(), result?.level.toString(), result?.reached.toString()];
  };
  const below = { op: "lte" as const, price: new Decimal("68") };
  const above = { op: "gte" as const, price: new Decimal("75") };

  it("keeps the stop as level when the candle gaps past it", () => {
    expect(stopped([below], "66", "67", "65")).toEqual(["66", "68", "65"]);
  });

  it("reads the high for a stop above", () => {
    expect(stopped([above], "70", "76", "69")).toEqual(["75", "75", "76"]);
  });

  it("describes the stop nearer the open when one candle touches both", () => {
    expect(stopped([below, above], "74", "76", "67")).toEqual(["75", "75", "76"]);
  });
});
