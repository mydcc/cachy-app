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
import * as fc from "fast-check";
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
    free(): void;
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
  let trapped = false;
  try {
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
  } catch (err) {
    trapped = true;
    throw err;
  } finally {
    if (!trapped) calc.free();
  }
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
        try {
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
        } finally {
          calc.free();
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

  it("does not trap with Division overflowed on MFI rolling-sum drift (BUG-0849)", () => {
    // Recorded counterexample from seed -343289926 (path 377): large-volume
    // negative flows followed by an all-positive 14-bar window previously left
    // a ~1e-24 Decimal rounding residual in MfiState.sum_n and panicked inside
    // `sum_p / sum_n`, poisoning the WASM stack for subsequent calls.
    const counterexample: EvaluationCandle[] = [
      { open_time_ms: 1700000000000, open: "1.000000", high: "1.009750", low: "0.990180", close: "0.995354", volume: "33.0736" },
      { open_time_ms: 1700003600000, open: "0.995354", high: "1.004562", low: "0.993177", close: "1.002697", volume: "10620.9760" },
      { open_time_ms: 1700007200000, open: "1.002697", high: "1.009840", low: "0.983441", close: "1.000047", volume: "2484.2470" },
      { open_time_ms: 1700010800000, open: "1.000047", high: "1.004959", low: "0.994967", close: "1.003949", volume: "10047.1023" },
      { open_time_ms: 1700014400000, open: "1.003949", high: "1.020715", low: "0.990066", close: "1.019537", volume: "38.4425" },
      { open_time_ms: 1700018000000, open: "1.019537", high: "1.054134", low: "1.014690", close: "1.047030", volume: "8006.8114" },
      { open_time_ms: 1700021600000, open: "1.047030", high: "1.080006", low: "1.045882", close: "1.059593", volume: "1059.0700" },
      { open_time_ms: 1700025200000, open: "1.059593", high: "1.071575", low: "1.050502", close: "1.070453", volume: "43481.2218" },
      { open_time_ms: 1700028800000, open: "1.070453", high: "1.103268", low: "1.054342", close: "1.094674", volume: "15.0122" },
      { open_time_ms: 1700032400000, open: "1.094674", high: "1.123487", low: "1.087220", close: "1.119460", volume: "13006.2726" },
      { open_time_ms: 1700036000000, open: "1.119460", high: "1.145591", low: "1.117648", close: "1.129806", volume: "90.5201" },
      { open_time_ms: 1700039600000, open: "1.129806", high: "1.133255", low: "1.104347", close: "1.110836", volume: "2014.0020" },
      { open_time_ms: 1700043200000, open: "1.110836", high: "1.123414", low: "1.096558", close: "1.115920", volume: "214.1609" },
      { open_time_ms: 1700046800000, open: "1.115920", high: "1.136741", low: "1.114482", close: "1.120117", volume: "214.1841" },
      { open_time_ms: 1700050400000, open: "1.120117", high: "1.138983", low: "1.117277", close: "1.136835", volume: "3798.5452" },
      { open_time_ms: 1700054000000, open: "1.136835", high: "1.146489", low: "1.122893", close: "1.145169", volume: "778.9379" },
      { open_time_ms: 1700057600000, open: "1.145169", high: "1.152617", low: "1.122536", close: "1.149584", volume: "485.2268" },
      { open_time_ms: 1700061200000, open: "1.149584", high: "1.195293", low: "1.138121", close: "1.174975", volume: "24509.0680" },
      { open_time_ms: 1700064800000, open: "1.174975", high: "1.181053", low: "1.161955", close: "1.178496", volume: "1127.8534" },
      { open_time_ms: 1700068400000, open: "1.178496", high: "1.190565", low: "1.157414", close: "1.169487", volume: "13.5214" },
      { open_time_ms: 1700072000000, open: "1.169487", high: "1.176813", low: "1.155785", close: "1.164321", volume: "3340.3067" },
      { open_time_ms: 1700075600000, open: "1.164321", high: "1.167774", low: "1.146600", close: "1.148103", volume: "10.4867" },
      { open_time_ms: 1700079200000, open: "1.148103", high: "1.150061", low: "1.102402", close: "1.105704", volume: "25688.8476" },
      { open_time_ms: 1700082800000, open: "1.105704", high: "1.107629", low: "1.093720", close: "1.095012", volume: "2000.3677" },
      { open_time_ms: 1700086400000, open: "1.095012", high: "1.099276", low: "1.086916", close: "1.088420", volume: "676.5751" },
      { open_time_ms: 1700090000000, open: "1.088420", high: "1.090157", low: "1.081682", close: "1.085866", volume: "94.1590" },
      { open_time_ms: 1700093600000, open: "1.085866", high: "1.099906", low: "1.072039", close: "1.096897", volume: "810.3905" },
      { open_time_ms: 1700097200000, open: "1.096897", high: "1.102429", low: "1.084766", close: "1.088962", volume: "2499.9146" },
      { open_time_ms: 1700100800000, open: "1.088962", high: "1.100662", low: "1.083290", close: "1.093319", volume: "16057.6684" },
      { open_time_ms: 1700104400000, open: "1.093319", high: "1.117328", low: "1.080604", close: "1.100021", volume: "14817.0889" },
      { open_time_ms: 1700108000000, open: "1.100021", high: "1.140731", low: "1.087472", close: "1.137935", volume: "14969.4649" },
      { open_time_ms: 1700111600000, open: "1.137935", high: "1.166861", low: "1.135963", close: "1.162898", volume: "15.1997" },
      { open_time_ms: 1700115200000, open: "1.162898", high: "1.168039", low: "1.156822", close: "1.166722", volume: "51.3224" },
      { open_time_ms: 1700118800000, open: "1.166722", high: "1.201604", low: "1.164700", close: "1.198146", volume: "133.7177" },
      { open_time_ms: 1700122400000, open: "1.198146", high: "1.208479", low: "1.185264", close: "1.203528", volume: "5124.7193" },
      { open_time_ms: 1700126000000, open: "1.203528", high: "1.225960", low: "1.199356", close: "1.208821", volume: "3301.3172" },
      { open_time_ms: 1700129600000, open: "1.208821", high: "1.235941", low: "1.204164", close: "1.230874", volume: "54.2652" },
      { open_time_ms: 1700133200000, open: "1.230874", high: "1.250681", low: "1.227969", close: "1.247231", volume: "1341.2734" },
      { open_time_ms: 1700136800000, open: "1.247231", high: "1.276831", low: "1.238913", close: "1.270187", volume: "282.1121" },
      { open_time_ms: 1700140400000, open: "1.270187", high: "1.287825", low: "1.253409", close: "1.285207", volume: "3612.9983" },
      { open_time_ms: 1700144000000, open: "1.285207", high: "1.304217", low: "1.252936", close: "1.267752", volume: "24408.0403" },
      { open_time_ms: 1700147600000, open: "1.267752", high: "1.271064", low: "1.253516", close: "1.261530", volume: "43957.6315" },
      { open_time_ms: 1700151200000, open: "1.261530", high: "1.274921", low: "1.259519", close: "1.270639", volume: "2041.1063" },
      { open_time_ms: 1700154800000, open: "1.270639", high: "1.275115", low: "1.257103", close: "1.260842", volume: "550.6664" },
      { open_time_ms: 1700158400000, open: "1.260842", high: "1.262388", low: "1.247723", close: "1.251857", volume: "44.8990" },
      { open_time_ms: 1700162000000, open: "1.251857", high: "1.255074", low: "1.210564", close: "1.218828", volume: "748.8766" },
      { open_time_ms: 1700165600000, open: "1.218828", high: "1.220611", low: "1.203540", close: "1.205222", volume: "230.9539" },
      { open_time_ms: 1700169200000, open: "1.205222", high: "1.240122", low: "1.203294", close: "1.237400", volume: "1439.2223" },
      { open_time_ms: 1700172800000, open: "1.237400", high: "1.250227", low: "1.187073", close: "1.189806", volume: "177.8991" },
      { open_time_ms: 1700176400000, open: "1.189806", high: "1.211124", low: "1.181082", close: "1.185373", volume: "21186.8931" },
      { open_time_ms: 1700180000000, open: "1.185373", high: "1.221208", low: "1.183223", close: "1.218945", volume: "16526.2336" },
    ];

    const trace = runWasmTrace(counterexample, 36);
    expect(trace).toHaveLength(counterexample.length - 36);
    for (const { out } of trace) {
      const mfi = new Decimal(out.oscillators?.MFI14 ?? "NaN");
      expect(mfi.isFinite()).toBe(true);
      expect(mfi.gte(0) && mfi.lte(100)).toBe(true);
    }
  });
});
