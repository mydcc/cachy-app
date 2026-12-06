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
 * FEAT-0819 stage 2 — the grid ladder's arithmetic, case by case.
 *
 * Money-path tests: every expected value is a decimal string worked out by
 * hand in the comment beside it, never a float the code under test produced.
 */

import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";

import {
  counterOrderOf,
  gridBufferLine,
  gridExposure,
  gridLines,
  gridLineAt,
  gridSlots,
  gridTrailReach,
  gridTrailShiftDue,
  gridTrailedSlots,
  gridWorstCase,
  minimumViableSpacing,
  gridSlotsBelowFee,
  narrowestSpacing,
  type GridRange,
} from "./gridLadder";

const d = (value: string | number) => new Decimal(value);
const strings = (values: Decimal[]) => values.map((v) => v.toString());

function range(overrides: Partial<GridRange> = {}): GridRange {
  return { lower: d("100"), upper: d("200"), levelCount: 4, spacing: "arithmetic", ...overrides };
}

function linesOf(overrides: Partial<GridRange> = {}, priceStep?: Decimal): Decimal[] {
  const result = gridLines(range(overrides), priceStep);
  if (!result.ok) throw new Error(`expected lines, got ${result.reason}`);
  return result.value;
}

describe("grid lines", () => {
  it("places arithmetic lines at equal amounts, both bounds included", () => {
    // 100 to 200 in four intervals of 25.
    expect(strings(linesOf())).toEqual(["100", "125", "150", "175", "200"]);
  });

  it("places geometric lines at an equal ratio and ends exactly on the upper bound", () => {
    // 100 to 400 in two intervals: ratio 2.
    expect(strings(linesOf({ upper: d("400"), levelCount: 2, spacing: "geometric" }))).toEqual([
      "100",
      "200",
      "400",
    ]);
    const lines = linesOf({ upper: d("150"), levelCount: 6, spacing: "geometric" });
    expect(lines).toHaveLength(7);
    expect(lines[6].toString()).toBe("150");
  });

  it("rounds each line to the price step", () => {
    // 100 to 101 in three intervals: 100, 100.333…, 100.666…, 101 → step 0.1.
    expect(strings(linesOf({ upper: d("101"), levelCount: 3 }, d("0.1")))).toEqual([
      "100",
      "100.3",
      "100.7",
      "101",
    ]);
  });

  it("refuses a ladder whose rounded lines collapse into one another", () => {
    // 100 to 101 in ten intervals of 0.1 cannot survive a step of 1.
    expect(gridLines(range({ upper: d("101"), levelCount: 10 }), d("1"))).toEqual({
      ok: false,
      reason: "levels-collapse",
    });
  });

  it("keeps the bounds inside the range when they are off the price step", () => {
    // 100 to 101.3 in two levels, step 0.5: the upper bound 101.3 rounds
    // *down* to 101, never up to 101.5, which would rest outside the range.
    expect(strings(linesOf({ upper: d("101.3"), levelCount: 2 }, d("0.5")))).toEqual([
      "100",
      "100.5",
      "101",
    ]);
    // A lower bound of 100.2 rounds *up* to 100.5, never down to 100.
    const lines = linesOf({ lower: d("100.2"), upper: d("102"), levelCount: 3 }, d("0.5"));
    expect(lines[0].gte("100.2")).toBe(true);
    expect(lines[lines.length - 1].lte("102")).toBe(true);
  });

  it("keeps every line inside the document's bounds for any off-step bound", () => {
    for (const [lower, upper] of [["100.2", "101.3"], ["99.99", "110.01"], ["0.0333", "0.0999"]]) {
      const result = gridLines(range({ lower: d(lower), upper: d(upper), levelCount: 5 }), d("0.001"));
      if (!result.ok) continue;
      for (const line of result.value) {
        expect(line.gte(lower) && line.lte(upper), `${lower}..${upper}: ${line}`).toBe(true);
      }
    }
  });

  it("refuses a bound that rounds inward past its neighbour", () => {
    expect(gridLines(range({ lower: d("100.2"), upper: d("100.4"), levelCount: 2 }), d("0.5"))).toEqual({
      ok: false,
      reason: "levels-collapse",
    });
  });

  it("refuses a range that is not a number", () => {
    for (const bad of [d(NaN), d(Infinity)]) {
      expect(gridLines(range({ lower: bad }))).toEqual({ ok: false, reason: "invalid-input" });
      expect(gridLines(range({ upper: bad }))).toEqual({ ok: false, reason: "invalid-input" });
    }
  });

  it("refuses an invalid range or level count", () => {
    expect(gridLines(range({ upper: d("100") }))).toEqual({ ok: false, reason: "invalid-range" });
    expect(gridLines(range({ lower: d("0") }))).toEqual({ ok: false, reason: "invalid-range" });
    expect(gridLines(range({ levelCount: 1 }))).toEqual({ ok: false, reason: "invalid-range" });
    expect(gridLines(range({ levelCount: 2.5 }))).toEqual({ ok: false, reason: "invalid-range" });
  });
});

