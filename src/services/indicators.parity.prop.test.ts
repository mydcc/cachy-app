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
 * Wave 2c cross-engine indicator differential fuzzing & mathematical bounds suite.
 *
 * Covers:
 * 1. Differential parity between JS `computeIndicatorSeries` (`f64`) and the
 *    committed Rust/WASM `TechnicalsCalculator` (`rust_decimal`) across ALL
 *    post-warmup indices, including sub-dollar scales (`0.0005`) and series
 *    exceeding `max_history_size` (`> 200` candles).
 * 2. Warmup exactness: verifies `ParitySpec.warmup` (nulls before warmup,
 *    non-nulls at/after warmup).
 * 3. Mathematical bounds checked on BOTH JS and WASM outputs.
 * 4. Exact `Decimal` equality for WASM streaming (`initialize` + `shift`) vs.
 *    batch (`initialize`) across splits >= max configured warmup.
 * 5. Explicit differential behavior on flat (zero-range) and zero-volume series
 *    (JS suppresses rangeless/moneyless windows to `null`; WASM emits finite
 *    Decimal sentinels, zero NaN/panic).
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { Decimal } from "decimal.js";

import { computeIndicatorSeries } from "../lib/rules/indicatorSeries";
import type { EvaluationCandle, IndicatorRef } from "../lib/rules/types";

const WASM_JS = pathToFileURL(resolve(process.cwd(), "static/wasm/technicals_wasm.js")).href;
const WASM_BINARY = resolve(process.cwd(), "static/wasm/technicals_wasm_bg.wasm");
const HOUR_MS = 3_600_000;

interface WasmModule {
  default: (binary: BufferSource) => Promise<unknown>;
  TechnicalsCalculator: new () => {
    initialize(
      closes: string[],
      highs: string[],
      lows: string[],
      volumes: string[],
      times: Float64Array,
      settingsJson: string,
    ): void;
    update(o: string, h: string, l: string, c: string, v: string, t: string): string;
    shift(o: string, h: string, l: string, c: string, v: string, t: string): void;
  };
}

interface ParitySpec {
  label: string;
  ref: IndicatorRef;
  group: string;
  key: string;
  warmup: number;
  priceScaled: boolean;
}

