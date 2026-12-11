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

// @vitest-environment node

/*
 * BUG-0930: `webGpuCalculator.calculate` runs the TS reference for everything
 * the shaders do not cover. It passed the price arrays in the wrong order, so
 * the rows, divergences, summary and confluence came from the wrong series,
 * and it appended its own rows (`RSI14`, `MACD_Line`, `SMA20`, …) next to the
 * reference rows as extra Neutral votes.
 *
 * The shaders are stubbed: every compute pass returns a sentinel. Shader
 * numbers are held to the JS path by the FEAT-0439 suite (`npm run test:gpu`);
 * what this guards is the assembly around them.
 */

import { describe, it, expect, vi } from "vitest";
import { Decimal } from "decimal.js";
import { WebGpuCalculator } from "./webGpuCalculator";
import { calculateAllIndicators } from "../utils/technicalsCalculator";
import { DEFAULT_INDICATOR_SETTINGS } from "../stores/indicator.svelte";
import type { Kline } from "./technicalsTypes";
import type { IndicatorSettings } from "../types/indicators";

const SENTINEL = 4242.5;

function klines(count: number, seed: number): Kline[] {
  let s = seed;
  const rand = () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
  const out: Kline[] = [];
  let prev = 100;
  for (let i = 0; i < count; i++) {
    const close = 100 + 12 * Math.sin(i / 9) + 6 * Math.sin(i / 23) + i * 0.02 + (rand() - 0.5) * 2;
    const open = prev;
    out.push({
      time: 1_700_000_000_000 + i * 3_600_000,
      open: new Decimal(open.toFixed(4)),
      high: new Decimal((Math.max(open, close) + rand() * 1.5).toFixed(4)),
      low: new Decimal((Math.min(open, close) - rand() * 1.5).toFixed(4)),
      close: new Decimal(close.toFixed(4)),
      volume: new Decimal((1000 + rand() * 500).toFixed(2)),
    });
    prev = close;
  }
  return out;
}

/** A calculator whose device exists and whose every shader pass returns the sentinel. */
function stubbedCalculator() {
  const calc = new WebGpuCalculator();
  vi.spyOn(calc, "init").mockResolvedValue(undefined);
  (calc as unknown as { device: unknown }).device = {};
  const compute = vi
    .spyOn(calc, "compute")
    .mockImplementation(async (_name: string, _shader: string, _inputs: unknown, _params: unknown, sizes: number | number[]) =>
      Array.isArray(sizes)
        ? sizes.map((n) => new Float32Array(n).fill(SENTINEL))
        : new Float32Array(sizes).fill(SENTINEL),
    );
  return { calc, compute };
}

function settingsWithGpu(): IndicatorSettings {
  const settings = structuredClone(DEFAULT_INDICATOR_SETTINGS) as IndicatorSettings;
  // The GPU block only runs while SMA is enabled.
  settings.sma = { ...settings.sma, enabled: true };
  settings.preferredEngine = "gpu";
  return settings;
}

describe("webGpuCalculator.calculate (BUG-0930)", () => {
  it.each([1, 2, 3, 4, 5])("returns the reference's rows and derived fields for the same candles (seed %i)", async (seed) => {
    const data = klines(400, seed);
    const settings = settingsWithGpu();
    const { calc, compute } = stubbedCalculator();

    const result = await calc.calculate(data, settings);
    const ref = calculateAllIndicators(data, settings);

    // The GPU block ran: its passes were called, and an advanced field it owns
    // carries the sentinel.
    expect(compute).toHaveBeenCalled();
    expect(result.advanced?.vwap).toBe(SENTINEL);

    expect(result.oscillators).toEqual(ref.oscillators);
    expect(result.movingAverages).toEqual(ref.movingAverages);
    expect(result.divergences).toEqual(ref.divergences);
    expect(result.summary).toEqual(ref.summary);
    expect(result.confluence).toEqual(ref.confluence);
    expect(result.pivotBasis).toEqual(ref.pivotBasis);
  });

  it("lists every oscillator and moving average once, none of them a shader sentinel", async () => {
    const data = klines(400, 9);
    const { calc } = stubbedCalculator();

    const result = await calc.calculate(data, settingsWithGpu());

    const keys = [...result.oscillators, ...result.movingAverages].map((row) => `${row.name}|${row.params ?? ""}`);
    expect(keys.length).toBeGreaterThan(5);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...result.oscillators, ...result.movingAverages].map((row) => row.value)).not.toContain(SENTINEL);
  });

  it("still writes the fields the GPU owns", async () => {
    const settings = settingsWithGpu();
    for (const key of ["atr", "mfi", "volumeMa", "choppiness", "bollingerBands", "superTrend", "vwap"] as const) {
      settings[key] = { ...settings[key], enabled: true } as never;
    }
    settings.volumeMa = { ...settings.volumeMa, maType: "sma" };
    const { calc } = stubbedCalculator();

    const result = await calc.calculate(klines(400, 11), settings);

    expect(result.volatility?.atr).toBe(SENTINEL);
    expect(result.volatility?.bb?.middle).toBe(SENTINEL);
    expect(result.advanced?.mfi?.value).toBe(SENTINEL);
    expect(result.advanced?.volumeMa).toBe(SENTINEL);
    expect(result.advanced?.choppiness?.value).toBe(SENTINEL);
    expect(result.advanced?.superTrend?.value).toBe(SENTINEL);
    expect(result.advanced?.vwap).toBe(SENTINEL);
  });
});
