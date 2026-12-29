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
import { calculator } from "./calculator";
import { Decimal } from "decimal.js";
import { CONSTANTS } from "./constants";
import type { JournalEntry } from "../stores/types";

describe("Calculator - Core Functions", () => {
  describe("calculateBaseMetrics", () => {
    it("should calculate metrics for Long trade", () => {
      const values = {
        accountSize: new Decimal(1000),
        riskPercentage: new Decimal(1), // $10 risk
        entryPrice: new Decimal(100),
        stopLossPrice: new Decimal(90), // $10 diff
        leverage: new Decimal(10),
        fees: new Decimal(0.1),
        symbol: "TEST",
        useAtrSl: false,
        atrValue: new Decimal(0),
        atrMultiplier: new Decimal(0),
        targets: [],
        totalPercentSold: new Decimal(0),
      };
      // Position Size = Risk / |Entry - SL| = 10 / 10 = 1 unit
      // Order Vol = 1 * 100 = 100
      // Margin = 100 / 10 = 10

      const res = calculator.calculateBaseMetrics(
        values,
        CONSTANTS.TRADE_TYPE_LONG,
      );
      expect(res).not.toBeNull();
      expect(res!.positionSize.toNumber()).toBe(1);
      expect(res!.requiredMargin.toNumber()).toBe(10);
      expect(res!.riskAmount.toNumber()).toBe(10);
    });

    it("should calculate metrics for Short trade", () => {
      const values = {
        accountSize: new Decimal(1000),
        riskPercentage: new Decimal(1),
        entryPrice: new Decimal(100),
        stopLossPrice: new Decimal(110),
        leverage: new Decimal(5),
        fees: new Decimal(0.06),
        symbol: "TEST",
        useAtrSl: false,
        atrValue: new Decimal(0),
        atrMultiplier: new Decimal(0),
        targets: [],
        totalPercentSold: new Decimal(0),
      };

      const res = calculator.calculateBaseMetrics(
        values,
        CONSTANTS.TRADE_TYPE_SHORT,
      );
      expect(res).not.toBeNull();
      expect(res!.positionSize.toNumber()).toBe(1);
      expect(res!.requiredMargin.toNumber()).toBe(20); // 100 / 5
    });

    it("should return null if SL equals Entry", () => {
      const values = {
        accountSize: new Decimal(1000),
        riskPercentage: new Decimal(1),
        entryPrice: new Decimal(100),
        stopLossPrice: new Decimal(100),
        leverage: new Decimal(10),
        fees: new Decimal(0.1),
        symbol: "TEST",
        useAtrSl: false,
        atrValue: new Decimal(0),
        atrMultiplier: new Decimal(0),
        targets: [],
        totalPercentSold: new Decimal(0),
      };
      const res = calculator.calculateBaseMetrics(
        values,
        CONSTANTS.TRADE_TYPE_LONG,
      );
      expect(res).toBeNull();
    });
  });

  describe("calculateIndividualTp", () => {
    it("should calculate TP metrics correctly", () => {
      const baseMetrics = {
        positionSize: new Decimal(1),
        requiredMargin: new Decimal(10),
        netLoss: new Decimal(10),
        breakEvenPrice: new Decimal(100),
        liquidationPrice: new Decimal(0),
        entryFee: new Decimal(0.1),
        riskAmount: new Decimal(10),
      };
      const values = {
        accountSize: new Decimal(1000),
        riskPercentage: new Decimal(1),
        entryPrice: new Decimal(100),
        leverage: new Decimal(10),
        fees: new Decimal(0.1),
        symbol: "TEST",
        useAtrSl: false,
        atrValue: new Decimal(0),
        atrMultiplier: new Decimal(0),
        stopLossPrice: new Decimal(90),
        targets: [],
        totalPercentSold: new Decimal(0),
      };

      // TP at 120 (Gain 20), 50% sell
      const res = calculator.calculateIndividualTp(
        new Decimal(120),
        new Decimal(50),
        baseMetrics,
        values,
        0,
      );

      // Part Size = 0.5
      // Gross Profit = 20 * 0.5 = 10
      // Fees ... ignored for simple check, but verifying structure
      expect(res.netProfit.toNumber()).toBeLessThan(10); // Minus fees
      expect(res.netProfit.toNumber()).toBeGreaterThan(9);
      expect(res.riskRewardRatio.toNumber()).toBeCloseTo(2.0, 0); // Approx 2R (1.98)
    });
  });

  describe("calculateTotalMetrics", () => {
    it("should sum up TPs", () => {
      // Mock data
      const targets = [{ price: new Decimal(110), percent: new Decimal(100) }];
      const baseMetrics = {
        positionSize: new Decimal(1),
        entryFee: new Decimal(0),
        riskAmount: new Decimal(10),
        requiredMargin: new Decimal(10),
        netLoss: new Decimal(10),
        breakEvenPrice: new Decimal(100),
        liquidationPrice: new Decimal(0),
      };
      const values = {
        accountSize: new Decimal(1000),
        riskPercentage: new Decimal(1),
        entryPrice: new Decimal(100),
        leverage: new Decimal(10),
        fees: new Decimal(0),
        symbol: "T",
        useAtrSl: false,
        atrValue: new Decimal(0),
        atrMultiplier: new Decimal(0),
        stopLossPrice: new Decimal(90),
        targets: [],
        totalPercentSold: new Decimal(100),
      };

      const res = calculator.calculateTotalMetrics(
        targets,
        baseMetrics,
        values,
        CONSTANTS.TRADE_TYPE_LONG,
      );
      expect(res.totalNetProfit.toNumber()).toBe(10);
    });
  });

  describe("calculateATR", () => {
    it("should calculate average true range", () => {
      // Mock Klines: H, L, C
      // 1: 105, 95, 100. TR = 10
      // 2: 110, 100, 105. TR = Max(10, |110-100|=10, |100-100|=0) = 10
      const klines = [
        {
          open: new Decimal(100),
          high: new Decimal(105),
          low: new Decimal(95),
          close: new Decimal(100),
          volume: new Decimal(0),
          time: 1,
        },
        {
          open: new Decimal(100),
          high: new Decimal(110),
          low: new Decimal(100),
          close: new Decimal(105),
          volume: new Decimal(0),
          time: 2,
        },
      ];
      // Period 1. Need 2 klines.
      const atr = calculator.calculateATR(klines, 1);
      expect(atr.toNumber()).toBe(10);
    });

    it("should return 0 if not enough data", () => {
      const klines = [
        {
          open: new Decimal(95),
          high: new Decimal(100),
          low: new Decimal(90),
          close: new Decimal(95),
          volume: new Decimal(0),
          time: 1,
        },
      ];
      const atr = calculator.calculateATR(klines, 14);
      expect(atr.toNumber()).toBe(0);
    });
  });

  // Test for Table Stats (calculatePerformanceStats)
  describe("calculatePerformanceStats", () => {
    it("should calculate performance stats correctly", () => {
      const journalData = [
        {
          id: 1,
          date: "2024-01-01",
          status: "Won",
          totalNetProfit: new Decimal(50),
          riskAmount: new Decimal(10),
          totalRR: new Decimal(5),
          tradeType: CONSTANTS.TRADE_TYPE_LONG,
          symbol: "BTCUSDT",
        },
        {
          id: 2,
          date: "2024-01-02",
          status: "Lost",
          totalNetProfit: new Decimal(-10),
          riskAmount: new Decimal(10),
          totalRR: new Decimal(-1),
          tradeType: CONSTANTS.TRADE_TYPE_SHORT,
          symbol: "BTCUSDT",
        },
        {
          id: 3,
          date: "2024-01-03",
          status: "Won",
          totalNetProfit: new Decimal(30),
          riskAmount: new Decimal(10),
          totalRR: new Decimal(3),
          tradeType: CONSTANTS.TRADE_TYPE_LONG,
          symbol: "BTCUSDT",
        },
      ];

      // Fixture only fills the fields calculatePerformanceStats reads,
      // not the full JournalEntry shape.
      const stats = calculator.calculatePerformanceStats(
        journalData as unknown as JournalEntry[],
      );

      expect(stats).not.toBeNull();
      expect(stats?.totalTrades).toBe(3);
      expect(stats?.winRate.toFixed(2)).toBe("66.67");
      expect(stats?.profitFactor.toFixed(2)).toBe("8.00"); // (50+30)/10 = 8
      expect(stats?.maxDrawdown.toFixed(2)).toBe("10.00"); // -10 (from +50 to +40)
    });
  });

  // Test for Symbol Performance (calculateSymbolPerformance)
  describe("calculateSymbolPerformance", () => {
    it("should calculate symbol performance correctly", () => {
      const journalData = [
        {
          id: 1,
          symbol: "BTCUSDT",
          status: "Won",
          totalNetProfit: new Decimal(50),
          riskAmount: new Decimal(10),
          tradeType: "long",
          date: "2024-01-01",
        },
        {
          id: 2,
          symbol: "ETHUSDT",
          status: "Lost",
          totalNetProfit: new Decimal(-10),
          riskAmount: new Decimal(10),
          tradeType: "short",
          date: "2024-01-02",
        },
        {
          id: 3,
          symbol: "BTCUSDT",
          status: "Won",
          totalNetProfit: new Decimal(30),
          riskAmount: new Decimal(10),
          tradeType: "long",
          date: "2024-01-03",
        },
      ];

      // Fixture only fills the fields calculateSymbolPerformance reads,
      // not the full JournalEntry shape.
      const stats = calculator.calculateSymbolPerformance(
        journalData as unknown as JournalEntry[],
      );

      expect(stats["BTCUSDT.P"]).toBeDefined();
      expect(stats["BTCUSDT.P"].totalTrades).toBe(2);
      expect(stats["BTCUSDT.P"].wonTrades).toBe(2);
      expect(stats["BTCUSDT.P"].totalProfitLoss.toNumber()).toBe(80);

      expect(stats["ETHUSDT.P"]).toBeDefined();
      expect(stats["ETHUSDT.P"].totalTrades).toBe(1);
      expect(stats["ETHUSDT.P"].wonTrades).toBe(0);
      expect(stats["ETHUSDT.P"].totalProfitLoss.toNumber()).toBe(-10); // Lost 1 risk amount (10)
    });
  });
});
