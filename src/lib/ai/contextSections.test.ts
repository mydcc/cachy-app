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

// Expected values were captured from `aiState.gatherContext()` before its
// sections moved here, so these pin the shapes the model already saw.

import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import type { MarketData } from "../../stores/market/types";
import type { Position } from "../../stores/account.svelte";
import type { JournalEntry } from "../../stores/types";
import type { TechnicalsData } from "../../services/technicalsTypes";
import {
  cmcSection,
  higherTimeframeSection,
  lookupMarketData,
  marketDetailsSection,
  newsSection,
  openPositionsSection,
  portfolioStats,
  technicalsSection,
} from "./contextSections";

const market = (depth?: MarketData["depth"], over: Partial<MarketData> = {}): MarketData => ({
  symbol: "BTCUSDT",
  lastPrice: new Decimal("60123.5"),
  indexPrice: null,
  markPrice: null,
  fundingRate: new Decimal("0.000125"),
  nextFundingTime: 1786000000000,
  klines: {},
  highPrice: new Decimal("61000"),
  lowPrice: new Decimal("59000.25"),
  volume: new Decimal("12345.678"),
  depth,
  ...over,
});

const book = (bid: string, bidVol: string, ask: string, askVol: string) =>
  marketDetailsSection(market({ bids: [[bid, bidVol]], asks: [[ask, askVol]] }))
    .orderbook as Record<string, unknown>;

describe("lookupMarketData", () => {
  it("finds the entry under the symbol as given, upper- or lowercase", () => {
    const btc = market();
    expect(lookupMarketData({ BTCUSDT: btc }, "btcusdt")).toBe(btc);
    expect(lookupMarketData({ btcusdt: btc }, "BTCUSDT")).toBe(btc);
    expect(lookupMarketData({ BTCUSDT: btc }, "")).toBeNull();
  });
});

describe("marketDetailsSection", () => {
  it("reads spread and imbalance from the top five levels and quotes three", () => {
    const details = marketDetailsSection(
      market({
        bids: [["60000", "5"], ["59990", "3"], ["59980", "1"], ["59970", "1"], ["59960", "1"], ["59950", "99"]],
        asks: [["60010", "1"], ["60020", "1"]],
      }),
    );
    expect(details).toEqual({
      currentPrice: "60123.5",
      high24h: "61000",
      low24h: "59000.25",
      volume24h: "12345.678",
      fundingRate: "0.0125%",
      nextFunding: "2026-08-06T07:06:40.000Z",
      orderbook: {
        imbalance: "84.6% Bids",
        imbalanceStatus: "Extreme Buy Pressure (Snapshot)",
        spread: "10.00000",
        spreadStatus: "Ultra Tight (Highly Liquid)",
        topBids: [60000, 59990, 59980],
        topAsks: [60010, 60020],
      },
    });
  });

  it.each([
    ["100", "7", "100.03", "3", "Normal/Liquid", "Bullish Skew (Snapshot)", "70.0% Bids"],
    ["100", "1", "100.1", "9", "Wide (Wait for better fills)", "Extreme Sell Pressure (Snapshot)", "10.0% Bids"],
    ["100", "1", "101", "3", "Extreme Gap (Illiquid/Volatility Spikes)", "Bearish Skew (Snapshot)", "25.0% Bids"],
    ["100", "0", "100.5", "0", "Extreme Gap (Illiquid/Volatility Spikes)", "Balanced (No immediate directional edge)", "50.0% Bids"],
  ])("buckets bid %s×%s / ask %s×%s", (bid, bidVol, ask, askVol, spread, imbalance, ratio) => {
    const o = book(bid, bidVol, ask, askVol);
    expect(o.spreadStatus).toBe(spread);
    expect(o.imbalanceStatus).toBe(imbalance);
    expect(o.imbalance).toBe(ratio);
  });

  it("reports an unknown reading when one side of the book is empty", () => {
    const o = marketDetailsSection(market({ bids: [], asks: [["1", "1"]] })).orderbook;
    expect(o).toMatchObject({ imbalance: "Unknown", imbalanceStatus: "Balanced", spread: "Unknown", spreadStatus: "Unknown" });
  });

  it("marks missing ticker fields instead of inventing them", () => {
    const details = marketDetailsSection(
      market(undefined, { lastPrice: null, highPrice: null, volume: null, fundingRate: null, nextFundingTime: null }),
    );
    expect(details).toEqual({
      currentPrice: "Unknown",
      high24h: undefined,
      low24h: "59000.25",
      volume24h: undefined,
      fundingRate: "N/A",
      nextFunding: "N/A",
      orderbook: null,
    });
  });
});

describe("portfolioStats", () => {
  it("counts only positive net profit as a win and sums PnL exactly", () => {
    const journal = ["100.5", "-20", "0", "33.333"].map((p) => ({ totalNetProfit: p })) as unknown as JournalEntry[];
    expect(portfolioStats(journal, "1000")).toEqual({
      totalTrades: 4,
      winrate: "50.0%",
      totalPnl: "113.83",
      accountSize: "1000",
    });
    expect(portfolioStats([], "Unknown").winrate).toBe("0%");
    // BUG-1047: closed without a result, so there is nothing to count.
    const marked = { totalNetProfit: "7", unresolvedSince: "2026-12-26T17:00:00.000Z" } as unknown as JournalEntry;
    expect(portfolioStats([...journal, marked], "1000")).toEqual(portfolioStats(journal, "1000"));
  });
});