describe("grid slots", () => {
  it("has one slot per level and one line more than levels, so no counter-order leaves the range", () => {
    const lines = linesOf();
    const result = gridSlots("long", lines, d("1000"));
    if (!result.ok) throw new Error(result.reason);

    expect(result.value).toHaveLength(4);
    const top = result.value[3];
    expect(top.closePrice.toString()).toBe("200");
    for (const slot of result.value) {
      expect(slot.openPrice.gte(lines[0]) && slot.closePrice.lte(lines[4])).toBe(true);
    }
  });

  it("opens a long slot on its lower line and a short slot on its upper line", () => {
    const lines = linesOf();
    const long = gridSlots("long", lines, d("1000"));
    const short = gridSlots("short", lines, d("1000"));
    if (!long.ok || !short.ok) throw new Error("expected slots");

    expect(long.value[0].openPrice.toString()).toBe("100");
    expect(long.value[0].closePrice.toString()).toBe("125");
    expect(short.value[0].openPrice.toString()).toBe("125");
    expect(short.value[0].closePrice.toString()).toBe("100");
  });

  it("places exactly levelCount opening orders", () => {
    for (const levelCount of [2, 7, 100]) {
      const result = gridSlots("long", linesOf({ levelCount }), d("1000000"));
      if (!result.ok) throw new Error(result.reason);
      expect(result.value).toHaveLength(levelCount);
    }
  });

  it("splits the budget evenly and rounds each quantity down to the step", () => {
    // 1000 over four slots is 250 each. At 100: 2.5; at 125: 2; at 150:
    // 1.666… → 1.66; at 175: 1.428… → 1.42 with a step of 0.01.
    const result = gridSlots("long", linesOf(), d("1000"), d("0.01"));
    if (!result.ok) throw new Error(result.reason);

    expect(strings(result.value.map((s) => s.quantity))).toEqual(["2.5", "2", "1.66", "1.42"]);
  });

  it("never spends more than the budget", () => {
    for (const [budget, step] of [
      ["1000", "0.01"],
      ["333.33", "0.001"],
      ["50", "0.1"],
      ["7", "0.0001"],
    ]) {
      const result = gridSlots("long", linesOf(), d(budget), d(step));
      if (!result.ok) continue;
      const spent = result.value.reduce((sum, s) => sum.plus(s.quantity.times(s.openPrice)), d(0));
      expect(spent.lte(d(budget)), `${budget} @ ${step}: spent ${spent}`).toBe(true);
    }
  });

  it("never spends more than the budget even with no quantity step", () => {
    // At 20 significant digits a half-up quotient can overshoot by one unit;
    // the sum is measured at 60 digits so the check itself cannot round.
    const Exact = Decimal.clone({ precision: 60 });
    for (const [budget, lower, upper, levelCount] of [
      ["1040", "100", "163", 9], // the reviewer's reproduction
      ["1000", "100", "200", 7],
      ["777.77", "10", "1234.5", 13],
      ["1", "1", "3", 3],
    ] as const) {
      const lines = gridLines({ lower: d(lower), upper: d(upper), levelCount, spacing: "arithmetic" });
      if (!lines.ok) throw new Error(lines.reason);
      const result = gridSlots("long", lines.value, d(budget));
      if (!result.ok) throw new Error(result.reason);
      const spent = result.value.reduce(
        (sum, slot) => sum.plus(new Exact(slot.quantity.toString()).times(new Exact(slot.openPrice.toString()))),
        new Exact(0),
      );
      expect(spent.lte(new Exact(budget)), `${budget}: spent ${spent}`).toBe(true);
    }
  });

  it("refuses a budget or a line that is not a number", () => {
    const lines = linesOf();
    for (const bad of [d(NaN), d(Infinity)]) {
      expect(gridSlots("long", lines, bad)).toEqual({ ok: false, reason: "invalid-input" });
      expect(gridSlots("long", [d(100), bad], d("1000"))).toEqual({ ok: false, reason: "invalid-input" });
    }
  });

  it("refuses a budget whose share buys less than one step, instead of thinning the ladder", () => {
    // 10 over four slots is 2.5 each; at 175 that is 0.0142…, below a step of 0.1.
    expect(gridSlots("long", linesOf(), d("10"), d("0.1"))).toEqual({
      ok: false,
      reason: "slot-below-step",
    });
  });
});