const PARITY_SPECS: ParitySpec[] = [
  { label: "SMA(10)", ref: { id: "sma", params: { period: 10 } }, group: "movingAverages", key: "SMA10", warmup: 10, priceScaled: true },
  { label: "EMA(10)", ref: { id: "ema", params: { period: 10 } }, group: "movingAverages", key: "EMA10", warmup: 10, priceScaled: true },
  { label: "WMA(10)", ref: { id: "wma", params: { period: 10 } }, group: "movingAverages", key: "WMA10", warmup: 10, priceScaled: true },
  { label: "VWMA(10)", ref: { id: "vwma", params: { period: 10 } }, group: "movingAverages", key: "VWMA10", warmup: 10, priceScaled: true },
  { label: "HMA(9)", ref: { id: "hma", params: { period: 9 } }, group: "movingAverages", key: "HMA9", warmup: 11, priceScaled: true },
  { label: "VolMA(10)", ref: { id: "volume_ma", params: { period: 10 } }, group: "movingAverages", key: "VolMa10", warmup: 10, priceScaled: false },
  { label: "RSI(14)", ref: { id: "rsi", params: { period: 14 } }, group: "oscillators", key: "RSI14", warmup: 15, priceScaled: false },
  { label: "MOM(10)", ref: { id: "momentum", params: { period: 10 } }, group: "oscillators", key: "MOM10", warmup: 11, priceScaled: true },
  { label: "WR(14)", ref: { id: "williams_r", params: { period: 14 } }, group: "oscillators", key: "WR14", warmup: 14, priceScaled: false },
  { label: "CCI(14)", ref: { id: "cci", params: { period: 14 } }, group: "oscillators", key: "CCI14", warmup: 14, priceScaled: false },
  { label: "ATR(14)", ref: { id: "atr", params: { period: 14 } }, group: "volatility", key: "ATR14", warmup: 15, priceScaled: true },
  { label: "CHOP(14)", ref: { id: "choppiness", params: { period: 14 } }, group: "volatility", key: "CHOP14", warmup: 15, priceScaled: false },
  { label: "MFI(14)", ref: { id: "mfi", params: { period: 14 } }, group: "oscillators", key: "MFI14", warmup: 15, priceScaled: false },
  { label: "BB upper", ref: { id: "bollinger", params: { period: 10, std_dev: 2 }, output: "upper" }, group: "volatility", key: "BB10_upper", warmup: 10, priceScaled: true },
  { label: "BB middle", ref: { id: "bollinger", params: { period: 10, std_dev: 2 }, output: "middle" }, group: "volatility", key: "BB10_basis", warmup: 10, priceScaled: true },
  { label: "BB lower", ref: { id: "bollinger", params: { period: 10, std_dev: 2 }, output: "lower" }, group: "volatility", key: "BB10_lower", warmup: 10, priceScaled: true },
  { label: "STOCH %K", ref: { id: "stochastic", params: { k_period: 14, k_smoothing: 3, d_period: 3 }, output: "k" }, group: "oscillators", key: "STOCH_14-3-3.k", warmup: 16, priceScaled: false },
  { label: "STOCH %D", ref: { id: "stochastic", params: { k_period: 14, k_smoothing: 3, d_period: 3 }, output: "d" }, group: "oscillators", key: "STOCH_14-3-3.d", warmup: 18, priceScaled: false },
  { label: "MACD line", ref: { id: "macd", params: { fast_period: 12, slow_period: 26, signal_period: 9 }, output: "macd" }, group: "oscillators", key: "12-26-9.macd", warmup: 26, priceScaled: true },
  { label: "MACD signal", ref: { id: "macd", params: { fast_period: 12, slow_period: 26, signal_period: 9 }, output: "signal" }, group: "oscillators", key: "12-26-9.signal", warmup: 34, priceScaled: true },
  { label: "MACD histogram", ref: { id: "macd", params: { fast_period: 12, slow_period: 26, signal_period: 9 }, output: "histogram" }, group: "oscillators", key: "12-26-9.histogram", warmup: 34, priceScaled: true },
  { label: "ADX(14)", ref: { id: "adx", params: { period: 14 }, output: "adx" }, group: "oscillators", key: "ADX14", warmup: 28, priceScaled: false },
  { label: "+DI(14)", ref: { id: "adx", params: { period: 14 }, output: "plus_di" }, group: "oscillators", key: "ADX14_plus", warmup: 15, priceScaled: false },
  { label: "-DI(14)", ref: { id: "adx", params: { period: 14 }, output: "minus_di" }, group: "oscillators", key: "ADX14_minus", warmup: 15, priceScaled: false },
  { label: "PSAR", ref: { id: "parabolic_sar", params: { start: 0.02, increment: 0.02, max: 0.2 }, output: "value" }, group: "volatility", key: "PSAR", warmup: 2, priceScaled: true },
  { label: "SuperTrend upper", ref: { id: "super_trend", params: { period: 10, factor: 3 }, output: "upper" }, group: "volatility", key: "SuperTrend_10-3_upper", warmup: 11, priceScaled: true },
  { label: "SuperTrend lower", ref: { id: "super_trend", params: { period: 10, factor: 3 }, output: "lower" }, group: "volatility", key: "SuperTrend_10-3_lower", warmup: 11, priceScaled: true },
];

const WASM_SETTINGS = JSON.stringify({
  ema: [{ length: 10 }],
  sma: [{ length: 10 }],
  wma: [{ length: 10 }],
  vwma: [{ length: 10 }],
  hma: [{ length: 9 }],
  rsi: [{ length: 14 }],
  macd: [{ fast: 12, slow: 26, signal: 9 }],
  stoch: [{ k: 14, d: 3, smooth: 3 }],
  cci: [{ length: 14 }],
  adx: [{ length: 14 }],
  mom: [{ length: 10 }],
  wr: [{ length: 14 }],
  mfi: [{ length: 14 }],
  bb: [{ length: 10, std_dev: 2 }],
  atr: [{ length: 14 }],
  chop: [{ length: 14 }],
  supertrend: [{ length: 10, multiplier: 3 }],
  psar: [{ start: 0.02, increment: 0.02, max: 0.2 }],
  volma: [{ length: 10 }],
  vwap: [],
  pivots: [],
});

let wasm: WasmModule;

beforeAll(async () => {
  wasm = (await import(/* @vite-ignore */ WASM_JS)) as unknown as WasmModule;
  await wasm.default(readFileSync(WASM_BINARY));
});

