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
import { Decimal } from "decimal.js";
import {
  calculateBreakEvenPrice,
  calculateBaseMetrics,
  calculateIndividualTp,
  calculateTotalMetrics,
  deriveMoneyMetrics,
  getTradePnL,
} from "./core";
import { CONSTANTS } from "../constants";
import type { JournalEntry, TradeValues } from "../../stores/types";

describe("calculateBreakEvenPrice", () => {
  it("sits above entry for a long, by roughly twice the fee rate", () => {
    const entryPrice = new Decimal(100);
    const feePercent = new Decimal("0.05"); // 0.05%
    const be = calculateBreakEvenPrice(entryPrice, feePercent, CONSTANTS.TRADE_TYPE_LONG);
    expect(be.gt(entryPrice)).toBe(true);
    expect(be.toNumber()).toBeCloseTo(100.1, 2);
  });

  it("sits below entry for a short, by roughly twice the fee rate", () => {
    const entryPrice = new Decimal(100);
    const feePercent = new Decimal("0.05");
    const be = calculateBreakEvenPrice(entryPrice, feePercent, CONSTANTS.TRADE_TYPE_SHORT);
    expect(be.lt(entryPrice)).toBe(true);
    expect(be.toNumber()).toBeCloseTo(99.9, 2);
  });

  it("returns the entry price unchanged when fees are zero", () => {
    const entryPrice = new Decimal(42000);
    const zero = new Decimal(0);
    expect(calculateBreakEvenPrice(entryPrice, zero, CONSTANTS.TRADE_TYPE_LONG).equals(entryPrice)).toBe(true);
    expect(calculateBreakEvenPrice(entryPrice, zero, CONSTANTS.TRADE_TYPE_SHORT).equals(entryPrice)).toBe(true);
  });

  it("matches calculateBaseMetrics' own breakEvenPrice for the same inputs", () => {
    const values: TradeValues = {
      accountSize: new Decimal(10000),
      riskPercentage: new Decimal(1),
      entryPrice: new Decimal(30000),
      stopLossPrice: new Decimal(29700),
      leverage: new Decimal(10),
      fees: new Decimal(CONSTANTS.DEFAULT_FEES),
    } as TradeValues;

    const base = calculateBaseMetrics(values, CONSTANTS.TRADE_TYPE_LONG);
    const standalone = calculateBreakEvenPrice(values.entryPrice, values.fees, CONSTANTS.TRADE_TYPE_LONG);

    expect(base).not.toBeNull();
    expect(base!.breakEvenPrice.equals(standalone)).toBe(true);
  });
});

describe("deriveMoneyMetrics — BUG-0252 (position size rounded after the initial calculation)", () => {
  const values: TradeValues = {
    accountSize: new Decimal(10000),
    riskPercentage: new Decimal(1),
    entryPrice: new Decimal(30000),
    stopLossPrice: new Decimal(29700),
    leverage: new Decimal(10),
    fees: new Decimal(CONSTANTS.DEFAULT_FEES),
  } as TradeValues;

  it("matches calculateBaseMetrics' own money fields for the same, unrounded position size", () => {
    const base = calculateBaseMetrics(values, CONSTANTS.TRADE_TYPE_LONG);
    expect(base).not.toBeNull();

    const derived = deriveMoneyMetrics(base!.positionSize, values, base!.riskAmount);
    expect(derived.requiredMargin.equals(base!.requiredMargin)).toBe(true);
    expect(derived.netLoss.equals(base!.netLoss)).toBe(true);
    expect(derived.entryFee.equals(base!.entryFee)).toBe(true);
  });

  it("scales requiredMargin/netLoss/entryFee down when re-derived from a rounded-down position size", () => {
    const base = calculateBaseMetrics(values, CONSTANTS.TRADE_TYPE_LONG);
    expect(base).not.toBeNull();

    // Exchange precision rounds the raw size down — exactly what the
    // calculator UI does before placing the order.
    const rounded = base!.positionSize.toDecimalPlaces(2, Decimal.ROUND_DOWN);
    expect(rounded.lt(base!.positionSize)).toBe(true);

    const derived = deriveMoneyMetrics(rounded, values, base!.riskAmount);
    expect(derived.requiredMargin.lt(base!.requiredMargin)).toBe(true);
    expect(derived.netLoss.lt(base!.netLoss)).toBe(true);
    expect(derived.entryFee.lt(base!.entryFee)).toBe(true);
  });
});