describe("counter-orders", () => {
  it("an opening fill makes the closing order due, and a closing fill the opening one", () => {
    const result = gridSlots("long", linesOf(), d("1000"));
    if (!result.ok) throw new Error(result.reason);
    const slot = result.value[1];

    expect(counterOrderOf(slot, "open")).toEqual({ leg: "close", price: slot.closePrice });
    expect(counterOrderOf(slot, "close")).toEqual({ leg: "open", price: slot.openPrice });
  });
});

describe("fees against spacing", () => {
  it("names the spacing at which a round trip only breaks even", () => {
    // f = 0.0006: 2f / (1 − f) = 0.0012 / 0.9994.
    expect(minimumViableSpacing(d("0.0006"))?.toString()).toBe(d("0.0012").div("0.9994").toString());
    expect(minimumViableSpacing(d("0"))?.toString()).toBe("0");
  });

  it("has no break-even spacing for a rate that is not a fee", () => {
    for (const bad of [d("1"), d("1.5"), d("-0.001"), d(NaN), d(Infinity)]) {
      expect(minimumViableSpacing(bad), bad.toString()).toBeNull();
    }
  });

  it("a cycle at exactly the minimum spacing earns zero after fees", () => {
    const f = d("0.0006");
    const buy = d("100");
    const sell = buy.times((minimumViableSpacing(f) ?? d(NaN)).plus(1));
    const pnl = sell.minus(buy).minus(buy.plus(sell).times(f));
    // Zero within decimal.js's 20 significant digits on a price of 100.
    expect(pnl.abs().lt(d("1e-15")), pnl.toString()).toBe(true);
  });

  it("finds the narrowest slot of a geometric ladder", () => {
    // Ratio 2 everywhere: every slot spans 100 %.
    expect(narrowestSpacing(linesOf({ upper: d("400"), levelCount: 2, spacing: "geometric" }))?.toString()).toBe("1");
    // Arithmetic: the top slot is relatively the narrowest, 200 / 175 − 1.
    expect(narrowestSpacing(linesOf())?.toString()).toBe(d(200).div(175).minus(1).toString());
  });
});

describe("a ladder whose cycle loses to its fees", () => {
  const slot = (open: string, close: string) => ({
    index: 0,
    side: "long" as const,
    openPrice: d(open),
    closePrice: d(close),
    quantity: d("1"),
  });

  it("is below the fee when one slot spans no more than the break-even spacing", () => {
    const f = d("0.0006");
    const edge = d("100").times((minimumViableSpacing(f) ?? d(NaN)).plus(1));
    expect(gridSlotsBelowFee([slot("100", "110"), slot("100", edge.toString())], f)).toBe(true);
    expect(gridSlotsBelowFee([slot("100", "110"), slot("100", "100.2")], f)).toBe(false);
  });

  it("reads a short slot, which opens on the upper line, the same way", () => {
    expect(gridSlotsBelowFee([slot("100.1", "100")], d("0.0006"))).toBe(true);
  });

  it("answers below the fee for a slot without a usable lower price", () => {
    expect(gridSlotsBelowFee([slot("0", "100")], d("0.0006"))).toBe(true);
    expect(gridSlotsBelowFee([slot("-5", "100")], d("0.0006"))).toBe(true);
    expect(gridSlotsBelowFee([slot("NaN", "100")], d("0.0006"))).toBe(true);
  });

  it("answers below the fee for a rate that is not a fee", () => {
    expect(gridSlotsBelowFee([slot("100", "200")], d("1"))).toBe(true);
  });
});

