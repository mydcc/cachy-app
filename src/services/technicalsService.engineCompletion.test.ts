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

/*
 * BUG-0929: `calculateTechnicals` serves the market analyst and the AI
 * context. In auto mode it pins WASM, and WASM (like WebGPU) returns latest
 * values only, so both readers got no divergences and no confluence. These
 * tests stand in for each engine with a result shaped the way it returns one
 * and check that the service hands out the derived fields anyway.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Decimal } from "decimal.js";
import type { Kline, TechnicalsData } from "./technicalsTypes";
import type { IndicatorSettings } from "../types/indicators";

const engine = vi.hoisted(() => ({ result: null as TechnicalsData | null, calls: 0 }));

vi.mock("./wasmCalculator", () => ({
  wasmCalculator: {
    isAvailable: () => true,
    calculate: async () => {
      engine.calls++;
      return engine.result;
    },
  },
}));

vi.mock("./webGpuCalculator", () => ({
  WebGpuCalculator: { isSupported: async () => true },
  webGpuCalculator: {
    calculate: async () => {
      engine.calls++;
      return engine.result;
    },
  },
}));

import { technicalsService } from "./technicalsService";
import { calculateAllIndicators } from "../utils/technicalsCalculator";
import { DEFAULT_INDICATOR_SETTINGS } from "../stores/indicator.svelte";
import { getEmptyData } from "./technicalsTypes";

function klines(count: number, offset: number): Kline[] {
  return Array.from({ length: count }, (_, i) => {
    const close = 100 + 12 * Math.sin(i / 9) + 6 * Math.sin(i / 23) + offset;
    const open = 100 + 12 * Math.sin((i - 1) / 9) + 6 * Math.sin((i - 1) / 23) + offset;
    return {
      time: 1_700_000_000_000 + i * 60_000,
      open: new Decimal(open.toFixed(4)),
      high: new Decimal((Math.max(open, close) + 0.8).toFixed(4)),
      low: new Decimal((Math.min(open, close) - 0.8).toFixed(4)),
      close: new Decimal(close.toFixed(4)),
      volume: new Decimal(1000),
    };
  });
}

describe("technicalsService.calculateTechnicals completes engine results (BUG-0929)", () => {
  beforeEach(() => {
    engine.result = null;
    engine.calls = 0;
  });

  it.each(["wasm", "gpu"] as const)("fills divergences, summary and confluence on the %s path", async (preferredEngine) => {
    const data = klines(300, preferredEngine === "wasm" ? 0 : 5);
    const settings = { ...structuredClone(DEFAULT_INDICATOR_SETTINGS), preferredEngine } as IndicatorSettings;
    const ref = calculateAllIndicators(data, settings);
    const empty = getEmptyData();
    engine.result = { ...ref, divergences: undefined, confluence: undefined, summary: empty.summary, pivotBasis: empty.pivotBasis };

    const result = await technicalsService.calculateTechnicals(data, settings);

    expect(engine.calls).toBe(1);
    // The engine's rows, not a silent TS fallback.
    expect(result.oscillators).toBe(engine.result.oscillators);
    expect(ref.divergences?.length).toBeGreaterThan(0);
    expect(result.divergences).toEqual(ref.divergences);
    expect(result.summary).toEqual(ref.summary);
    expect(result.confluence).toEqual(ref.confluence);
  });
});
