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
 * BUG-0929: the WASM and WebGPU engines return each indicator's latest value
 * only, so their results carried no divergences, no pivot basis, a 0/0/0
 * summary and no confluence. `completeEngineResult` derives those fields.
 *
 * The guard: hand it the reference result with exactly those fields emptied
 * the way the engines leave them, and it must rebuild the reference fields
 * exactly. A change to either side's divergence scan, summary vote or pivot
 * basis turns this red.
 */

import { describe, it, expect } from "vitest";
import { Decimal } from "decimal.js";
import { calculateAllIndicators, completeEngineResult } from "./technicalsCalculator";
import { DEFAULT_INDICATOR_SETTINGS } from "../stores/indicator.svelte";
import { getEmptyData, type Kline, type TechnicalsData } from "../services/technicalsTypes";
import type { IndicatorSettings } from "../types/indicators";

/** Swinging, drifting series: enough turning points for every scanner to report. */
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
    const high = Math.max(open, close) + rand() * 1.5;
    const low = Math.min(open, close) - rand() * 1.5;
    out.push({
      time: 1_700_000_000_000 + i * 60_000,
      open: new Decimal(open.toFixed(4)),
      high: new Decimal(high.toFixed(4)),
      low: new Decimal(low.toFixed(4)),
      close: new Decimal(close.toFixed(4)),
      volume: new Decimal((1000 + rand() * 500).toFixed(2)),
    });
    prev = close;
  }
  return out;
}

/** What an engine returns: the reference's rows, every derived field as getEmptyData leaves it. */
function asEngineResult(ref: TechnicalsData): TechnicalsData {
  const empty = getEmptyData();
  return {
    ...ref,
    divergences: undefined,
    confluence: undefined,
    summary: empty.summary,
    pivotBasis: empty.pivotBasis,
  };
}

function withOverrides(overrides: Record<string, unknown>): IndicatorSettings {
  const base = structuredClone(DEFAULT_INDICATOR_SETTINGS) as unknown as Record<string, Record<string, unknown>>;
  for (const [key, value] of Object.entries(overrides)) {
    base[key] = { ...base[key], ...(value as Record<string, unknown>) };
  }
  return base as unknown as IndicatorSettings;
}

/**
 * Each case names the scanners it switches on. The scanner only reports a
 * divergence that ends at the latest candles, so one series rarely shows them
 * all; across the fixtures every named scanner must report at least once, or
 * the equality below would hold for a scanner that never ran.
 */
const CASES: [string, IndicatorSettings | undefined, string[]][] = [
  ["no settings (everything on)", undefined, ["RSI", "StochRSI", "Stoch", "CCI", "AO", "MACD"]],
  ["shipped defaults", DEFAULT_INDICATOR_SETTINGS, ["RSI", "StochRSI", "CCI", "MACD"]],
  ["CCI on close, unsmoothed stochastic", withOverrides({
    cci: { source: "close" },
    stochastic: { enabled: true, kSmoothing: 1 },
  }), ["RSI", "StochRSI", "Stoch", "CCI", "MACD"]],
  ["RSI on hl2, MACD on hlc3, custom lengths", withOverrides({
    rsi: { source: "hl2", length: 9 },
    macd: { source: "hlc3", fastLength: 8, slowLength: 21, signalLength: 5 },
    ao: { enabled: true, fastLength: 3, slowLength: 21 },
  }), ["RSI", "StochRSI", "CCI", "AO", "MACD"]],
  ["oscillators and pivots off", withOverrides({
    rsi: { enabled: false },
    stochRsi: { enabled: false },
    stochastic: { enabled: false },
    cci: { enabled: false },
    pivots: { enabled: false },
  }), ["MACD"]],
];

const FIXTURES = Array.from({ length: 40 }, (_, i) => klines(300 + i * 3, i + 1));

describe("completeEngineResult (BUG-0929)", () => {
  const data = FIXTURES[0];

  it.each(CASES)("rebuilds the reference's derived fields: %s", (_name, settings, scanners) => {
    const reported = new Set<string>();
    for (const candles of FIXTURES) {
      const ref = calculateAllIndicators(candles, settings);
      const completed = completeEngineResult(asEngineResult(ref), candles, settings);

      expect(completed.divergences).toEqual(ref.divergences);
      expect(completed.pivotBasis).toEqual(ref.pivotBasis);
      expect(completed.summary).toEqual(ref.summary);
      expect(completed.confluence).toEqual(ref.confluence);
      for (const d of ref.divergences ?? []) reported.add(d.indicator);
    }
    expect([...reported].sort()).toEqual([...scanners].sort());
  });

  it.each([
    ["strong and plain votes count alike", ["Strong Buy", "Buy", "Strong Sell", "Neutral"], { buy: 2, sell: 1, neutral: 1, action: "Buy" }],
    ["a sell majority", ["Strong Sell", "Sell", "Buy"], { buy: 1, sell: 2, neutral: 0, action: "Sell" }],
    ["buy leads sell but not neutral", ["Buy", "Buy", "Sell", "Neutral", "Neutral", "Neutral"], { buy: 2, sell: 1, neutral: 3, action: "Neutral" }],
    ["sell leads buy but not neutral", ["Sell", "Sell", "Buy", "Neutral", "Neutral", "Neutral"], { buy: 1, sell: 2, neutral: 3, action: "Neutral" }],
  ] as const)("votes the summary over the engine's rows: %s", (_name, actions, expected) => {
    // Pins the vote itself: the parity cases compare against the reference,
    // which shares the same helper and would agree with any change to it.
    const engine = getEmptyData();
    const rows = actions.map((action, i) => ({ name: `row${i}`, value: 1, signal: 0, action }));
    engine.oscillators = rows.slice(0, 2);
    engine.movingAverages = rows.slice(2);

    expect(completeEngineResult(engine, data, undefined).summary).toEqual(expected);
  });

  it("gives a confluence score and a summary over every row", () => {
    // The visible symptom: the analyst read `confluence?.score || 0`.
    const ref = calculateAllIndicators(data, DEFAULT_INDICATOR_SETTINGS);
    const completed = completeEngineResult(asEngineResult(ref), data, DEFAULT_INDICATOR_SETTINGS);
    expect(completed.confluence?.score).toBeGreaterThan(0);
    expect(completed.summary.buy + completed.summary.sell + completed.summary.neutral).toBe(
      ref.oscillators.length + ref.movingAverages.length,
    );
  });

  it("keeps the engine's own rows and leaves its result untouched", () => {
    const ref = calculateAllIndicators(data, DEFAULT_INDICATOR_SETTINGS);
    const engine = asEngineResult(ref);
    const before = structuredClone(engine);

    const completed = completeEngineResult(engine, data, DEFAULT_INDICATOR_SETTINGS);

    expect(completed).not.toBe(engine);
    expect(completed.oscillators).toBe(engine.oscillators);
    expect(completed.movingAverages).toBe(engine.movingAverages);
    expect(completed.advanced).toBe(engine.advanced);
    expect(engine).toEqual(before);
  });

  it("returns the engine result as it is when there is no previous candle", () => {
    const engine = getEmptyData();
    expect(completeEngineResult(engine, klines(1, 3), undefined)).toBe(engine);
  });
});