describe("getTradePnL — BUG-0499 (statistics must not invent losses)", () => {
  const base = {
    id: "t-1",
    date: new Date().toISOString(),
    symbol: "BTCUSDT",
    tradeType: "long",
    accountSize: new Decimal(1000),
    riskPercentage: new Decimal(1),
    leverage: new Decimal(10),
    fees: new Decimal(0.05),
    entryPrice: new Decimal(50000),
    stopLossPrice: new Decimal(49500),
    totalRR: new Decimal(0),
    totalNetProfit: new Decimal(0),
    riskAmount: new Decimal(10),
    totalFees: new Decimal(0),
    maxPotentialProfit: new Decimal(0),
    notes: "",
    targets: [],
    calculatedTpDetails: [],
  };

  it("returns 0 for a manual Lost entry with no amount, without inventing one", () => {
    const entry = {
      ...base,
      status: "Lost",
      totalNetProfit: undefined,
    } as unknown as JournalEntry;
    expect(getTradePnL(entry).toString()).toBe("0");
  });

  it("still returns the recorded amount when one is present", () => {
    const entry = {
      ...base,
      status: "Lost",
      totalNetProfit: new Decimal(-50),
    } as unknown as JournalEntry;
    expect(getTradePnL(entry).toString()).toBe("-50");
  });
});

