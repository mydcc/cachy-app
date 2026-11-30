/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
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
import fc from "fast-check";
import { Decimal } from "decimal.js";
import { CONSTANTS } from "../constants";
import type { TradeValues } from "../../stores/types";
import {
  calculateBaseMetrics,
  calculateBreakEvenPrice,
  calculateIndividualTp,
  calculateTotalMetrics,
  deriveMoneyMetrics,
  sortByDateAsc,
} from "./core";
import { normalizePositionSide, validateTpSlPrice } from "./tpsl";

/**
 * Exact Decimal arbitrary built from scaled integers so IEEE-754 rounding
 * never contaminates financial property checks (ADR-0021).
 */
function arbDecimal(minScaled: number, maxScaled: number, scale: number): fc.Arbitrary<Decimal> {
  return fc
    .integer({ min: minScaled, max: maxScaled })
    .map((n) => new Decimal(n).div(scale));
}

const arbPrice = arbDecimal(100, 10_000_000, 100); // 1.00 .. 100,000.00
const arbAccountSize = arbDecimal(10_000, 100_000_000, 100); // 100.00 .. 1,000,000.00
const arbRiskPct = arbDecimal(1, 5000, 100); // 0.01% .. 50.00%
const arbFeePct = arbDecimal(0, 500, 1000); // 0.000% .. 0.500%
const arbLeverage = arbDecimal(1, 125, 1); // 1x .. 125x
const arbTradeType = fc.constantFrom(CONSTANTS.TRADE_TYPE_LONG, CONSTANTS.TRADE_TYPE_SHORT);

function makeTradeValues(overrides: Partial<TradeValues> = {}): TradeValues {
  return {
    accountSize: new Decimal(10000),
    riskPercentage: new Decimal(1),
    entryPrice: new Decimal(50000),
    stopLossPrice: new Decimal(49000),
    leverage: new Decimal(10),
    fees: new Decimal("0.06"),
    totalPercentSold: new Decimal(100),
    maintenanceMarginRate: new Decimal("0.005"),
    ...overrides,
  };
}

