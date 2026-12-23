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
 * Wave 2c property-based verification suite for the alert & grid engine:
 *
 * 1. ADR-0016 — Window operand validation, non-nesting, warmup saturation,
 *    MAX_RULE_WARMUP_CANDLES (500) enforcement, and real WASM evaluation bounds.
 * 2. RuleEvaluationLoop — Chunking, intrabar-duplicate, out-of-order timestamp,
 *    `evaluation_mode: "intrabar"`, and multi-bar warmup determinism.
 * 3. ADR-0027 — Grid ladder Decimal arithmetic (`gridLines`, `gridSlots`,
 *    `gridExposure`, `gridWorstCase`, round-trip PnL at `minimumViableSpacing`),
 *    WASM `validateGrid` / `evaluateGrid`, `(symbol, side)` slot ownership,
 *    opposite-side independence, and `isGridPaperOnly` / `account_unavailable`.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as fc from "fast-check";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: false }));
vi.mock("../logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  counterOrderOf,
  gridExposure,
  gridLines,
  gridSlots,
  gridWorstCase,
  minimumViableSpacing,
  narrowestSpacing,
} from "../../lib/calculators/gridLadder";
import { ruleEvaluationGate } from "../../lib/rules/ruleEvaluationGate";
import { isRuleRefusedError, ruleSchema } from "../../lib/rules/ruleSchema";
import type {
  Condition,
  ConsequenceLevel,
  EvaluationCandle,
  GridDocument,
  GridSide,
  GridSpacing,
  Operand,
  RuleDocument,
  WindowAgg,
} from "../../lib/rules/types";
import type { PaperOrder, PaperPosition } from "../../stores/paperTrading.svelte";
import { executingBotAccount, isGridPaperOnly, PAPER_ACCOUNT } from "./botAccount";
import { slotKey } from "./botState";
import {
  deriveGridState,
  findGridSlotConflict,
  isGridOccupyingSlot,
  reservedGridSlots,
  type GridBook,
} from "./gridState";
import type { GridLifecycleStatus, GridRuntimeRecord } from "./gridStore";
import { RuleEvaluationLoop } from "./ruleEvaluationLoop";

const WASM_JS = pathToFileURL(resolve(process.cwd(), "static/wasm/technicals_wasm.js")).href;
const WASM_BINARY = resolve(process.cwd(), "static/wasm/technicals_wasm_bg.wasm");
const MINUTE_MS = 60_000;

const createdRuleIds: string[] = [];

function makeRule(
  conditions: Condition,
  id = "prop-rule",
  evaluationMode: "close" | "intrabar" = "close",
): RuleDocument {
  return {
    schema_version: 5,
    id,
    name: "Property Rule",
    symbol: "BTCUSDT",
    trigger_timeframe: "1m",
    evaluation_mode: evaluationMode,
    conditions,
    action: { consequence_level: "notify" },
    enabled: true,
    provenance: { source: "human", created_at_ms: 1_700_000_000_000 },
  };
}

function makeCandlesFromCloses(closes: number[], startMs = 1_700_000_000_000): EvaluationCandle[] {
  return closes.map((close, idx) => {
    const c = close.toFixed(4);
    const high = (close * 1.005).toFixed(4);
    const low = Math.max(0.0001, close * 0.995).toFixed(4);
    return {
      open_time_ms: startMs + idx * MINUTE_MS,
      open: c,
      high,
      low,
      close: c,
      volume: "100",
    };
  });
}

function makeGridDoc(overrides: Partial<GridDocument> = {}): GridDocument {
  return {
    kind: "grid",
    schema_version: 1,
    id: "grid-1",
    name: "Prop Grid",
    symbol: "BTCUSDT",
    side: "long",
    evaluation_timeframe: "1m",
    lower_price: "90",
    upper_price: "110",
    level_count: 5,
    spacing: "arithmetic",
    sizing: { basis: "quote_budget", amount: "1000" },
    stop_out: [
      {
        kind: "compare",
        left: { kind: "price", field: "close" },
        op: "lt",
        right: { kind: "constant", value: "80" },
        timeframe: "1m",
      },
    ],
    consequence_level: "simulate",
    enabled: true,
    provenance: { source: "human", created_at_ms: 1_700_000_000_000 },
    ...overrides,
  };
}

