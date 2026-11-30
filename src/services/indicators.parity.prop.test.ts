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
 *    committed Rust/WASM `TechnicalsCalculator` (`rust_decimal`) over random
 *    OHLCV candle series across scales and random `initialize` / `shift` splits
 *    (catches BUG-0005 CHOP mismatches, seeding drift, and period off-by-ones).
 * 2. Mathematical bounds & convex-combination invariants for bounded oscillators
 *    (RSI, Williams %R, Stochastic %K/%D, MFI, CHOP, ADX/+DI/-DI), volatility
 *    (ATR >= 0, Bollinger lower <= basis <= upper), and constant-price series.
 * 3. Streaming vs. batch split invariance in Rust/WASM `TechnicalsCalculator`.
 * 4. Degenerate series safety (empty, 1-candle, flat, zero-volume) with exact
 *    length parity and zero NaN/Infinity string leaks.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";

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
  /** Scale-independent tolerance factor relative to priceScale (or 1 for oscillators). */
  priceScaled: boolean;
}

const PARITY_SPECS: ParitySpec[] = [
  { label: "SMA(10)", ref: { id: "sma", params: { period: 10 } }, group: "movingAverages", key: "SMA10", warmup: 10, priceScaled: true },
  { label: "EMA(10)", ref: { id: "ema", params: { period: 10 } }, group: "movingAverages", key: "EMA10", warmup: 10, priceScaled: true },
  { label: "WMA(10)", ref: { id: "wma", params: { period: 10 } }, group: "movingAverages", key: "WMA10", warmup: 10, priceScaled: true },
  { label: "VWMA(10)", ref: { id: "vwma", params: { period: 10 } }, group: "movingAverages", key: "VWMA10", warmup: 10, priceScaled: true },
  { label: "HMA(9)", ref: { id: "hma", params: { period: 9 } }, group: "movingAverages", key: "HMA9", warmup: 12, priceScaled: true },
  { label: "RSI(14)", ref: { id: "rsi", params: { period: 14 } }, group: "oscillators", key: "RSI14", warmup: 15, priceScaled: false },
  { label: "MOM(10)", ref: { id: "momentum", params: { period: 10 } }, group: "oscillators", key: "MOM10", warmup: 11, priceScaled: true },
  { label: "WR(14)", ref: { id: "williams_r", params: { period: 14 } }, group: "oscillators", key: "WR14", warmup: 14, priceScaled: false },
  { label: "CCI(14)", ref: { id: "cci", params: { period: 14 } }, group: "oscillators", key: "CCI14", warmup: 14, priceScaled: false },
  { label: "ATR(14)", ref: { id: "atr", params: { period: 14 } }, group: "volatility", key: "ATR14", warmup: 15, priceScaled: true },
  { label: "CHOP(14)", ref: { id: "choppiness", params: { period: 14 } }, group: "volatility", key: "CHOP14", warmup: 15, priceScaled: false },
  { label: "MFI(14)", ref: { id: "mfi", params: { period: 14 } }, group: "oscillators", key: "MFI14", warmup: 15, priceScaled: false },
  { label: "BB upper", ref: { id: "bollinger", params: { period: 10, std_dev: 2 }, output: "upper" }, group: "volatility", key: "BB10_upper", warmup: 10, priceScaled: true },
  { label: "BB basis", ref: { id: "bollinger", params: { period: 10, std_dev: 2 }, output: "middle" }, group: "volatility", key: "BB10_basis", warmup: 10, priceScaled: true },
  { label: "BB lower", ref: { id: "bollinger", params: { period: 10, std_dev: 2 }, output: "lower" }, group: "volatility", key: "BB10_lower", warmup: 10, priceScaled: true },
  { label: "STOCH %K", ref: { id: "stochastic", params: { k_period: 14, k_smoothing: 3, d_period: 3 }, output: "k" }, group: "oscillators", key: "STOCH_14-3-3.k", warmup: 18, priceScaled: false },
  { label: "STOCH %D", ref: { id: "stochastic", params: { k_period: 14, k_smoothing: 3, d_period: 3 }, output: "d" }, group: "oscillators", key: "STOCH_14-3-3.d", warmup: 18, priceScaled: false },
  { label: "MACD line", ref: { id: "macd", params: { fast_period: 12, slow_period: 26, signal_period: 9 }, output: "macd" }, group: "oscillators", key: "12-26-9.macd", warmup: 35, priceScaled: true },
  { label: "MACD signal", ref: { id: "macd", params: { fast_period: 12, slow_period: 26, signal_period: 9 }, output: "signal" }, group: "oscillators", key: "12-26-9.signal", warmup: 35, priceScaled: true },
  { label: "ADX(14)", ref: { id: "adx", params: { period: 14 }, output: "adx" }, group: "oscillators", key: "ADX14", warmup: 30, priceScaled: false },
  { label: "+DI(14)", ref: { id: "adx", params: { period: 14 }, output: "plus_di" }, group: "oscillators", key: "ADX14_plus", warmup: 30, priceScaled: false },
  { label: "-DI(14)", ref: { id: "adx", params: { period: 14 }, output: "minus_di" }, group: "oscillators", key: "ADX14_minus", warmup: 30, priceScaled: false },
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
  volma: [],
  vwap: [],
  pivots: [],
});