function arbCandleSeries(minLength: number, maxLength: number): fc.Arbitrary<EvaluationCandle[]> {
  return fc
    .record({
      basePrice: fc.constantFrom(0.0005, 1, 50, 2500, 50_000),
      steps: fc.array(
        fc.record({
          pctMove: fc.oneof(
            fc.double({ min: -0.04, max: -0.002, noNaN: true, noDefaultInfinity: true }),
            fc.double({ min: 0.002, max: 0.04, noNaN: true, noDefaultInfinity: true }),
          ),
          upperWick: fc.double({ min: 0.001, max: 0.02, noNaN: true, noDefaultInfinity: true }),
          lowerWick: fc.double({ min: 0.001, max: 0.02, noNaN: true, noDefaultInfinity: true }),
          volume: fc.double({ min: 10, max: 50_000, noNaN: true, noDefaultInfinity: true }),
        }),
        { minLength, maxLength },
      ),
    })
    .map(({ basePrice, steps }) => {
      const out: EvaluationCandle[] = [];
      let prevClose = basePrice;
      const startMs = 1_700_000_000_000;
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        const open = prevClose;
        const close = Math.max(basePrice * 0.1, open * (1 + s.pctMove));
        const bodyHigh = Math.max(open, close);
        const bodyLow = Math.min(open, close);
        const high = bodyHigh * (1 + s.upperWick);
        const low = Math.max(basePrice * 0.05, bodyLow * (1 - s.lowerWick));
        const decimals = basePrice < 0.01 ? 10 : 6;
        out.push({
          open_time_ms: startMs + i * HOUR_MS,
          open: open.toFixed(decimals),
          high: high.toFixed(decimals),
          low: low.toFixed(decimals),
          close: close.toFixed(decimals),
          volume: s.volume.toFixed(4),
        });
        prevClose = close;
      }
      return out;
    });
}

function runWasmTrace(
  candles: EvaluationCandle[],
  initCount: number,
): Array<{ index: number; out: Record<string, Record<string, string> | undefined> }> {
  const calc = new wasm.TechnicalsCalculator();
  const history = candles.slice(0, initCount);
  calc.initialize(
    history.map((c) => c.close),
    history.map((c) => c.high),
    history.map((c) => c.low),
    history.map((c) => c.volume ?? "0"),
    new Float64Array(history.map((c) => c.open_time_ms)),
    WASM_SETTINGS,
  );
  const trace: Array<{ index: number; out: Record<string, Record<string, string> | undefined> }> = [];
  for (let i = initCount; i < candles.length; i++) {
    const c = candles[i];
    const out = JSON.parse(
      calc.update(c.open, c.high, c.low, c.close, c.volume ?? "0", String(c.open_time_ms)),
    ) as Record<string, Record<string, string> | undefined>;
    trace.push({ index: i, out });
    calc.shift(c.open, c.high, c.low, c.close, c.volume ?? "0", String(c.open_time_ms));
  }
  return trace;
}

