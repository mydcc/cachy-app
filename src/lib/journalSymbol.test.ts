/*
 * FEAT-1077 — the journal writes a perpetual contract with ".P"; storage and the
 * rest of the app keep the bare pair.
 */

import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import { journalSymbol } from "./journalSymbol";
import { calculateSymbolPerformance, getCalendarData } from "./calculators/stats";
import {
  getAssetData,
  getDirectionData,
  getDurationData,
  getExecutionEfficiencyData,
  getRiskData,
} from "./calculators/charts";
import type { JournalEntry } from "../stores/types";

describe("journalSymbol (FEAT-1077)", () => {
  it.each([
    ["BTCUSDT", "BTCUSDT.P"],
    ["BTCUSDT.P", "BTCUSDT.P"],
    ["btc_usdt", "BTCUSDT.P"],
    ["BTC/USDT:USDT", "BTCUSDT.P"],
    ["ETHUSDC", "ETHUSDC.P"],
    ["BTC/USDC:USDC", "BTCUSDC.P"],
    ["UNKNOWN", "UNKNOWN"],
    ["AAPL", "AAPL"],
    ["BTC", "BTC"],
    ["USDT", "USDT"],
    ["", ""],
  ])("writes %j as %j", (stored, shown) => {
    expect(journalSymbol(stored)).toBe(shown);
  });

  it("books both spellings of a contract in one row of each statistic", () => {
    const trade = (symbol: string) =>
      ({
        id: symbol,
        symbol,
        tradeType: "long",
        status: "Won",
        date: "2026-03-05T10:00:00.000Z",
        exitDate: "2026-03-05T11:00:00.000Z",
        totalNetProfit: new Decimal(10),
        fees: new Decimal(0),
      }) as unknown as JournalEntry;
    const trades = [trade("BTCUSDT"), trade("BTCUSDT.P")];

    expect(Object.keys(calculateSymbolPerformance(trades))).toEqual(["BTCUSDT.P"]);
    expect(getDirectionData(trades).topSymbols.labels).toEqual(["BTCUSDT.P"]);
    expect(getCalendarData(trades).map((day) => day.bestSymbol)).toEqual(["BTCUSDT.P"]);
  });

  it("writes .P in the deep-dive charts and draws one bubble per contract", () => {
    const trade = (symbol: string) =>
      ({
        id: symbol,
        symbol,
        status: "Won",
        date: "2026-03-05T10:00:00.000Z",
        exitDate: "2026-03-05T11:00:00.000Z",
        totalNetProfit: new Decimal(10),
        fees: new Decimal(0),
        riskAmount: new Decimal(5),
        mfe: new Decimal(10),
        mae: new Decimal(2),
      }) as unknown as JournalEntry;
    const trades = [trade("BTCUSDT"), trade("BTCUSDT.P")];
    const labels = (points: ({ l: string } | null | undefined)[]) =>
      points.map((point) => point!.l.split(/[: ]/)[0]);

    expect(labels(getAssetData(trades).bubbleData)).toEqual(["BTCUSDT.P"]);
    expect(labels(getDurationData(trades).scatterData)).toEqual(["BTCUSDT.P", "BTCUSDT.P"]);
    expect(labels(getRiskData(trades).scatterData)).toEqual(["BTCUSDT.P", "BTCUSDT.P"]);
    expect(labels(getExecutionEfficiencyData(trades).scatterPoints)).toEqual(["BTCUSDT.P", "BTCUSDT.P"]);
  });

  // An imported file decides these names; a plain object inherits all three.
  it.each(["__proto__", "constructor", "toString"])("counts a symbol called %s like any other", (symbol) => {
    const trades = [
      {
        id: symbol,
        symbol,
        status: "Won",
        date: "2026-03-05T10:00:00.000Z",
        exitDate: "2026-03-05T11:00:00.000Z",
        totalNetProfit: new Decimal(10),
        fees: new Decimal(0),
      } as unknown as JournalEntry,
    ];

    expect(Object.keys(calculateSymbolPerformance(trades))).toEqual([symbol]);
    expect(getDirectionData(trades).topSymbols.labels).toEqual([symbol]);
    expect(getCalendarData(trades).map((day) => day.bestSymbol)).toEqual([symbol]);
    expect(() => getAssetData(trades)).not.toThrow();
    expect(Object.prototype).not.toHaveProperty("totalTrades");
  });
});