let wasm: WasmModule;

beforeAll(async () => {
  wasm = (await import(/* @vite-ignore */ WASM_JS)) as unknown as WasmModule;
  await wasm.default(readFileSync(WASM_BINARY));
});

/** Generates a valid, non-degenerate OHLCV candle series at an arbitrary price scale. */
function arbCandleSeries(minLength: number, maxLength: number): fc.Arbitrary<EvaluationCandle[]> {
  return fc
    .record({
      basePrice: fc.constantFrom(1, 50, 2500, 50_000),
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
        out.push({
          open_time_ms: startMs + i * HOUR_MS,
          open: open.toFixed(6),
          high: high.toFixed(6),
          low: low.toFixed(6),
          close: close.toFixed(6),
          volume: s.volume.toFixed(4),
        });
        prevClose = close;
      }
      return out;
    });
}

function runWasmAt(
  candles: EvaluationCandle[],
  initCount: number,
): Record<string, Record<string, string> | undefined> {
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
  let lastOut: Record<string, Record<string, string> | undefined> = {};
  for (let i = initCount; i < candles.length; i++) {
    const c = candles[i];
    lastOut = JSON.parse(
      calc.update(c.open, c.high, c.low, c.close, c.volume ?? "0", String(c.open_time_ms)),
    ) as Record<string, Record<string, string> | undefined>;
    calc.shift(c.open, c.high, c.low, c.close, c.volume ?? "0", String(c.open_time_ms));
  }
  return lastOut;
}