describe("budget and worst case", () => {
  function worstOf(side: "long" | "short", ladder: ReturnType<typeof slots>, stop: string, equity: string) {
    const result = gridWorstCase(side, ladder, d(stop), d("0.001"), d(equity));
    if (!result.ok) throw new Error(result.reason);
    return result.value;
  }

  function slots(side: "long" | "short") {
    // Two lines, one level: 100 to 110, budget 1000 → 10 at 100 (long) or
    // 9.0909… → 9 at 110 (short) with a step of 1.
    const result = gridSlots(side, [d("100"), d("110")], d("1000"), d("1"));
    if (!result.ok) throw new Error(result.reason);
    return result.value;
  }

  it("adds the fees of both legs to the notional", () => {
    // 10 × 100 = 1000 notional; opening fee 0.001 × 1000 = 1; a full round
    // trip pays 0.001 × (1000 + 10 × 110) = 2.1. The reserve holds the
    // opening fee only: the closing fee comes out of the sale proceeds.
    const exposure = gridExposure(slots("long"), d("0.001"));
    expect(exposure.notional.toString()).toBe("1000");
    expect(exposure.openFees.toString()).toBe("1");
    expect(exposure.roundTripFees.toString()).toBe("2.1");
    expect(exposure.reserveWithFees.toString()).toBe("1001");
  });

  it("prices a long's worst case with every opening filled and the stop-out executed", () => {
    // 10 bought at 100, closed at 90: 100 lost; fees 0.001 × 10 × (100 + 90) = 1.9.
    const worst = worstOf("long", slots("long"), "90", "10000");
    expect(worst.loss.toString()).toBe("101.9");
    expect(worst.shareOfAccount?.toString()).toBe("0.01019");
  });

  it("mirrors the worst case for a short", () => {
    // 9 sold at 110, closed at 120: 90 lost; fees 0.001 × 9 × (110 + 120) = 2.07.
    const worst = worstOf("short", slots("short"), "120", "10000");
    expect(worst.loss.toString()).toBe("92.07");
  });

  it("answers no share for an account it cannot divide by", () => {
    expect(worstOf("long", slots("long"), "90", "0").shareOfAccount).toBeNull();
  });

  it("never lets a gain from a fill the stop-out preempts offset a loss", () => {
    // A stop-out at 120 over a long ladder opened at 100: the move is a
    // 200 "gain", which must not make the loss negative. Only fees remain:
    // 0.001 × 10 × (100 + 120) = 2.2.
    expect(worstOf("long", slots("long"), "120", "10000").loss.toString()).toBe("2.2");
    // And the mirror for a short opened at 110 with a stop-out at 100.
    // 0.001 × 9 × (110 + 100) = 1.89.
    expect(worstOf("short", slots("short"), "100", "10000").loss.toString()).toBe("1.89");
  });

  it("refuses a stop-out price, fee rate or account that is not usable", () => {
    const refused = { ok: false, reason: "invalid-input" };
    for (const stop of ["0", "-5"]) {
      expect(gridWorstCase("long", slots("long"), d(stop), d("0.001"), d("10000"))).toEqual(refused);
    }
    expect(gridWorstCase("long", slots("long"), d(NaN), d("0.001"), d("10000"))).toEqual(refused);
    expect(gridWorstCase("long", slots("long"), d("90"), d("-0.001"), d("10000"))).toEqual(refused);
    expect(gridWorstCase("long", slots("long"), d("90"), d("0.001"), d(NaN))).toEqual(refused);
  });
});