describe("Calculator Core — Property-Based Invariants (fast-check)", () => {
  it("returns null whenever entryPrice equals stopLossPrice (zero risk distance)", () => {
    fc.assert(
      fc.property(
        arbAccountSize,
        arbRiskPct,
        arbPrice,
        arbLeverage,
        arbFeePct,
        arbTradeType,
        (accountSize, riskPercentage, price, leverage, fees, tradeType) => {
          const values = makeTradeValues({
            accountSize,
            riskPercentage,
            entryPrice: price,
            stopLossPrice: price,
            leverage,
            fees,
          });
          expect(calculateBaseMetrics(values, tradeType)).toBeNull();
        },
      ),
      { numRuns: 150 },
    );
  });

  it("preserves exact risk conservation, finite outputs, and netLoss >= riskAmount", () => {
    fc.assert(
      fc.property(
        arbAccountSize,
        arbRiskPct,
        arbPrice,
        arbPrice,
        arbLeverage,
        arbFeePct,
        arbFeePct,
        arbTradeType,
        (accountSize, riskPercentage, entryPrice, stopLossPrice, leverage, entryFees, exitFees, tradeType) => {
          fc.pre(!entryPrice.eq(stopLossPrice));

          const values = makeTradeValues({
            accountSize,
            riskPercentage,
            entryPrice,
            stopLossPrice,
            leverage,
            fees: entryFees,
            entryFees,
            exitFees,
          });

          const base = calculateBaseMetrics(values, tradeType);
          expect(base).not.toBeNull();
          if (!base) return;

          // All financial metrics must be finite and positive where required
          expect(base.positionSize.isFinite() && base.positionSize.gt(0)).toBe(true);
          expect(base.requiredMargin.isFinite() && base.requiredMargin.gt(0)).toBe(true);
          expect(base.netLoss.isFinite() && base.netLoss.gte(base.riskAmount)).toBe(true);
          expect(base.entryFee.isFinite() && base.entryFee.gte(0)).toBe(true);

          // Exact conservation: positionSize * |entry - sl| == riskAmount (within Decimal.js 20-digit precision)
          const reconstructedRisk = base.positionSize.times(entryPrice.minus(stopLossPrice).abs());
          const relErr = reconstructedRisk.minus(base.riskAmount).abs().div(base.riskAmount);
          expect(relErr.lte(new Decimal("1e-15"))).toBe(true);

          // Margin conservation: requiredMargin * leverage == positionSize * entryPrice
          const notional = base.positionSize.times(entryPrice);
          const marginRelErr = base.requiredMargin.times(leverage).minus(notional).abs().div(notional);
          expect(marginRelErr.lte(new Decimal("1e-15"))).toBe(true);

          // Zero fees => netLoss == riskAmount exactly
          if (entryFees.isZero() && exitFees.isZero()) {
            expect(base.netLoss.eq(base.riskAmount)).toBe(true);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("positionSize is strictly monotone in riskPercentage and inversely monotone in stop distance", () => {
    fc.assert(
      fc.property(
        arbAccountSize,
        arbDecimal(1, 2000, 100),
        arbDecimal(1, 2000, 100),
        arbPrice,
        arbDecimal(1, 5000, 100),
        arbDecimal(1, 5000, 100),
        (accountSize, riskA, riskDelta, entryPrice, distA, distDelta) => {
          const riskB = riskA.plus(riskDelta);
          const slA = entryPrice.plus(distA);
          const slB = entryPrice.plus(distA.plus(distDelta));

          const mLowRisk = calculateBaseMetrics(
            makeTradeValues({ accountSize, riskPercentage: riskA, entryPrice, stopLossPrice: slA }),
            CONSTANTS.TRADE_TYPE_SHORT,
          );
          const mHighRisk = calculateBaseMetrics(
            makeTradeValues({ accountSize, riskPercentage: riskB, entryPrice, stopLossPrice: slA }),
            CONSTANTS.TRADE_TYPE_SHORT,
          );
          const mWideStop = calculateBaseMetrics(
            makeTradeValues({ accountSize, riskPercentage: riskA, entryPrice, stopLossPrice: slB }),
            CONSTANTS.TRADE_TYPE_SHORT,
          );

          expect(mLowRisk && mHighRisk && mWideStop).toBeTruthy();
          expect(mHighRisk!.positionSize.gt(mLowRisk!.positionSize)).toBe(true);
          expect(mWideStop!.positionSize.lt(mLowRisk!.positionSize)).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });

  it("calculateBreakEvenPrice places BE on the adverse side of entry and yields zero net PnL at BE", () => {
    fc.assert(
      fc.property(
        arbPrice,
        arbFeePct,
        arbFeePct,
        arbTradeType,
        (entryPrice, entryFeePct, exitFeePct, tradeType) => {
          const be = calculateBreakEvenPrice(entryPrice, entryFeePct, tradeType, exitFeePct);
          expect(be.isFinite() && be.gt(0)).toBe(true);

          const hasFees = entryFeePct.gt(0) || exitFeePct.gt(0);
          if (tradeType === CONSTANTS.TRADE_TYPE_LONG) {
            expect(hasFees ? be.gt(entryPrice) : be.eq(entryPrice)).toBe(true);
          } else {
            expect(hasFees ? be.lt(entryPrice) : be.eq(entryPrice)).toBe(true);
          }

          // Exiting 1 unit at breakEvenPrice must yield 0 net PnL
          const gross =
            tradeType === CONSTANTS.TRADE_TYPE_LONG
              ? be.minus(entryPrice)
              : entryPrice.minus(be);
          const fees = entryPrice
            .times(entryFeePct.div(100))
            .plus(be.times(exitFeePct.div(100)));
          const netPnl = gross.minus(fees);
          expect(netPnl.abs().lte(entryPrice.times(new Decimal("1e-15")))).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("BUG-0002: zero/non-positive TP targets contribute zero profit and fees; splitting one TP preserves totals", () => {
    fc.assert(
      fc.property(
        arbAccountSize,
        arbRiskPct,
        arbDecimal(1000, 100000, 1),
        arbDecimal(1, 500, 1),
        arbDecimal(1, 5000, 1),
        arbFeePct,
        fc.integer({ min: 1, max: 99 }),
        (accountSize, riskPercentage, entryInt, slDist, tpDist, fees, splitPct) => {
          const entryPrice = entryInt;
          const stopLossPrice = entryPrice.minus(slDist);
          fc.pre(stopLossPrice.gt(0));
          const tpPrice = entryPrice.plus(tpDist);

          const values = makeTradeValues({
            accountSize,
            riskPercentage,
            entryPrice,
            stopLossPrice,
            fees,
            totalPercentSold: new Decimal(100),
          });
          const base = calculateBaseMetrics(values, CONSTANTS.TRADE_TYPE_LONG)!;

          // Zero-price target must be ignored (BUG-0002)
          const zeroOnly = calculateTotalMetrics(
            [{ price: new Decimal(0), percent: new Decimal(100) }],
            base,
            values,
            CONSTANTS.TRADE_TYPE_LONG,
          );
          expect(zeroOnly.totalNetProfit.isZero()).toBe(true);
          expect(zeroOnly.totalFees.isZero()).toBe(true);

          // Single 100% TP vs split (splitPct + (100 - splitPct)) at the same price
          const single = calculateTotalMetrics(
            [{ price: tpPrice, percent: new Decimal(100) }],
            base,
            values,
            CONSTANTS.TRADE_TYPE_LONG,
          );
          const split = calculateTotalMetrics(
            [
              { price: tpPrice, percent: new Decimal(splitPct) },
              { price: tpPrice, percent: new Decimal(100 - splitPct) },
            ],
            base,
            values,
            CONSTANTS.TRADE_TYPE_LONG,
          );

          const scale = Decimal.max(single.totalNetProfit.abs(), new Decimal(1));
          expect(split.totalNetProfit.minus(single.totalNetProfit).abs().div(scale).lte(new Decimal("1e-14"))).toBe(true);
          expect(split.totalFees.minus(single.totalFees).abs().lte(new Decimal("1e-12"))).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });

  it("deriveMoneyMetrics scales linearly with positionSize when riskAmount scales proportionally", () => {
    fc.assert(
      fc.property(
        arbDecimal(1, 10000, 100),
        arbDecimal(1, 50, 10),
        arbPrice,
        arbPrice,
        arbLeverage,
        arbFeePct,
        (size, factor, entryPrice, stopLossPrice, leverage, fees) => {
          fc.pre(!entryPrice.eq(stopLossPrice));
          const values = makeTradeValues({ entryPrice, stopLossPrice, leverage, fees });
          const risk1 = size.times(entryPrice.minus(stopLossPrice).abs());
          const size2 = size.times(factor);
          const risk2 = size2.times(entryPrice.minus(stopLossPrice).abs());

          const m1 = deriveMoneyMetrics(size, values, risk1);
          const m2 = deriveMoneyMetrics(size2, values, risk2);

          expect(m2.requiredMargin.minus(m1.requiredMargin.times(factor)).abs().div(m2.requiredMargin).lte(new Decimal("1e-14"))).toBe(true);
          expect(m2.netLoss.minus(m1.netLoss.times(factor)).abs().div(m2.netLoss).lte(new Decimal("1e-14"))).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });

  it("sortByDateAsc is non-mutating, idempotent, monotone on valid dates, and places NaN dates last", () => {
    const arbDate = fc.oneof(
      fc.integer({ min: 1_500_000_000_000, max: 1_900_000_000_000 }).map((ms) => new Date(ms).toISOString()),
      fc.constantFrom("invalid-date", "", "not-a-timestamp"),
    );

    fc.assert(
      fc.property(fc.array(arbDate.map((date) => ({ date })), { maxLength: 30 }), (rows) => {
        const snapshot = rows.map((r) => r.date);
        const sorted = sortByDateAsc(rows);
        const sortedTwice = sortByDateAsc(sorted);

        // Input not mutated
        expect(rows.map((r) => r.date)).toEqual(snapshot);
        // Idempotent
        expect(sortedTwice).toEqual(sorted);
        // Valid timestamps non-decreasing and all NaNs at the tail
        let seenNaN = false;
        let prev = -Infinity;
        for (const r of sorted) {
          const ts = Date.parse(r.date);
          if (Number.isNaN(ts)) {
            seenNaN = true;
          } else {
            expect(seenNaN).toBe(false);
            expect(ts).toBeGreaterThanOrEqual(prev);
            prev = ts;
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it("BUG-0550: validateTpSlPrice enforces strict side direction and tickSize alignment", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("LONG" as const, "SHORT" as const),
        fc.constantFrom("TP" as const, "SL" as const),
        fc.integer({ min: 10, max: 10000 }),
        fc.integer({ min: 1, max: 20000 }),
        fc.constantFrom(new Decimal("0.1"), new Decimal("0.5"), new Decimal("1")),
        (side, kind, entryTicks, priceTicks, tickSize) => {
          const entryPrice = tickSize.times(entryTicks);
          const price = tickSize.times(priceTicks);
          const res = validateTpSlPrice(kind, price, { entryPrice, side }, tickSize);

          const shouldBeValid =
            side === "LONG"
              ? kind === "TP"
                ? price.gt(entryPrice)
                : price.lt(entryPrice)
              : kind === "TP"
                ? price.lt(entryPrice)
                : price.gt(entryPrice);

          expect(res.valid).toBe(shouldBeValid);
          if (!shouldBeValid) {
            expect(res.valid === false && res.reason).toBe("wrongSide");
          }

          // Off-tick price must always fail with tickSize
          const offTick = price.plus(tickSize.div(2));
          const offRes = validateTpSlPrice(kind, offTick, { entryPrice, side }, tickSize);
          expect(offRes).toEqual({ valid: false, reason: "tickSize" });
        },
      ),
      { numRuns: 200 },
    );
  });

  it("normalizePositionSide is case- and whitespace-invariant", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("long", "LONG", "Buy", "  buy ", "short", "SHORT", "Sell", " sell "),
        (raw) => {
          const side = normalizePositionSide(raw);
          expect(side === "LONG" || side === "SHORT").toBe(true);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("calculateIndividualTp returns finite values for positive TP targets", () => {
    fc.assert(
      fc.property(
        arbAccountSize,
        arbRiskPct,
        arbPrice,
        arbPrice,
        arbPrice,
        arbDecimal(1, 100, 1),
        (accountSize, riskPercentage, entryPrice, stopLossPrice, tpPrice, tpPct) => {
          fc.pre(!entryPrice.eq(stopLossPrice));
          const values = makeTradeValues({ accountSize, riskPercentage, entryPrice, stopLossPrice });
          const base = calculateBaseMetrics(values, CONSTANTS.TRADE_TYPE_LONG)!;
          const res = calculateIndividualTp(tpPrice, tpPct, base, values, 0);
          expect(res.netProfit.isFinite()).toBe(true);
          expect(res.riskRewardRatio.isFinite()).toBe(true);
          expect(res.returnOnCapital.isFinite()).toBe(true);
          expect(res.partialVolume.gt(0)).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });
});