describe("Indicator cross-engine differential fuzzing (JS f64 vs. Rust/WASM Decimal)", () => {
  it("matches JS and WASM within scale-adjusted f64 tolerance across random OHLCV series", () => {
    fc.assert(
      fc.property(
        arbCandleSeries(50, 65),
        fc.integer({ min: 35, max: 45 }),
        (candles, initCount) => {
          const wasmLast = runWasmAt(candles, initCount);
          const lastIdx = candles.length - 1;
          const maxPrice = Math.max(...candles.map((c) => Number(c.high)));

          for (const spec of PARITY_SPECS) {
            const jsRes = computeIndicatorSeries(
              { indicator: spec.ref, timeframe: "1h" },
              candles,
            );
            expect(jsRes.supported).toBe(true);
            if (!jsRes.supported) continue;

            const jsVal = jsRes.values[lastIdx];
            const wasmVal = wasmLast[spec.group]?.[spec.key];
            expect(jsVal, `${spec.label} JS value missing`).not.toBeNull();
            expect(wasmVal, `${spec.label} WASM value missing`).toBeDefined();

            const diff = Math.abs(Number(jsVal) - Number(wasmVal));
            // f64 vs rust_decimal: allow 1e-6 relative to price scale (or 1e-5 for oscillators/CCI)
            const tol = spec.priceScaled
              ? Math.max(1, maxPrice) * 1e-6
              : Math.max(1, Math.abs(Number(wasmVal))) * 1e-5;
            expect(
              diff,
              `${spec.label}: JS=${jsVal} vs WASM=${wasmVal} (diff=${diff} > tol=${tol})`,
            ).toBeLessThanOrEqual(tol);
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  it("satisfies mathematical bounds for oscillators, volatility, and moving averages on random series", () => {
    fc.assert(
      fc.property(arbCandleSeries(45, 55), (candles) => {
        const closes = candles.map((c) => Number(c.close));
        const minClose = Math.min(...closes);
        const maxClose = Math.max(...closes);
        const lastIdx = candles.length - 1;

        const getJs = (ref: IndicatorRef): number => {
          const r = computeIndicatorSeries({ indicator: ref, timeframe: "1h" }, candles);
          if (!r.supported || r.values[lastIdx] === null) {
            throw new Error(`Missing JS value for ${ref.id}`);
          }
          const n = Number(r.values[lastIdx]);
          expect(Number.isFinite(n)).toBe(true);
          return n;
        };

        // Convex combination for SMA and EMA
        const sma = getJs({ id: "sma", params: { period: 10 } });
        const ema = getJs({ id: "ema", params: { period: 10 } });
        expect(sma).toBeGreaterThanOrEqual(minClose - 1e-6);
        expect(sma).toBeLessThanOrEqual(maxClose + 1e-6);
        expect(ema).toBeGreaterThanOrEqual(minClose - 1e-6);
        expect(ema).toBeLessThanOrEqual(maxClose + 1e-6);

        // Bounded oscillators
        const rsi = getJs({ id: "rsi", params: { period: 14 } });
        expect(rsi).toBeGreaterThanOrEqual(0);
        expect(rsi).toBeLessThanOrEqual(100);

        const wr = getJs({ id: "williams_r", params: { period: 14 } });
        expect(wr).toBeGreaterThanOrEqual(-100 - 1e-9);
        expect(wr).toBeLessThanOrEqual(0 + 1e-9);

        const stochK = getJs({ id: "stochastic", params: { k_period: 14, k_smoothing: 3, d_period: 3 }, output: "k" });
        const stochD = getJs({ id: "stochastic", params: { k_period: 14, k_smoothing: 3, d_period: 3 }, output: "d" });
        expect(stochK).toBeGreaterThanOrEqual(0);
        expect(stochK).toBeLessThanOrEqual(100);
        expect(stochD).toBeGreaterThanOrEqual(0);
        expect(stochD).toBeLessThanOrEqual(100);

        const mfi = getJs({ id: "mfi", params: { period: 14 } });
        expect(mfi).toBeGreaterThanOrEqual(0);
        expect(mfi).toBeLessThanOrEqual(100);

        const chop = getJs({ id: "choppiness", params: { period: 14 } });
        expect(chop).toBeGreaterThanOrEqual(0);
        expect(chop).toBeLessThanOrEqual(100);

        const adx = getJs({ id: "adx", params: { period: 14 }, output: "adx" });
        const plusDi = getJs({ id: "adx", params: { period: 14 }, output: "plus_di" });
        const minusDi = getJs({ id: "adx", params: { period: 14 }, output: "minus_di" });
        for (const v of [adx, plusDi, minusDi]) {
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(100);
        }

        // Volatility invariants
        const atr = getJs({ id: "atr", params: { period: 14 } });
        expect(atr).toBeGreaterThanOrEqual(0);

        const bbUpper = getJs({ id: "bollinger", params: { period: 10, std_dev: 2 }, output: "upper" });
        const bbBasis = getJs({ id: "bollinger", params: { period: 10, std_dev: 2 }, output: "middle" });
        const bbLower = getJs({ id: "bollinger", params: { period: 10, std_dev: 2 }, output: "lower" });
        expect(bbLower).toBeLessThanOrEqual(bbBasis + 1e-9);
        expect(bbBasis).toBeLessThanOrEqual(bbUpper + 1e-9);
      }),
      { numRuns: 30 },
    );
  });

  it("maintains WASM streaming vs. batch split invariance across arbitrary split points", () => {
    fc.assert(
      fc.property(
        arbCandleSeries(65, 72),
        fc.integer({ min: 36, max: 48 }),
        fc.integer({ min: 50, max: 62 }),
        (candles, splitA, splitB) => {
          const outA = runWasmAt(candles, splitA);
          const outB = runWasmAt(candles, splitB);

          for (const spec of PARITY_SPECS) {
            const valA = outA[spec.group]?.[spec.key];
            const valB = outB[spec.group]?.[spec.key];
            expect(valA).toBeDefined();
            expect(valB).toBeDefined();
            expect(Math.abs(Number(valA) - Number(valB))).toBeLessThanOrEqual(1e-9);
          }
        },
      ),
      { numRuns: 15 },
    );
  });

  it("handles degenerate series (empty, single, flat, zero-volume) without throwing or emitting NaN", () => {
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

    const cases = [flatCandles(0, 100), flatCandles(1, 100), flatCandles(35, 100, "0"), flatCandles(35, 42_000, "100")];

    for (const candles of cases) {
      for (const spec of PARITY_SPECS) {
        const res = computeIndicatorSeries({ indicator: spec.ref, timeframe: "1h" }, candles);
        expect(res.supported).toBe(true);
        if (!res.supported) continue;
        expect(res.values).toHaveLength(candles.length);
        for (const v of res.values) {
          if (v !== null) {
            expect(Number.isFinite(Number(v)), `${spec.label} emitted non-finite "${v}"`).toBe(true);
          }
        }
      }

      // WASM must never panic on empty/short/flat/zero-volume series.
      if (candles.length > 0) {
        const out = runWasmAt(candles, Math.max(0, candles.length - 1));
        for (const group of Object.values(out)) {
          if (!group || typeof group !== "object") continue;
          for (const v of Object.values(group)) {
            if (typeof v === "string") {
              expect(Number.isFinite(Number(v)), `WASM emitted non-finite "${v}"`).toBe(true);
            }
          }
        }
      }
    }

    // Constant-price exact identities
    const flat35 = flatCandles(35, 250, "100");
    const smaRes = computeIndicatorSeries({ indicator: { id: "sma", params: { period: 10 } }, timeframe: "1h" }, flat35);
    const atrRes = computeIndicatorSeries({ indicator: { id: "atr", params: { period: 14 } }, timeframe: "1h" }, flat35);
    const bbUpper = computeIndicatorSeries({ indicator: { id: "bollinger", params: { period: 10, std_dev: 2 }, output: "upper" }, timeframe: "1h" }, flat35);
    const bbLower = computeIndicatorSeries({ indicator: { id: "bollinger", params: { period: 10, std_dev: 2 }, output: "lower" }, timeframe: "1h" }, flat35);
    expect(smaRes.supported && Number(smaRes.values[34])).toBeCloseTo(250, 9);
    expect(atrRes.supported && Number(atrRes.values[34])).toBeCloseTo(0, 9);
    expect(bbUpper.supported && Number(bbUpper.values[34])).toBeCloseTo(250, 9);
    expect(bbLower.supported && Number(bbLower.values[34])).toBeCloseTo(250, 9);
  });
});