describe("FEAT-0871 — a neutral ladder splits at its buffer line", () => {
  // Lines 100 / 125 / 150 / 175 / 200.
  it("takes the line nearest the start price as the buffer, the lower one on a tie", () => {
    const lines = linesOf();
    expect(gridBufferLine(lines, d("140"))).toBe(2); // 150 is 10 away, 125 is 15
    expect(gridBufferLine(lines, d("137.5"))).toBe(1); // 125 and 150 both 12.5 away
    expect(gridBufferLine(lines, d("250"))).toBe(4); // above the range: all long
    expect(gridBufferLine(lines, d("50"))).toBe(0); // below the range: all short
    expect(gridBufferLine(lines, d("0"))).toBeNull();
    expect(gridBufferLine([], d("140"))).toBeNull();
  });

  it("opens longs below the buffer and shorts above it, none on the buffer line", () => {
    // Budget 1000 over four slots: 250 each, rounded down to 0.01.
    const result = gridSlots("neutral", linesOf(), d("1000"), d("0.01"), 2);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      result.value.map((s) => `${s.side}:${s.openPrice}->${s.closePrice}x${s.quantity}`),
    ).toEqual([
      "long:100->125x2.5", // 250 / 100
      "long:125->150x2", // 250 / 125
      "short:175->150x1.42", // 250 / 175 = 1.428…
      "short:200->175x1.25", // 250 / 200
    ]);
    expect(result.value.some((s) => s.openPrice.eq(150))).toBe(false);
  });

  it("refuses a neutral ladder without a buffer line inside its lines", () => {
    const refused = { ok: false, reason: "invalid-input" };
    expect(gridSlots("neutral", linesOf(), d("1000"))).toEqual(refused);
    expect(gridSlots("neutral", linesOf(), d("1000"), undefined, 5)).toEqual(refused);
    expect(gridSlots("neutral", linesOf(), d("1000"), undefined, 1.5)).toEqual(refused);
  });

  it("gives a one-sided ladder its own side on every slot", () => {
    const short = gridSlots("short", linesOf(), d("1000"));
    expect(short.ok && short.value.every((s) => s.side === "short")).toBe(true);
  });
});

