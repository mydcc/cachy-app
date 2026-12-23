// @vitest-environment node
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
import * as fc from "fast-check";
import { DivergenceScanner } from "./divergenceScanner";

describe("DivergenceScanner", () => {
  it("should deduplicate divergences and keep the widest one", () => {
    // Construct synthetic data
    // Length 50
    // Price makes Lower Lows: 100 -> 95 -> 90
    // Indicator makes Higher Lows: 30 -> 35 -> 40

    const length = 50;
    const priceLows = new Array(length).fill(110); // Default high
    const indicatorValues = new Array(length).fill(50); // Default neutral
    const priceHighs = new Array(length).fill(120); // Irrelevant for bullish

    // Set Pivots (surrounded by higher values to be pivots)
    // T-0 is index 45 (leave room for pivot confirmation)
    const idx0 = 45;
    const idx1 = 35; // T-10
    const idx2 = 25; // T-20

    // Price: Lower Lows
    priceLows[idx2] = 100;
    priceLows[idx1] = 95;
    priceLows[idx0] = 90;

    // Indicator: Higher Lows
    indicatorValues[idx2] = 30;
    indicatorValues[idx1] = 35;
    indicatorValues[idx0] = 40;

    // Run Scan
    const results = DivergenceScanner.scan(
      priceHighs,
      priceLows,
      indicatorValues,
      "RSI"
    );

    // Filter for results ending at idx0
    const duplicates = results.filter(r => r.endIdx === idx0 && r.side === "Bullish" && r.type === "Regular");

    // Expect exactly 1 result (deduplicated)
    expect(duplicates.length).toBe(1);

    // Verify it selected the WIDEST one (startIdx = idx2 = 25)
    // idx2 is the oldest pivot (furthest from idx0), representing the longest/strongest divergence
    expect(duplicates[0].startIdx).toBe(idx2);
    expect(duplicates[0].endIdx).toBe(idx0);
  });

  it("reports a divergence whose pivots sit at the edges of the scanned window", () => {
    // Length 100: only divergences ending at index >= 85 are reported, and their
    // first pivot may lie up to 60 bars back — so index 25 is the oldest pivot
    // the scan still has to find. The flat bars are pivots too (plateau), but
    // against them indicator and price both fall, which is neither divergence.
    const length = 100;
    const indicator = new Array(length).fill(50);
    const lows = new Array(length).fill(100);
    const highs = lows.map((v) => v + 1);
    indicator[25] = 10;
    lows[25] = 90;
    indicator[85] = 20; // higher indicator low ...
    lows[85] = 80; // ... at a lower price low

    const results = DivergenceScanner.scan(highs, lows, indicator, "RSI");

    expect(results).toEqual([
      {
        indicator: "RSI",
        type: "Regular",
        side: "Bullish",
        startIdx: 25,
        endIdx: 85,
        priceStart: 90,
        priceEnd: 80,
        indStart: 10,
        indEnd: 20,
      },
    ]);
  });

  it("finds the same pivots from an offset as a full search does", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 20 }), { maxLength: 120 }),
        fc.integer({ min: -10, max: 130 }),
        (values, from) => {
          expect(DivergenceScanner.findPivots(values, 2, from)).toEqual(
            DivergenceScanner.findPivots(values, 2).filter((p) => p.index >= from),
          );
        },
      ),
      { numRuns: 500 },
    );
  });

  it("reports nothing for a divergence ending one bar before the reported window", () => {
    const length = 100;
    const indicator = new Array(length).fill(50);
    const lows = new Array(length).fill(100);
    const highs = lows.map((v) => v + 1);
    indicator[24] = 10;
    lows[24] = 90;
    indicator[84] = 20;
    lows[84] = 80;

    expect(DivergenceScanner.scan(highs, lows, indicator, "RSI")).toEqual([]);
  });

  it("reports divergences newest end first", () => {
    const length = 100;
    const indicator = new Array(length).fill(50);
    const lows = new Array(length).fill(100);
    const highs = lows.map((v) => v + 1);
    indicator[25] = 10;
    lows[25] = 90;
    indicator[85] = 20;
    lows[85] = 80;
    indicator[92] = 25; // higher than at 85 ...
    lows[92] = 75; // ... at a lower price; 25 is 67 bars back, too far to pair

    const results = DivergenceScanner.scan(highs, lows, indicator, "RSI");

    expect(results.map((r) => [r.type, r.side, r.startIdx, r.endIdx])).toEqual([
      ["Regular", "Bullish", 85, 92],
      ["Regular", "Bullish", 25, 85],
    ]);
  });
});
