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
    totalPercentSold: new Decimal(100),
    maintenanceMarginRate: new Decimal("0.005"),
  };

  it("reports a negative netProfit (not a fake gain) when a Long TP sits below entryPrice", () => {
    const base = calculateBaseMetrics(longValues, CONSTANTS.TRADE_TYPE_LONG)!;
    const invertedTp = calculateIndividualTp(
      new Decimal(48_000),
      new Decimal(100),
      base,
      longValues,
      0,
      CONSTANTS.TRADE_TYPE_LONG,
    );
    expect(invertedTp.netProfit.lt(0)).toBe(true);
    expect(invertedTp.riskRewardRatio.lt(0)).toBe(true);

    // Also holds when tradeType is omitted (inferred from entry vs. stopLoss)
    const inferredTp = calculateIndividualTp(
      new Decimal(48_000),
      new Decimal(100),
      base,
      longValues,
      0,
    );
    expect(inferredTp.netProfit.lt(0)).toBe(true);

    // And calculateTotalMetrics propagates the loss rather than adding a fake profit
    const totals = calculateTotalMetrics(
      [{ price: new Decimal(48_000), percent: new Decimal(100) }],
      base,
      longValues,
      CONSTANTS.TRADE_TYPE_LONG,
    );
    expect(totals.totalNetProfit.lt(0)).toBe(true);
    expect(totals.maxPotentialProfit.lt(0)).toBe(true);
  });

  it("reports a negative netProfit when a Short TP sits above entryPrice", () => {
    const shortValues: TradeValues = {
      ...longValues,
      stopLossPrice: new Decimal(51_000),
    };
    const base = calculateBaseMetrics(shortValues, CONSTANTS.TRADE_TYPE_SHORT)!;
    const invertedTp = calculateIndividualTp(
      new Decimal(52_000),
      new Decimal(100),
      base,
      shortValues,
      0,
      CONSTANTS.TRADE_TYPE_SHORT,
    );
    expect(invertedTp.netProfit.lt(0)).toBe(true);
  });

  it("clamps Long liquidationPrice to [0, entryPrice] even when mmr > 1/leverage, and keeps Short >= entryPrice", () => {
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
    expect(lowLevLong.liquidationPrice.gte(0)).toBe(true);

    const extremeShort = calculateBaseMetrics(
      {
        ...longValues,
        stopLossPrice: new Decimal(51_000),
        leverage: new Decimal(100),
        maintenanceMarginRate: new Decimal("0.05"),
      },
      CONSTANTS.TRADE_TYPE_SHORT,
    )!;
    expect(extremeShort.liquidationPrice.gte(longValues.entryPrice)).toBe(true);
  });

  it("never returns a negative break-even price when exitFeePercent >= 100 or entryFeePercent >= 100", () => {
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
    expect(longOver.gt(0)).toBe(true);

    const shortZero = calculateBreakEvenPrice(
      new Decimal(100),
      new Decimal(150),
      CONSTANTS.TRADE_TYPE_SHORT,
      new Decimal(0),
    );
    expect(shortZero.eq(0)).toBe(true);
  });
});
