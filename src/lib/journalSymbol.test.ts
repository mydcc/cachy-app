/*
 * FEAT-1077 — the journal writes a perpetual contract with ".P"; storage and the
 * rest of the app keep the bare pair.
 */

import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import { journalSymbol } from "./journalSymbol";
import { calculateSymbolPerformance, getCalendarData } from "./calculators/stats";
import { getDirectionData } from "./calculators/charts";
import type { JournalEntry } from "../stores/types";

describe("journalSymbol (FEAT-1077)", () => {
  it.each([
    ["BTCUSDT", "BTCUSDT.P"],
    ["BTCUSDT.P", "BTCUSDT.P"],
    ["btc_usdt", "BTCUSDT.P"],
    ["BTC/USDT:USDT", "BTCUSDT.P"],
    ["ETHUSDC", "ETHUSDC.P"],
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
});