/** Integer-scaled Decimal arbitrary (2 decimal places) avoiding IEEE-754 float bias. */
function arbDecimal(minCents: number, maxCents: number): fc.Arbitrary<Decimal> {
  return fc.integer({ min: minCents, max: maxCents }).map((c) => new Decimal(c).div(100));
}

beforeAll(async () => {
  const mod = await import(/* @vite-ignore */ WASM_JS);
  await mod.default(readFileSync(WASM_BINARY));
  ruleSchema.setLoader(async () => ({
    ...mod,
    default: async () => undefined,
  }));
  await ruleSchema.load();
});

afterEach(() => {
  while (createdRuleIds.length > 0) {
    const id = createdRuleIds.pop()!;
    ruleEvaluationGate.forget(id);
  }
});

describe("ADR-0016 — Window operand formal properties (real WASM rule core)", () => {
  it("accepts valid window lookbacks over price and computes exact warmup", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<WindowAgg>("min", "max"),
        fc.integer({ min: 2, max: 499 }),
        (agg, lookback) => {
          const baseDoc = makeRule({
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gte",
            right: { kind: "constant", value: "1" },
            timeframe: "1m",
          });
          const baseWarmup = ruleSchema.warmupCandles(ruleSchema.validate(baseDoc));
          const doc = makeRule({
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: agg === "min" ? "lte" : "gte",
            right: { kind: "window", agg, lookback, of: { kind: "price", field: "close" } },
            timeframe: "1m",
          });
          const validated = ruleSchema.validate(doc);
          expect(validated.id).toBe(doc.id);
          expect(ruleSchema.warmupCandles(validated)).toBe(baseWarmup + lookback - 1);
        },
      ),
      { numRuns: 60 },
    );
  });

  it("refuses nested windows regardless of aggregator or lookback (ADR-0016 rule 3)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<WindowAgg>("min", "max"),
        fc.constantFrom<WindowAgg>("min", "max"),
        fc.integer({ min: 2, max: 50 }),
        fc.integer({ min: 2, max: 50 }),
        (outerAgg, innerAgg, outerLb, innerLb) => {
          const nested: Operand = {
            kind: "window",
            agg: outerAgg,
            lookback: outerLb,
            of: {
              kind: "window",
              agg: innerAgg,
              lookback: innerLb,
              of: { kind: "price", field: "close" },
            },
          };
          const doc = makeRule({
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gte",
            right: nested,
            timeframe: "1m",
          });
          try {
            ruleSchema.validate(doc);
            throw new Error("Expected nested window to be refused");
          } catch (err) {
            expect(isRuleRefusedError(err)).toBe(true);
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  it("enforces lookback bounds 2..=500 and total warmup <= 500 (ADR-0016 rule 5)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 200 }),
        fc.integer({ min: 2, max: 500 }),
        (emaPeriod, lookback) => {
          const baseDoc = makeRule({
            kind: "compare",
            left: { kind: "indicator", indicator: { id: "ema", params: { period: emaPeriod } } },
            op: "lte",
            right: { kind: "constant", value: "100" },
            timeframe: "1m",
          });
          const baseWarmup = ruleSchema.warmupCandles(ruleSchema.validate(baseDoc));
          const doc = makeRule({
            kind: "compare",
            left: { kind: "indicator", indicator: { id: "ema", params: { period: emaPeriod } } },
            op: "lte",
            right: {
              kind: "window",
              agg: "min",
              lookback,
              of: { kind: "indicator", indicator: { id: "ema", params: { period: emaPeriod } } },
            },
            timeframe: "1m",
          });
          const expectedWarmup = baseWarmup + lookback - 1;
          if (expectedWarmup <= 500) {
            const validated = ruleSchema.validate(doc);
            expect(ruleSchema.warmupCandles(validated)).toBe(expectedWarmup);
          } else {
            try {
              ruleSchema.validate(doc);
              throw new Error(`Expected warmup ${expectedWarmup} > 500 to be refused`);
            } catch (err) {
              expect(isRuleRefusedError(err)).toBe(true);
            }
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  it("refuses out-of-range lookback values (< 2 or > 500)", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.integer({ min: 0, max: 1 }), fc.integer({ min: 501, max: 2000 })),
        (badLookback) => {
          const doc = makeRule({
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gte",
            right: {
              kind: "window",
              agg: "max",
              lookback: badLookback,
              of: { kind: "price", field: "close" },
            },
            timeframe: "1m",
          });
          try {
            ruleSchema.validate(doc);
            throw new Error(`Expected lookback=${badLookback} to be refused`);
          } catch (err) {
            expect(isRuleRefusedError(err)).toBe(true);
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  it("guarantees window(min) <= close <= window(max) and strict gt(window(max)) never fires", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 20 }),
        fc.array(fc.double({ min: 10, max: 100_000, noNaN: true, noDefaultInfinity: true }), {
          minLength: 25,
          maxLength: 40,
        }),
        (lookback, closes) => {
          const candles = makeCandlesFromCloses(closes);
          const ctx = { candles: { "1m": candles } };

          const gteMin = makeRule({
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gte",
            right: { kind: "window", agg: "min", lookback, of: { kind: "price", field: "close" } },
            timeframe: "1m",
          });
          const lteMax = makeRule({
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "lte",
            right: { kind: "window", agg: "max", lookback, of: { kind: "price", field: "close" } },
            timeframe: "1m",
          });
          const strictGtMax = makeRule({
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gt",
            right: { kind: "window", agg: "max", lookback, of: { kind: "price", field: "close" } },
            timeframe: "1m",
          });

          expect(ruleSchema.evaluate(gteMin, ctx).verdict).toBe("fires");
          expect(ruleSchema.evaluate(lteMax, ctx).verdict).toBe("fires");
          expect(ruleSchema.evaluate(strictGtMax, ctx).verdict).toBe("does_not_fire");
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("RuleEvaluationLoop — chunking, out-of-order, intrabar, and warmup determinism", () => {
  let runSeq = 0;

  it("produces identical firing anchors whether candles arrive one-by-one or in arbitrary chunks with intrabar repeats and stale timestamps", () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 90, max: 110, noNaN: true, noDefaultInfinity: true }), {
          minLength: 6,
          maxLength: 20,
        }),
        fc.double({ min: 95, max: 105, noNaN: true, noDefaultInfinity: true }),
        fc.array(fc.integer({ min: 1, max: 4 }), { minLength: 3, maxLength: 10 }),
        (closes, threshold, chunkSizes) => {
          const seq = ++runSeq;
          const candles = makeCandlesFromCloses(closes);
          const condition: Condition = {
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gt",
            right: { kind: "constant", value: threshold.toFixed(4) },
            timeframe: "1m",
          };
          const idA = `prop-loop-a-${seq}`;
          const idB = `prop-loop-b-${seq}`;
          createdRuleIds.push(idA, idB);
          const docA = makeRule(condition, idA);
          const docB = makeRule(condition, idB);

          const oneByOneAnchors: number[] = [];
          let closedCountA = 0;
          const loopA = new RuleEvaluationLoop({
            readCandles: () => candles.slice(0, closedCountA),
            readRules: () => [docA],
            onFiring: (f) => oneByOneAnchors.push(f.anchorMs),
          });
          for (let i = 0; i < candles.length; i++) {
            closedCountA = i;
            loopA.observeCandles("BTCUSDT", "1m", [{ time: candles[i].open_time_ms }]);
          }

          const chunkedAnchors: number[] = [];
          let closedCountB = 0;
          const loopB = new RuleEvaluationLoop({
            readCandles: () => candles.slice(0, closedCountB),
            readRules: () => [docB],
            onFiring: (f) => chunkedAnchors.push(f.anchorMs),
          });
          loopB.observeCandles("BTCUSDT", "1m", [{ time: candles[0].open_time_ms }]);
          let idx = 1;
          let chunkCursor = 0;
          while (idx < candles.length) {
            const size = chunkSizes[chunkCursor % chunkSizes.length];
            chunkCursor++;
            const end = Math.min(candles.length, idx + size);
            const batch: Array<{ time: number }> = [];
            for (let j = idx; j < end; j++) {
              batch.push({ time: candles[j].open_time_ms });
              batch.push({ time: candles[j].open_time_ms });
              // Out-of-order replay of an older candle timestamp must never re-fire.
              batch.push({ time: candles[0].open_time_ms });
            }
            closedCountB = end - 1;
            loopB.observeCandles("BTCUSDT", "1m", batch);
            idx = end;
          }

          expect(chunkedAnchors).toEqual(oneByOneAnchors);
          expect(new Set(chunkedAnchors).size).toBe(chunkedAnchors.length);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("enforces multi-bar warmup and intrabar anchor deduplication", () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 80, max: 120, noNaN: true, noDefaultInfinity: true }), {
          minLength: 10,
          maxLength: 16,
        }),
        (closes) => {
          const seq = ++runSeq;
          const candles = makeCandlesFromCloses(closes);
          const warmupRuleId = `prop-warmup-${seq}`;
          const intrabarRuleId = `prop-intrabar-${seq}`;
          createdRuleIds.push(warmupRuleId, intrabarRuleId);

          // EMA(5) requires 5 candles before first evaluation
          const emaDoc = makeRule(
            {
              kind: "compare",
              left: { kind: "indicator", indicator: { id: "ema", params: { period: 5 } } },
              op: "gt",
              right: { kind: "constant", value: "0" },
              timeframe: "1m",
            },
            warmupRuleId,
          );
          const requiredWarmup = ruleSchema.warmupCandles(emaDoc);
          expect(requiredWarmup).toBeGreaterThanOrEqual(5);

          const warmupAnchors: number[] = [];
          let closedCount = 0;
          const loopWarmup = new RuleEvaluationLoop({
            readCandles: () => candles.slice(0, closedCount),
            readRules: () => [emaDoc],
            onFiring: (f) => warmupAnchors.push(f.anchorMs),
          });
          for (let i = 0; i < candles.length; i++) {
            closedCount = i;
            loopWarmup.observeCandles("BTCUSDT", "1m", [{ time: candles[i].open_time_ms }]);
          }
          // Never fires for anchor index < requiredWarmup - 1
          for (const anchor of warmupAnchors) {
            const idx = candles.findIndex((c) => c.open_time_ms === anchor);
            expect(idx).toBeGreaterThanOrEqual(requiredWarmup - 1);
          }

          // Intrabar rule announces at most once per forming candle even across repeated updates.
          const intrabarDoc = makeRule(
            {
              kind: "compare",
              left: { kind: "price", field: "close" },
              op: "gt",
              right: { kind: "constant", value: "0" },
              timeframe: "1m",
            },
            intrabarRuleId,
            "intrabar",
          );
          const intrabarFirings: number[] = [];
          const loopIntrabar = new RuleEvaluationLoop({
            readCandles: () => candles.slice(0, 3),
            readFormingCandles: () => candles.slice(0, 4),
            readRules: () => [intrabarDoc],
            onFiring: (f) => intrabarFirings.push(f.anchorMs),
          });
          const forming = candles[3];
          loopIntrabar.observeCandles("BTCUSDT", "1m", [{ time: forming.open_time_ms }]);
          loopIntrabar.observeCandles("BTCUSDT", "1m", [{ time: forming.open_time_ms }]);
          expect(intrabarFirings).toEqual([forming.open_time_ms]);
        },
      ),
      { numRuns: 20 },
    );
  });
});

describe("ADR-0027 — Grid ladder Decimal arithmetic, WASM validation, & slot ownership", () => {
  it("keeps gridLines strictly monotonic inside [lower, upper], enforces budget & exposure caps", () => {
    fc.assert(
      fc.property(
        arbDecimal(1_000, 5_000_000),
        fc.integer({ min: 110, max: 300 }).map((n) => new Decimal(n).div(100)),
        fc.integer({ min: 2, max: 10 }),
        fc.constantFrom<GridSpacing>("arithmetic", "geometric"),
        fc.constantFrom<GridSide>("long", "short"),
        arbDecimal(500_000, 100_000_000),
        arbDecimal(0, 5), // feeRate 0..0.05
        (lower, mult, levelCount, spacing, side, budget, feeRate) => {
          const upper = lower.times(mult).toDecimalPlaces(2);
          const priceStep = new Decimal("0.01");
          const qtyStep = new Decimal("0.0001");

          const linesRes = gridLines({ lower, upper, levelCount, spacing }, priceStep);
          expect(linesRes.ok).toBe(true);
          if (!linesRes.ok) return;

          const lines = linesRes.value;
          expect(lines).toHaveLength(levelCount + 1);
          expect(lines[0].gte(lower)).toBe(true);
          expect(lines[lines.length - 1].lte(upper)).toBe(true);
          for (let i = 1; i < lines.length; i++) {
            expect(lines[i].gt(lines[i - 1])).toBe(true);
          }

          const narrow = narrowestSpacing(lines);
          expect(narrow).not.toBeNull();
          expect(narrow!.gt(0)).toBe(true);

          const slotsRes = gridSlots(side, lines, budget, qtyStep);
          expect(slotsRes.ok).toBe(true);
          if (!slotsRes.ok) return;

          const slots = slotsRes.value;
          expect(slots).toHaveLength(levelCount);

          let totalNotional = new Decimal(0);
          for (const slot of slots) {
            expect(slot.quantity.gt(0)).toBe(true);
            expect(slot.quantity.mod(qtyStep).isZero()).toBe(true);
            if (side === "long") {
              expect(slot.openPrice.lt(slot.closePrice)).toBe(true);
            } else {
              expect(slot.openPrice.gt(slot.closePrice)).toBe(true);
            }
            const onOpen = counterOrderOf(slot, "open");
            const onClose = counterOrderOf(slot, "close");
            expect(onOpen.leg).toBe("close");
            expect(onOpen.price.eq(slot.closePrice)).toBe(true);
            expect(onClose.leg).toBe("open");
            expect(onClose.price.eq(slot.openPrice)).toBe(true);
            expect(onOpen.price.gte(lines[0]) && onOpen.price.lte(lines[lines.length - 1])).toBe(true);

            totalNotional = totalNotional.plus(slot.quantity.times(slot.openPrice));
          }
          expect(totalNotional.lte(budget)).toBe(true);

          const exposure = gridExposure(slots, feeRate);
          expect(exposure.notional.eq(totalNotional)).toBe(true);
          expect(exposure.openFees.eq(totalNotional.times(feeRate))).toBe(true);
          expect(exposure.reserveWithFees.eq(exposure.notional.plus(exposure.openFees))).toBe(true);
          expect(exposure.roundTripFees.gte(exposure.openFees)).toBe(true);

          // Worst-case loss is non-negative, shares null when equity <= 0, and increases when stopOut worsens.
          const stopClose = side === "long" ? lower.times("0.8") : upper.times("1.2");
          const stopFar = side === "long" ? lower.times("0.6") : upper.times("1.4");
          const wcClose = gridWorstCase(side, slots, stopClose, feeRate, budget);
          const wcFar = gridWorstCase(side, slots, stopFar, feeRate, budget);
          const wcZeroEq = gridWorstCase(side, slots, stopClose, feeRate, new Decimal(0));
          expect(wcClose.ok && wcFar.ok && wcZeroEq.ok).toBe(true);
          if (wcClose.ok && wcFar.ok && wcZeroEq.ok) {
            expect(wcClose.value.loss.gte(0)).toBe(true);
            expect(wcFar.value.loss.gte(wcClose.value.loss)).toBe(true);
            expect(wcZeroEq.value.shareOfAccount).toBeNull();
          }
        },
      ),
      { numRuns: 80 },
    );
  });

  it("refuses collapsed price levels and sub-step slot budgets explicitly", () => {
    const collapsed = gridLines(
      { lower: new Decimal("100"), upper: new Decimal("100.01"), levelCount: 5, spacing: "arithmetic" },
      new Decimal("0.01"),
    );
    expect(collapsed).toEqual({ ok: false, reason: "levels-collapse" });

    const lines = gridLines(
      { lower: new Decimal("1000"), upper: new Decimal("1200"), levelCount: 5, spacing: "arithmetic" },
      new Decimal("1"),
    );
    expect(lines.ok).toBe(true);
    if (lines.ok) {
      const tinyBudget = gridSlots("long", lines.value, new Decimal("5"), new Decimal("1"));
      expect(tinyBudget).toEqual({ ok: false, reason: "slot-below-step" });
    }
  });

  it("validates minimumViableSpacing by round-trip trade PnL breakeven", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 2000 }).map((bps) => new Decimal(bps).div(10_000)),
        (feeRate) => {
          const mvs = minimumViableSpacing(feeRate);
          expect(mvs).not.toBeNull();
          const buy = new Decimal(1);
          const sellBreakeven = buy.times(new Decimal(1).plus(mvs!));
          const netAtBreakeven = sellBreakeven
            .minus(buy)
            .minus(buy.plus(sellBreakeven).times(feeRate));
          expect(netAtBreakeven.abs().lte(new Decimal("1e-15"))).toBe(true);

          // Any spacing strictly below mvs loses money after round-trip fees.
          const sellBelow = buy.times(new Decimal(1).plus(mvs!.times("0.99")));
          const netBelow = sellBelow
            .minus(buy)
            .minus(buy.plus(sellBelow).times(feeRate));
          expect(netBelow.lt(0)).toBe(true);
        },
      ),
      { numRuns: 50 },
    );
    expect(minimumViableSpacing(new Decimal("-0.001"))).toBeNull();
    expect(minimumViableSpacing(new Decimal("1"))).toBeNull();
  });

  it("validates and evaluates GridDocument via real WASM ruleSchema (ADR-0027 points 6 & 10)", () => {
    const validGrid = makeGridDoc();
    const canonical = ruleSchema.validateGrid(validGrid);
    expect(canonical.id).toBe(validGrid.id);

    // percent_risk sizing is refused (ADR-0027 point 10)
    const percentRiskGrid = makeGridDoc({
      sizing: { basis: "percent_risk", amount: "100" },
    });
    expect(() => ruleSchema.validateGrid(percentRiskGrid)).toThrow();

    // Non-simulate consequence_level is refused (ADR-0027 point 6)
    const liveGrid = makeGridDoc({ consequence_level: "execute" });
    expect(() => ruleSchema.validateGrid(liveGrid)).toThrow();
    expect(isGridPaperOnly(validGrid)).toBe(true);
    expect(isGridPaperOnly(liveGrid)).toBe(false);

    // stop_out triggers when close < 80, stays clear when close >= 80
    const safeCandles = makeCandlesFromCloses([100, 99, 98]);
    const stopCandles = makeCandlesFromCloses([100, 99, 75]);
    expect(ruleSchema.evaluateGrid(canonical, { candles: { "1m": safeCandles } }).stop_out_triggered).toBe(false);
    expect(ruleSchema.evaluateGrid(canonical, { candles: { "1m": stopCandles } }).stop_out_triggered).toBe(true);
  });

  it("enforces (symbol, side) exclusivity, opposite-side independence, and paper-only gating", () => {
    const occupyingStatuses: GridLifecycleStatus[] = ["active", "paused", "stopping"];
    const nonOccupyingStatuses: GridLifecycleStatus[] = ["armed", "closed"];

    fc.assert(
      fc.property(
        fc.constantFrom("BTCUSDT", "ETHUSDT", "SOLUSDT"),
        fc.constantFrom<GridSide>("long", "short"),
        fc.constantFrom<GridLifecycleStatus>(...occupyingStatuses, ...nonOccupyingStatuses),
        (symbol, side, existingStatus) => {
          const oppositeSide: GridSide = side === "long" ? "short" : "long";
          const existingGrid = makeGridDoc({ id: "grid-existing", symbol, side });
          const book: GridBook = {
            executingAccount: PAPER_ACCOUNT,
            positions: [],
            orders: [],
            activeGrids: [{ grid: existingGrid, status: existingStatus }],
          };

          const sameSideConflict = findGridSlotConflict(symbol, side, "grid-new", book);
          const oppositeSideConflict = findGridSlotConflict(symbol, oppositeSide, "grid-new", book);
          const selfConflict = findGridSlotConflict(symbol, side, "grid-existing", book);

          if (isGridOccupyingSlot(existingStatus)) {
            expect(sameSideConflict).toEqual({ reason: "other-grid", ownerId: "grid-existing" });
          } else {
            expect(sameSideConflict).toBeNull();
          }
          expect(oppositeSideConflict).toBeNull();
          expect(selfConflict).toBeNull();

          const runtimeStates: Record<string, GridRuntimeRecord> = {
            "grid-existing": { status: existingStatus },
          };
          const reserved = reservedGridSlots([existingGrid], runtimeStates, [], []);
          expect(reserved.has(slotKey(symbol, side))).toBe(isGridOccupyingSlot(existingStatus));
          expect(reserved.has(slotKey(symbol, oppositeSide))).toBe(false);
        },
      ),
      { numRuns: 60 },
    );
  });

  it("blocks same-side manual positions/orders and reports account_unavailable off paper account", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<GridSide>("long", "short"),
        fc.constantFrom<GridLifecycleStatus>("armed", "active", "paused", "stopping", "closed"),
        fc.constantFrom<ConsequenceLevel>("simulate", "notify", "execute"),
        (side, status, consequenceLevel) => {
          const grid = makeGridDoc({
            id: "grid-a",
            symbol: "ETHUSDT",
            side,
            consequence_level: consequenceLevel,
          });
          const manualPos = {
            id: "pos-1",
            symbol: "ETHUSDT",
            side,
            origin: "manual",
          } as unknown as PaperPosition;
          const manualOrder = {
            id: "ord-1",
            symbol: "ETHUSDT",
            side: side === "long" ? "BUY" : "SELL",
            tradeSide: "OPEN",
            reduceOnly: false,
            origin: "manual",
          } as unknown as PaperOrder;

          expect(
            findGridSlotConflict("ETHUSDT", side, "grid-a", {
              executingAccount: PAPER_ACCOUNT,
              positions: [manualPos],
              orders: [],
            }),
          ).toEqual({ reason: "manual-position" });

          expect(
            findGridSlotConflict("ETHUSDT", side, "grid-a", {
              executingAccount: PAPER_ACCOUNT,
              positions: [],
              orders: [manualOrder],
            }),
          ).toEqual({ reason: "manual-order" });

          const liveBook: GridBook = {
            executingAccount: executingBotAccount(false),
            positions: [],
            orders: [],
          };
          const derived = deriveGridState(grid, { status }, liveBook);
          expect(derived.status).toBe(status === "closed" ? "closed" : "account_unavailable");
        },
      ),
      { numRuns: 30 },
    );
  });
});