describe("FEAT-0872 — a trailing ladder moves one step at a time", () => {
  const qtyStep = d("0.001");
  function slotsOf(side: "long" | "short", overrides: Partial<GridRange> = {}) {
    const result = gridSlots(side, linesOf(overrides), d("1000"), qtyStep);
    if (!result.ok) throw new Error(`expected slots, got ${result.reason}`);
    return result.value;
  }
  const view = (slots: { index: number; openPrice: Decimal; closePrice: Decimal; quantity: Decimal }[]) =>
    slots.map((s) => [s.index, s.openPrice.toString(), s.closePrice.toString(), s.quantity.toString()]);

  it("continues the spacing beyond the base lines and keeps the base lines inside", () => {
    const lines = linesOf();
    expect(gridLineAt(range(), lines, 2)?.toString()).toBe("150");
    expect(gridLineAt(range(), lines, 5)?.toString()).toBe("225");
    expect(gridLineAt(range(), lines, -2)?.toString()).toBe("50");
    expect(gridLineAt(range(), lines, -4)).toBeNull();
    const geometric = range({ lower: d("100"), upper: d("400"), levelCount: 2, spacing: "geometric" });
    const geometricLines = linesOf({ lower: d("100"), upper: d("400"), levelCount: 2, spacing: "geometric" });
    expect(gridLineAt(geometric, geometricLines, 3)?.toString()).toBe("800");
    expect(gridLineAt(geometric, geometricLines, -1)?.toString()).toBe("50");
  });

  it("answers the base slots unchanged before the first shift", () => {
    const base = slotsOf("long");
    const result = gridTrailedSlots("long", range(), linesOf(), base, 0);
    expect(result).toEqual({ ok: true, value: { slots: base, retired: [] } });
  });

  it("moves a long window up and gives the new top slot the base quantity it replaces", () => {
    const result = gridTrailedSlots("long", range(), linesOf(), slotsOf("long"), 1, undefined);
    if (!result.ok) throw new Error(result.reason);
    expect(view(result.value.slots)).toEqual([
      [1, "125", "150", "2"],
      [2, "150", "175", "1.666"],
      [3, "175", "200", "1.428"],
      [4, "200", "225", "2.5"],
    ]);
    expect(view(result.value.retired)).toEqual([[0, "100", "125", "2.5"]]);
  });

  it("moves a short window down with negative slot indices", () => {
    const result = gridTrailedSlots("short", range(), linesOf(), slotsOf("short"), 2);
    if (!result.ok) throw new Error(result.reason);
    expect(view(result.value.slots)).toEqual([
      [-2, "75", "50", "1.428"],
      [-1, "100", "75", "1.25"],
      [0, "125", "100", "2"],
      [1, "150", "125", "1.666"],
    ]);
    expect(view(result.value.retired)).toEqual([
      [2, "175", "150", "1.428"],
      [3, "200", "175", "1.25"],
    ]);
  });

  it("refuses a short window that would reach a price at or below zero", () => {
    const narrow = { lower: d("10"), upper: d("20"), levelCount: 2 };
    const base = gridSlots("short", linesOf(narrow), d("100"));
    if (!base.ok) throw new Error(base.reason);
    expect(gridTrailedSlots("short", range(narrow), linesOf(narrow), base.value, 2)).toEqual({
      ok: false,
      reason: "levels-collapse",
    });
  });

  it("shifts a long grid only on a close beyond the next line, within both bounds", () => {
    const lines = linesOf();
    const trailing = { maxShifts: 3, limitPrice: d("300") };
    expect(gridTrailShiftDue("long", range(), lines, 0, d("225"), trailing)).toBe(false);
    expect(gridTrailShiftDue("long", range(), lines, 0, d("225.01"), trailing)).toBe(true);
    // The new outer line would pass the limit.
    expect(
      gridTrailShiftDue("long", range(), lines, 0, d("230"), { maxShifts: 3, limitPrice: d("224") }),
    ).toBe(false);
    // All shifts used.
    expect(gridTrailShiftDue("long", range(), lines, 3, d("400"), trailing)).toBe(false);
    // Two shifts in: the next line is 275.
    expect(gridTrailShiftDue("long", range(), lines, 2, d("270"), trailing)).toBe(false);
    expect(gridTrailShiftDue("long", range(), lines, 2, d("276"), trailing)).toBe(true);
  });

  it("shifts a short grid only on a close below the next line, not past its limit", () => {
    const lines = linesOf();
    expect(gridTrailShiftDue("short", range(), lines, 0, d("74"), { maxShifts: 2, limitPrice: d("50") })).toBe(true);
    expect(gridTrailShiftDue("short", range(), lines, 0, d("75"), { maxShifts: 2, limitPrice: d("50") })).toBe(false);
    expect(gridTrailShiftDue("short", range(), lines, 0, d("74"), { maxShifts: 2, limitPrice: d("76") })).toBe(false);
  });

  it("estimates how far the window can move before either bound", () => {
    // Long 100–200 in steps of 25: the top line may reach 260, so two steps.
    const reach = gridTrailReach("long", range(), 10, d("260"));
    expect(reach && [reach.shifts, reach.lower.toString(), reach.upper.toString()]).toEqual([2, "150", "250"]);
    expect(gridTrailReach("long", range(), 1, d("1000"))?.shifts).toBe(1);
    const down = gridTrailReach("short", range(), 10, d("40"));
    expect(down && [down.shifts, down.lower.toString(), down.upper.toString()]).toEqual([2, "50", "150"]);
  });

  it("builds only the retired slots asked for", () => {
    const result = gridTrailedSlots("long", range(), linesOf(), slotsOf("long"), 3, undefined, new Set([1]));
    if (!result.ok) throw new Error(result.reason);
    expect(result.value.retired.map((slot) => slot.index)).toEqual([1]);
    expect(result.value.slots.map((slot) => slot.index)).toEqual([3, 4, 5, 6]);
  });

  it("stops the estimate where rounding to the price step would merge two lines", () => {
    // Geometric 1–4 in two levels: the lines below 1 are 0.5, 0.25, … and on a
    // step of 0.5 the second one rounds onto the first.
    const geometric = { lower: d("1"), upper: d("4"), levelCount: 2, spacing: "geometric" as const };
    // Unrounded: 0.5, 0.25, 0.125 all stay above the 0.1 limit.
    expect(gridTrailReach("short", geometric, 10, d("0.1"))?.shifts).toBe(3);
    expect(gridTrailReach("short", geometric, 10, d("0.1"), d("0.5"))?.shifts).toBe(1);
  });
});