describe("openPositionsSection", () => {
  it("states ROI on margin, and N/A when entry or size is zero", () => {
    const p = (entry: string, size: string, pnl: string) =>
      ({ symbol: "BTCUSDT", side: "long", size: new Decimal(size), entryPrice: new Decimal(entry), leverage: 10, unrealizedPnl: new Decimal(pnl) }) as unknown as Position;
    expect(openPositionsSection([p("59000", "0.5", "500"), p("0", "0", "1")])).toEqual([
      { symbol: "BTCUSDT", side: "long", size: "0.5", entry: "59000", pnl: "500", roi: "16.95%" },
      { symbol: "BTCUSDT", side: "long", size: "0", entry: "0", pnl: "1", roi: "N/A" },
    ]);
  });
});

describe("cmcSection / newsSection", () => {
  it("is null when no source answered and marks a missing half as unavailable", () => {
    expect(cmcSection(null, null)).toBeNull();
    expect(
      cmcSection({ btc_dominance: 50, total_market_cap: 1, total_volume_24h: 2, active_cryptocurrencies: 3 } as never, null),
    ).toEqual({ global: { btcDominance: 50, marketCap: 1, volume24h: 2, activeCoins: 3 }, symbolMetadata: "Unavailable" });
  });

  it("keeps five headlines and strips links from untrusted text (BUG-0473)", () => {
    const now = Date.now();
    const items = Array.from({ length: 7 }, (_, i) => ({
      title: `Headline [x](http://evil.example/${i}) ${i}`,
      source: `Src ${i}`,
      published_at: new Date(now - (i + 1) * 3_600_000).toISOString(),
    }));
    const news = newsSection(items as never, "en");
    expect(news).toHaveLength(5);
    expect(news?.[0]).toMatchObject({ title: "Headline x 0", source: "Src 0", ago: "1 hour ago" });
    expect(JSON.stringify(news)).not.toContain("evil.example");
    expect(newsSection([], "en")).toBeNull();
  });
});

describe("technicalsSection", () => {
  const data = {
    oscillators: [{ name: "RSI", value: 61.23456 }, { name: "MACD", value: -0.000123 }],
    movingAverages: [{ name: "EMA 50", value: 60123.456789, action: "Buy" }, { name: "EMA 200", value: 58000.1, action: "Sell" }],
    summary: { buy: 7, sell: 3, neutral: 2, action: "Buy" },
    pivots: { classic: { r3: 70000.12345, r2: 68000, r1: 66000.5, p: 64000, s1: 62000, s2: 60000, s3: 58000.98765 } },
    volatility: { atr: 1234.56789, bb: { upper: 1, middle: 0.5, lower: 0, percentP: 0.73456 } },
    divergences: [{ type: "Regular", indicator: "RSI", side: "Bullish", priceStart: 61000.123456, priceEnd: 59000.98765 }],
    confluence: { score: 72.34567, level: "Buy", contributing: ["RSI", "EMA"] },
  } as unknown as TechnicalsData;

  it("formats every indicator at the configured precision", () => {
    expect(technicalsSection(data, "1h", 4, "classic")).toEqual({
      timeframe: "1h",
      summary: { buy: 7, sell: 3, neutral: 2, action: "Buy" },
      confluence: { score: 72.35, level: "Buy", contributing: ["RSI", "EMA"] },
      divergences: [{ type: "Regular", indicator: "RSI", side: "Bullish", priceStart: "61000.1235", priceEnd: "59000.9877" }],
      oscillators: { RSI: "61.23", MACD: "-0.00" },
      movingAverages: [
        { name: "EMA 50", value: "60123.4568", action: "Buy" },
        { name: "EMA 200", value: "58000.1000", action: "Sell" },
      ],
      pivots: {
        type: "classic",
        classic: { r3: "70000.1234", r2: "68000.0000", r1: "66000.5000", p: "64000.0000", s1: "62000.0000", s2: "60000.0000", s3: "58000.9877" },
      },
      volatility: { atr: "1234.5679", bbPercentP: "0.73" },
    });
  });

  it("marks absent confluence and volatility, and defaults a missing %B to 0", () => {
    const sparse = { ...data, pivots: undefined, confluence: undefined, divergences: [], volatility: { atr: 12.5 } } as TechnicalsData;
    const s = technicalsSection(sparse, "1h", 4, "classic");
    expect(s.confluence).toBe("N/A");
    expect(s.pivots).toBeUndefined();
    expect(s.volatility).toEqual({ atr: "12.5000", bbPercentP: "0" });
    expect(technicalsSection({ ...sparse, volatility: undefined }, "1h", 4, "classic").volatility).toBe("N/A");
  });

  it("reads the trend bias from EMA 200 and RSI", () => {
    expect(higherTimeframeSection(data, "4h")).toEqual({
      timeframe: "4h",
      summary: data.summary,
      ema200Action: "Sell",
      rsi: "61.23",
    });
    expect(higherTimeframeSection({ ...data, movingAverages: [] }, "4h").ema200Action).toBe("Unknown");
  });
});

describe("section fallbacks", () => {
  it("marks missing CMC global metrics as unavailable when only coin metadata answered", () => {
    expect(
      cmcSection(null, { name: "Bitcoin", slug: "bitcoin", tags: ["pow"], date_added: "2013-04-28" } as never),
    ).toEqual({
      global: "Unavailable",
      symbolMetadata: { name: "Bitcoin", slug: "bitcoin", tags: ["pow"], dateAdded: "2013-04-28" },
    });
  });

  it("formats a missing higher-timeframe RSI instead of throwing", () => {
    const trend = {
      oscillators: [],
      movingAverages: [{ name: "EMA 200", value: 1, action: "Buy" }],
      summary: { buy: 1, sell: 0, neutral: 0, action: "Buy" },
    } as unknown as TechnicalsData;
    expect(higherTimeframeSection(trend, "4h")).toEqual({
      timeframe: "4h",
      summary: trend.summary,
      ema200Action: "Buy",
      rsi: "-",
    });
  });
});
