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
 * 2. RuleEvaluationLoop — Chunking & intrabar-duplicate determinism over
 *    arbitrary candle streams (no missed closes, no duplicate anchor firings).
 * 3. ADR-0027 — Grid ladder Decimal arithmetic (strictly monotonic lines inside
 *    bounds, budget cap Σ(qty × openPrice) ≤ budget, counter-order involution,
 *    minimum viable spacing) and (symbol, side) slot reservation / opposite-side
 *    independence / paper-only account_unavailable projection.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: false }));
vi.mock("../logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  counterOrderOf,
  gridLines,
  gridSlots,
  minimumViableSpacing,
  narrowestSpacing,
} from "../../lib/calculators/gridLadder";
import { isRuleRefusedError, ruleSchema } from "../../lib/rules/ruleSchema";
import type {
  Condition,
  EvaluationCandle,
  GridDocument,
  GridSide,
  GridSpacing,
  Operand,
  RuleDocument,
  WindowAgg,
} from "../../lib/rules/types";
import type { PaperOrder, PaperPosition } from "../../stores/paperTrading.svelte";
import { executingBotAccount, PAPER_ACCOUNT } from "./botAccount";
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

function makeRule(conditions: Condition, id = "prop-rule"): RuleDocument {
  return {
    schema_version: 5,
    id,
    name: "Property Rule",
    symbol: "BTCUSDT",
    trigger_timeframe: "1m",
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
    schema_version: 5,
    id: "grid-1",
    name: "Prop Grid",
    symbol: "BTCUSDT",
    side: "long",
    lower: "90",
    upper: "110",
    level_count: 5,
    spacing: "arithmetic",
    budget: "1000",
    enabled: true,
    provenance: { source: "human", created_at_ms: 1_700_000_000_000 },
    ...overrides,
  } as GridDocument;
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

describe("RuleEvaluationLoop — chunking and intrabar-duplicate determinism", () => {
  let runSeq = 0;

  it("produces identical firing anchors whether candles arrive one-by-one or in arbitrary chunks with intrabar repeats", () => {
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
          // Distinct rule IDs so ruleEvaluationGate's per-rule anchor dedupe stays isolated per loop.
          const docA = makeRule(condition, `prop-loop-a-${seq}`);
          const docB = makeRule(condition, `prop-loop-b-${seq}`);

          // Reference run: feed one candle at a time with exact closed history visible.
          const oneByOneAnchors: number[] = [];
          let closedCountA = 0;
          const loopA = new RuleEvaluationLoop({
            readCandles: () => candles.slice(0, closedCountA),
            readRules: () => [docA],
            onFiring: (f) => oneByOneAnchors.push(f.anchorMs),
          });
          for (let i = 0; i < candles.length; i++) {
            closedCountA = i; // candles[0..i-1] are closed once candle[i] opens
            loopA.observeCandles("BTCUSDT", "1m", [{ time: candles[i].open_time_ms }]);
          }

          // Chunked run: feed candles in random chunks AND repeat the current open candle
          // to simulate intrabar ticks before the next open.
          const chunkedAnchors: number[] = [];
          let closedCountB = 0;
          const loopB = new RuleEvaluationLoop({
            readCandles: () => candles.slice(0, closedCountB),
            readRules: () => [docB],
            onFiring: (f) => chunkedAnchors.push(f.anchorMs),
          });
          // Seed the initial high-water mark with candle 0 (RuleEvaluationLoop
          // intentionally never fires historical candles on the very first batch),
          // then deliver candles[1..] in arbitrary chunks with intrabar repeats.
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
              // Duplicate intrabar tick for the same open time
              batch.push({ time: candles[j].open_time_ms });
            }
            closedCountB = end - 1;
            loopB.observeCandles("BTCUSDT", "1m", batch);
            idx = end;
          }

          expect(chunkedAnchors).toEqual(oneByOneAnchors);
          // Dedupe invariant: no anchorMs is ever fired twice for the same rule.
          expect(new Set(chunkedAnchors).size).toBe(chunkedAnchors.length);
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("ADR-0027 — Grid ladder Decimal arithmetic & slot ownership properties", () => {
  it("keeps gridLines strictly monotonic inside [lower, upper] and gridSlots within budget", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 10, max: 50_000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 1.05, max: 3.0, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 2, max: 40 }),
        fc.constantFrom<GridSpacing>("arithmetic", "geometric"),
        fc.constantFrom<GridSide>("long", "short"),
        fc.double({ min: 100, max: 1_000_000, noNaN: true, noDefaultInfinity: true }),
        fc.constantFrom("0.01", "0.1", "1"),
        fc.constantFrom("0.0001", "0.001", "0.01"),
        (lowerNum, mult, levelCount, spacing, side, budgetNum, priceStepStr, qtyStepStr) => {
          const lower = new Decimal(lowerNum.toFixed(2));
          const upper = new Decimal((lowerNum * mult).toFixed(2));
          const priceStep = new Decimal(priceStepStr);
          const qtyStep = new Decimal(qtyStepStr);
          const budget = new Decimal(budgetNum.toFixed(2));

          const linesRes = gridLines({ lower, upper, levelCount, spacing }, priceStep);
          if (!linesRes.ok) {
            expect(["levels-collapse", "invalid-range"]).toContain(linesRes.reason);
            return;
          }
          const lines = linesRes.value;
          expect(lines).toHaveLength(levelCount + 1);
          // Bounds never move outside the trader's declared [lower, upper] (ADR-0027 point 4).
          expect(lines[0].gte(lower)).toBe(true);
          expect(lines[lines.length - 1].lte(upper)).toBe(true);
          for (let i = 1; i < lines.length; i++) {
            expect(lines[i].gt(lines[i - 1])).toBe(true);
          }

          const narrow = narrowestSpacing(lines);
          expect(narrow).not.toBeNull();
          expect(narrow!.gt(0)).toBe(true);

          const slotsRes = gridSlots(side, lines, budget, qtyStep);
          if (!slotsRes.ok) {
            expect(slotsRes.reason).toBe("slot-below-step");
            return;
          }
          const slots = slotsRes.value;
          expect(slots).toHaveLength(levelCount);

          let totalNotional = new Decimal(0);
          for (const slot of slots) {
            expect(slot.quantity.gt(0)).toBe(true);
            // Quantity is an exact multiple of quantityStep.
            expect(slot.quantity.mod(qtyStep).isZero()).toBe(true);
            // Direction invariant: long opens below close; short opens above close.
            if (side === "long") {
              expect(slot.openPrice.lt(slot.closePrice)).toBe(true);
            } else {
              expect(slot.openPrice.gt(slot.closePrice)).toBe(true);
            }
            // Counter-order involution & range containment (ADR-0027 point 4).
            const onOpen = counterOrderOf(slot, "open");
            const onClose = counterOrderOf(slot, "close");
            expect(onOpen.leg).toBe("close");
            expect(onOpen.price.eq(slot.closePrice)).toBe(true);
            expect(onClose.leg).toBe("open");
            expect(onClose.price.eq(slot.openPrice)).toBe(true);
            expect(onOpen.price.gte(lines[0]) && onOpen.price.lte(lines[lines.length - 1])).toBe(true);

            totalNotional = totalNotional.plus(slot.quantity.times(slot.openPrice));
          }
          // ADR-0027 point 10: total quote spend never exceeds configured budget.
          expect(totalNotional.lte(budget)).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("computes minimumViableSpacing = 2f/(1-f) for valid fee rates and null otherwise", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 0.49, noNaN: true, noDefaultInfinity: true }),
        (feeNum) => {
          const f = new Decimal(feeNum.toFixed(6));
          const mvs = minimumViableSpacing(f);
          expect(mvs).not.toBeNull();
          const expected = f.isZero() ? new Decimal(0) : f.times(2).div(new Decimal(1).minus(f));
          expect(mvs!.eq(expected)).toBe(true);
        },
      ),
      { numRuns: 50 },
    );
    expect(minimumViableSpacing(new Decimal("-0.001"))).toBeNull();
    expect(minimumViableSpacing(new Decimal("1"))).toBeNull();
  });

  it("enforces (symbol, side) exclusivity, opposite-side independence, and paper-only gating", () => {
    const occupyingStatuses: GridLifecycleStatus[] = ["active", "paused", "stopping"];
    const nonOccupyingStatuses: GridLifecycleStatus[] = ["armed", "placing", "closed"];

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
          // Opposite side is always independent (ADR-0027 point 8).
          expect(oppositeSideConflict).toBeNull();
          // A grid never conflicts with itself.
          expect(selfConflict).toBeNull();

          // reservedGridSlots agrees with isGridOccupyingSlot when no orders/positions remain.
          const runtimeStates: Record<string, GridRuntimeRecord> = {
            "grid-existing": {
              gridId: "grid-existing",
              status: existingStatus,
              updatedAtMs: 1_700_000_000_000,
            } as GridRuntimeRecord,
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
        (side, status) => {
          const grid = makeGridDoc({ id: "grid-a", symbol: "ETHUSDT", side });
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

          const posConflict = findGridSlotConflict("ETHUSDT", side, "grid-a", {
            executingAccount: PAPER_ACCOUNT,
            positions: [manualPos],
            orders: [],
          });
          expect(posConflict).toEqual({ reason: "manual-position" });

          const ordConflict = findGridSlotConflict("ETHUSDT", side, "grid-a", {
            executingAccount: PAPER_ACCOUNT,
            positions: [],
            orders: [manualOrder],
          });
          expect(ordConflict).toEqual({ reason: "manual-order" });

          // Live account (paperEnabled = false => executingBotAccount = null) freezes non-closed grids (ADR-0027 point 6).
          const liveBook: GridBook = {
            executingAccount: executingBotAccount(false),
            positions: [],
            orders: [],
          };
          const derived = deriveGridState(
            grid,
            { gridId: grid.id, status, updatedAtMs: 1_700_000_000_000 } as GridRuntimeRecord,
            liveBook,
          );
          if (status === "closed") {
            expect(derived.status).toBe("closed");
          } else {
            expect(derived.status).toBe("account_unavailable");
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});