describe("Indicator cross-engine differential fuzzing (JS f64 vs. Rust/WASM Decimal)", () => {
  it("matches JS and WASM across ALL post-warmup indices, warmup boundaries, and sub-dollar / >200-bar series", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.tuple(arbCandleSeries(50, 65), fc.integer({ min: 35, max: 45 })),
          fc.tuple(arbCandleSeries(210, 225), fc.integer({ min: 195, max: 205 })),
        ),
        ([candles, initCount]) => {
          const trace = runWasmTrace(candles, initCount);
          const maxPrice = Math.max(...candles.map((c) => Number(c.high)));

          for (const spec of PARITY_SPECS) {
            const jsRes = computeIndicatorSeries(
              { indicator: spec.ref, timeframe: "1h" },
              candles,
            );
            expect(jsRes.supported).toBe(true);
            if (!jsRes.supported) continue;

            // Verify warmup boundary exactness using spec.warmup
            if (spec.warmup > 1) {
              expect(jsRes.values[spec.warmup - 2], `${spec.label} should be null before warmup`).toBeNull();
            }
            expect(jsRes.values[spec.warmup - 1], `${spec.label} should emit at warmup`).not.toBeNull();

            for (const { index, out } of trace) {
              const jsVal = jsRes.values[index];
              const wasmVal = out[spec.group]?.[spec.key];
              expect(jsVal, `${spec.label}[${index}] JS value missing`).not.toBeNull();
              expect(wasmVal, `${spec.label}[${index}] WASM value missing`).toBeDefined();

              const diff = Math.abs(Number(jsVal) - Number(wasmVal));
              const tol = spec.priceScaled
                ? Math.max(1e-6, maxPrice) * 1e-6
                : Math.max(1, Math.abs(Number(wasmVal))) * 1e-5;
              expect(
                diff,
                `${spec.label}[${index}]: JS=${jsVal} vs WASM=${wasmVal} (diff=${diff} > tol=${tol})`,
              ).toBeLessThanOrEqual(tol);
            }
          }
        },
      ),
      { numRuns: 15 },
    );
  });

  it("satisfies mathematical bounds on BOTH JS and WASM outputs across all post-warmup steps", () => {
    fc.assert(
      fc.property(arbCandleSeries(45, 55), (candles) => {
        const initCount = 36;
        const trace = runWasmTrace(candles, initCount);
        const closes = candles.map((c) => Number(c.close));
        const minClose = Math.min(...closes);
        const maxClose = Math.max(...closes);

        const smaJs = computeIndicatorSeries({ indicator: { id: "sma", params: { period: 10 } }, timeframe: "1h" }, candles);
        const rsiJs = computeIndicatorSeries({ indicator: { id: "rsi", params: { period: 14 } }, timeframe: "1h" }, candles);
        const wrJs = computeIndicatorSeries({ indicator: { id: "williams_r", params: { period: 14 } }, timeframe: "1h" }, candles);
        const mfiJs = computeIndicatorSeries({ indicator: { id: "mfi", params: { period: 14 } }, timeframe: "1h" }, candles);
        const chopJs = computeIndicatorSeries({ indicator: { id: "choppiness", params: { period: 14 } }, timeframe: "1h" }, candles);
        const atrJs = computeIndicatorSeries({ indicator: { id: "atr", params: { period: 14 } }, timeframe: "1h" }, candles);
        const adxJs = computeIndicatorSeries({ indicator: { id: "adx", params: { period: 14 }, output: "adx" }, timeframe: "1h" }, candles);

        expect(smaJs.supported && rsiJs.supported && wrJs.supported && mfiJs.supported && chopJs.supported && atrJs.supported && adxJs.supported).toBe(true);
        if (!smaJs.supported || !rsiJs.supported || !wrJs.supported || !mfiJs.supported || !chopJs.supported || !atrJs.supported || !adxJs.supported) return;

        for (const { index, out } of trace) {
          const checkBound = (val: number, lo: number, hi: number, name: string) => {
            expect(Number.isFinite(val), `${name}[${index}] not finite`).toBe(true);
            expect(val, `${name}[${index}] < ${lo}`).toBeGreaterThanOrEqual(lo);
            expect(val, `${name}[${index}] > ${hi}`).toBeLessThanOrEqual(hi);
          };

          checkBound(Number(smaJs.values[index]), minClose - 1e-6, maxClose + 1e-6, "JS SMA");
          checkBound(Number(out.movingAverages?.SMA10), minClose - 1e-6, maxClose + 1e-6, "WASM SMA");
          checkBound(Number(rsiJs.values[index]), 0, 100, "JS RSI");
          checkBound(Number(out.oscillators?.RSI14), 0, 100, "WASM RSI");
          checkBound(Number(wrJs.values[index]), -100 - 1e-9, 1e-9, "JS WR");
          checkBound(Number(out.oscillators?.WR14), -100 - 1e-9, 1e-9, "WASM WR");
          checkBound(Number(mfiJs.values[index]), 0, 100, "JS MFI");
          checkBound(Number(out.oscillators?.MFI14), 0, 100, "WASM MFI");
          checkBound(Number(chopJs.values[index]), 0, 100, "JS CHOP");
          checkBound(Number(out.volatility?.CHOP14), 0, 100, "WASM CHOP");
          checkBound(Number(adxJs.values[index]), 0, 100, "JS ADX");
          checkBound(Number(out.oscillators?.ADX14), 0, 100, "WASM ADX");
          expect(Number(atrJs.values[index])).toBeGreaterThanOrEqual(0);
          expect(Number(out.volatility?.ATR14)).toBeGreaterThanOrEqual(0);

          const lo = new Decimal(out.volatility?.BB10_lower ?? "NaN");
          const mid = new Decimal(out.volatility?.BB10_basis ?? "NaN");
          const hi = new Decimal(out.volatility?.BB10_upper ?? "NaN");
          expect(lo.lte(mid) && mid.lte(hi)).toBe(true);
        }
      }),
      { numRuns: 20 },
    );
  });

  it("maintains exact Decimal WASM streaming vs. batch split invariance", () => {
    fc.assert(
      fc.property(
        arbCandleSeries(50, 60),
        fc.integer({ min: 35, max: 40 }),
        fc.integer({ min: 42, max: 48 }),
        (candles, splitA, splitB) => {
          const traceA = runWasmTrace(candles, splitA);
          const traceB = runWasmTrace(candles, splitB);
          const lastA = traceA[traceA.length - 1].out;
          const lastB = traceB[traceB.length - 1].out;

          for (const spec of PARITY_SPECS) {
            const valA = lastA[spec.group]?.[spec.key];
            const valB = lastB[spec.group]?.[spec.key];
            expect(valA, `${spec.label} missing in splitA`).toBeDefined();
            expect(valB, `${spec.label} missing in splitB`).toBeDefined();
            expect(
              new Decimal(valA!).eq(new Decimal(valB!)),
              `${spec.label}: splitA=${valA} !== splitB=${valB}`,
            ).toBe(true);
          }
        },
      ),
      { numRuns: 15 },
    );
  });

  it("handles degenerate, flat, and zero-volume series safely and documents JS null-suppression vs WASM sentinels", () => {
    const flatCandles = (len: number, price: number, vol = "0"): EvaluationCandle[] =>
      Array.from({ length: len }, (_, i) => {
        const p = price.toFixed(4);
        return {
          open_time_ms: 1_700_000_000_000 + i * HOUR_MS,
          open: p,
          high: p,
          low: p,
          close: p,
          volume: vol,
        };
      });

    for (const candles of [flatCandles(0, 100), flatCandles(1, 100), flatCandles(40, 100, "0"), flatCandles(40, 42_000, "100")]) {
      for (const spec of PARITY_SPECS) {
        const res = computeIndicatorSeries({ indicator: spec.ref, timeframe: "1h" }, candles);
        expect(res.supported).toBe(true);
        if (!res.supported) continue;
        expect(res.values).toHaveLength(candles.length);
        for (const v of res.values) {
          if (v !== null) {
            expect(() => new Decimal(v)).not.toThrow();
            expect(new Decimal(v).isFinite()).toBe(true);
          }
        }
      }

      if (candles.length > 0) {
        const calc = new wasm.TechnicalsCalculator();
        const initSlice = candles.slice(0, Math.max(1, candles.length - 1));
        calc.initialize(
          initSlice.map((c) => c.close),
          initSlice.map((c) => c.high),
          initSlice.map((c) => c.low),
          initSlice.map((c) => c.volume ?? "0"),
          new Float64Array(initSlice.map((c) => c.open_time_ms)),
          WASM_SETTINGS,
        );
        const last = candles[candles.length - 1];
        const out = JSON.parse(
          calc.update(last.open, last.high, last.low, last.close, last.volume ?? "0", String(last.open_time_ms)),
        ) as Record<string, Record<string, string> | undefined>;
        for (const group of Object.values(out)) {
          if (!group || typeof group !== "object") continue;
          for (const v of Object.values(group)) {
            if (typeof v === "string") {
              expect(() => new Decimal(v)).not.toThrow();
              expect(new Decimal(v).isFinite()).toBe(true);
            }
          }
        }
      }
    }

    // Explicit differential contract on flat (zero-range) 40-candle series:
    // JS suppresses rangeless indicators (e.g. Williams %R, CHOP, CCI) to null,
    // while WASM emits finite Decimal sentinels (-50 / 0 / 50 / 100) without panicking.
    const flat40 = flatCandles(40, 250, "100");
    const smaRes = computeIndicatorSeries({ indicator: { id: "sma", params: { period: 10 } }, timeframe: "1h" }, flat40);
    const atrRes = computeIndicatorSeries({ indicator: { id: "atr", params: { period: 14 } }, timeframe: "1h" }, flat40);
    const wrFlatJs = computeIndicatorSeries({ indicator: { id: "williams_r", params: { period: 14 } }, timeframe: "1h" }, flat40);
    expect(smaRes.supported).toBe(true);
    expect(atrRes.supported).toBe(true);
    expect(wrFlatJs.supported).toBe(true);
    if (smaRes.supported && atrRes.supported && wrFlatJs.supported) {
      expect(Number(smaRes.values[39])).toBeCloseTo(250, 9);
      expect(Number(atrRes.values[39])).toBeCloseTo(0, 9);
      expect(wrFlatJs.values[39]).toBeNull();
    }
    const flatWasm = runWasmTrace(flat40, 39)[0].out;
    expect(new Decimal(flatWasm.oscillators?.WR14 ?? "NaN").isFinite()).toBe(true);
  });
});