describe("Z3 counterexample guards — directional TP, liquidation bounds, extreme fees", () => {
  const longValues: TradeValues = {
    accountSize: new Decimal(10_000),
    riskPercentage: new Decimal(1),
    entryPrice: new Decimal(50_000),
    stopLossPrice: new Decimal(49_000),
    leverage: new Decimal(10),
    fees: new Decimal("0.06"),
    symbol: "BTCUSDT",
    useAtrSl: false,
    atrValue: new Decimal(0),
    atrMultiplier: new Decimal(1),
    targets: [],
    totalPercentSold: new Decimal(100),
    maintenanceMarginRate: new Decimal("0.005"),
  };

  it("reports exact negative netProfit (not a fake gain) when a Long TP sits below entryPrice", () => {
    const base = calculateBaseMetrics(longValues, CONSTANTS.TRADE_TYPE_LONG)!;
    // positionSize = 0.1, gross = (48000 - 50000) * 0.1 = -200, entryFee = 3, exitFee = 2.88
    const expectedNet = new Decimal("-205.88");
    const expectedRR = new Decimal("-2.0588");

    const invertedTp = calculateIndividualTp(
      new Decimal(48_000),
      new Decimal(100),
      base,
      longValues,
      0,
      CONSTANTS.TRADE_TYPE_LONG,
    );
    expect(invertedTp.netProfit.eq(expectedNet)).toBe(true);
    expect(invertedTp.riskRewardRatio.eq(expectedRR)).toBe(true);

    // Also holds when tradeType is omitted or empty string (inferred from entry vs. stopLoss)
    const inferredTp = calculateIndividualTp(
      new Decimal(48_000),
      new Decimal(100),
      base,
      longValues,
      0,
    );
    expect(inferredTp.netProfit.eq(expectedNet)).toBe(true);

    const emptyTypeTp = calculateIndividualTp(
      new Decimal(48_000),
      new Decimal(100),
      base,
      longValues,
      0,
      "",
    );
    expect(emptyTypeTp.netProfit.eq(expectedNet)).toBe(true);

    // And calculateTotalMetrics propagates the loss rather than adding a fake profit
    const totals = calculateTotalMetrics(
      [{ price: new Decimal(48_000), percent: new Decimal(100) }],
      base,
      longValues,
      CONSTANTS.TRADE_TYPE_LONG,
    );
    expect(totals.totalNetProfit.eq(expectedNet)).toBe(true);
    expect(totals.maxPotentialProfit.eq(expectedNet)).toBe(true);
  });

  it("reports exact negative netProfit when a Short TP sits above entryPrice (explicit, omitted, and total metrics)", () => {
    const shortValues: TradeValues = {
      ...longValues,
      stopLossPrice: new Decimal(51_000),
    };
    const base = calculateBaseMetrics(shortValues, CONSTANTS.TRADE_TYPE_SHORT)!;
    // positionSize = 0.1, gross = (50000 - 52000) * 0.1 = -200, entryFee = 3, exitFee = 3.12
    const expectedNet = new Decimal("-206.12");

    const invertedTp = calculateIndividualTp(
      new Decimal(52_000),
      new Decimal(100),
      base,
      shortValues,
      0,
      CONSTANTS.TRADE_TYPE_SHORT,
    );
    expect(invertedTp.netProfit.eq(expectedNet)).toBe(true);

    const inferredShortTp = calculateIndividualTp(
      new Decimal(52_000),
      new Decimal(100),
      base,
      shortValues,
      0,
    );
    expect(inferredShortTp.netProfit.eq(expectedNet)).toBe(true);

    const totals = calculateTotalMetrics(
      [{ price: new Decimal(52_000), percent: new Decimal(100) }],
      base,
      shortValues,
      CONSTANTS.TRADE_TYPE_SHORT,
    );
    expect(totals.totalNetProfit.eq(expectedNet)).toBe(true);
    expect(totals.maxPotentialProfit.eq(expectedNet)).toBe(true);
  });

  it("returns null from calculateBaseMetrics when entryPrice === stopLossPrice", () => {
    const zeroRisk = calculateBaseMetrics(
      { ...longValues, stopLossPrice: longValues.entryPrice },
      CONSTANTS.TRADE_TYPE_LONG,
    );
    expect(zeroRisk).toBeNull();
  });

  it("clamps Long liquidationPrice to [0, entryPrice] and keeps Short >= max(0, entryPrice)", () => {
    const extremeLong = calculateBaseMetrics(
      {
        ...longValues,
        leverage: new Decimal(100),
        maintenanceMarginRate: new Decimal("0.05"), // 5% > 1% initial margin
      },
      CONSTANTS.TRADE_TYPE_LONG,
    )!;
    expect(extremeLong.liquidationPrice.eq(longValues.entryPrice)).toBe(true);

    const lowLevLong = calculateBaseMetrics(
      {
        ...longValues,
        leverage: new Decimal("0.5"),
        maintenanceMarginRate: new Decimal("0.005"),
      },
      CONSTANTS.TRADE_TYPE_LONG,
    )!;
    expect(lowLevLong.liquidationPrice.eq(0)).toBe(true);

    const extremeShort = calculateBaseMetrics(
      {
        ...longValues,
        stopLossPrice: new Decimal(51_000),
        leverage: new Decimal(100),
        maintenanceMarginRate: new Decimal("0.05"),
      },
      CONSTANTS.TRADE_TYPE_SHORT,
    )!;
    expect(extremeShort.liquidationPrice.eq(longValues.entryPrice)).toBe(true);

    const negativeEntryShort = calculateBaseMetrics(
      {
        ...longValues,
        entryPrice: new Decimal(-100),
        stopLossPrice: new Decimal(100),
      },
      CONSTANTS.TRADE_TYPE_SHORT,
    )!;
    expect(negativeEntryShort.liquidationPrice.eq(0)).toBe(true);
  });

  it("guards break-even price for extreme positive and negative (rebate) fees", () => {
    const longInf = calculateBreakEvenPrice(
      new Decimal(100),
      new Decimal(0),
      CONSTANTS.TRADE_TYPE_LONG,
      new Decimal(100),
    );
    expect(longInf.isFinite()).toBe(false);
    expect(longInf.gt(0)).toBe(true);

    const longOver = calculateBreakEvenPrice(
      new Decimal(100),
      new Decimal(0),
      CONSTANTS.TRADE_TYPE_LONG,
      new Decimal(150),
    );
    expect(longOver.isFinite()).toBe(false);
    expect(longOver.gt(0)).toBe(true);

    const longExtremeRebate = calculateBreakEvenPrice(
      new Decimal(100),
      new Decimal(-150),
      CONSTANTS.TRADE_TYPE_LONG,
      new Decimal(0),
    );
    expect(longExtremeRebate.eq(0)).toBe(true);

    const shortZero = calculateBreakEvenPrice(
      new Decimal(100),
      new Decimal(150),
      CONSTANTS.TRADE_TYPE_SHORT,
      new Decimal(0),
    );
    expect(shortZero.eq(0)).toBe(true);

    // Short exitFee === -100% with entryFee === 100% would produce 0/0 (NaN) without guard
    const shortZeroOverZero = calculateBreakEvenPrice(
      new Decimal(100),
      new Decimal(100),
      CONSTANTS.TRADE_TYPE_SHORT,
      new Decimal(-100),
    );
    expect(shortZeroOverZero.isNaN()).toBe(false);
    expect(shortZeroOverZero.eq(0)).toBe(true);

    const shortDeepRebate = calculateBreakEvenPrice(
      new Decimal(100),
      new Decimal(0),
      CONSTANTS.TRADE_TYPE_SHORT,
      new Decimal(-150),
    );
    expect(shortDeepRebate.eq(0)).toBe(true);
  });
});
