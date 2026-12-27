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

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Decimal } from "decimal.js";
import { apiService, requestManager } from "./apiService";
import { signedFundingCashFlow24h } from "../lib/fundingCashFlow";
import { estimateGridFunding } from "../lib/calculators/gridFundingEstimate";

describe("apiService.fetchBitunixFundingRates", () => {
  beforeEach(() => {
    global.fetch = vi.fn();
    // fetchBitunixFundingRates uses a fixed request key ("FUNDING_RATE:bitunix:ALL")
    // since the batch endpoint isn't per-symbol - clear requestManager's 10s
    // success cache so each test hits the mocked fetch instead of a prior result.
    requestManager.clearCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("normalizes fundingRate from percent (as returned live) to a fraction, keyed by normalized symbol", async () => {
    // The example in Bitunix's docs ("0.0005") looks like a fraction, but live
    // wire data showed it's actually already a percentage: raw "-0.005776"
    // for BTCUSDT matched Bitunix's own UI reading of -0.0057% almost
    // exactly, not -0.5776% (what the fraction reading would imply).
    const mockResponse = {
      code: 0,
      data: [
        {
          symbol: "BTCUSDT",
          markPrice: "60000",
          lastPrice: "60001",
          indexPrice: "60001",
          fundingRate: "-0.005776",
          fundingInterval: 8,
          nextFundingTime: "1770710400000",
          maxFundingRate: "0.3",
          minFundingRate: "-0.3",
        },
      ],
      msg: "Success",
    };
    vi.mocked(global.fetch).mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify(mockResponse),
      headers: new Headers({ "content-type": "application/json" }),
    } as unknown as Response);

    const result = await apiService.fetchBitunixFundingRates();

    expect(result.get("BTCUSDT")).toEqual({
      fundingRate: new Decimal("-0.00005776"),
      nextFundingTime: "1770710400000",
      fundingInterval: 8,
    });
  });

  it("skips coin-margined and USDC-margined variants (only ...USDT pairs are kept)", async () => {
    const mockResponse = {
      code: 0,
      data: [
        { symbol: "BTCUSDT", fundingRate: "-0.005776", fundingInterval: 8, nextFundingTime: "1770710400000" },
        { symbol: "BTCUSD", fundingRate: "-0.004819", fundingInterval: 8, nextFundingTime: "1770710400000" },
        { symbol: "BTCUSDC", fundingRate: "-0.000126", fundingInterval: 8, nextFundingTime: "1770710400000" },
      ],
      msg: "Success",
    };
    vi.mocked(global.fetch).mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify(mockResponse),
      headers: new Headers({ "content-type": "application/json" }),
    } as unknown as Response);

    const result = await apiService.fetchBitunixFundingRates();

    expect(result.has("BTCUSDT")).toBe(true);
    expect(result.has("BTCUSD")).toBe(false);
    expect(result.has("BTCUSDC")).toBe(false);
    expect(result.size).toBe(1);
  });

  it("throws on a response missing the required fundingRate field", async () => {
    const mockResponse = {
      code: 0,
      data: [{ symbol: "BTCUSDT", nextFundingTime: "1770710400000" }],
      msg: "Success",
    };
    vi.mocked(global.fetch).mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify(mockResponse),
      headers: new Headers({ "content-type": "application/json" }),
    } as unknown as Response);

    await expect(apiService.fetchBitunixFundingRates()).rejects.toThrow();
  });

  it("throws when the HTTP request fails", async () => {
    vi.mocked(global.fetch).mockResolvedValue({
      ok: false,
      status: 500,
    } as unknown as Response);

    await expect(apiService.fetchBitunixFundingRates()).rejects.toThrow();
  });
});

describe("apiService.fetchBitunixFundingRateHistory", () => {
  beforeEach(() => {
    global.fetch = vi.fn();
    requestManager.clearCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("normalizes fundingRate from percent to a fraction and sorts chronologically", async () => {
    const mockResponse = {
      code: 0,
      data: [
        {
          symbol: "BTCUSDT",
          markPrice: "66000",
          fundingRate: "-0.005776",
          fundingTime: "1770720000000",
        },
        {
          symbol: "BTCUSDT",
          markPrice: "65000",
          fundingRate: "0.001000",
          fundingTime: "1770710000000",
        },
      ],
      msg: "Success",
    };
    vi.mocked(global.fetch).mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify(mockResponse),
      headers: new Headers({ "content-type": "application/json" }),
    } as unknown as Response);

    const result = await apiService.fetchBitunixFundingRateHistory("BTCUSDT", 10);

    expect(result).toHaveLength(2);
    // Oldest first
    expect(result[0].fundingTime).toBe(1770710000000);
    expect(result[0].fundingRate).toEqual(new Decimal("0.00001"));
    expect(result[1].fundingTime).toBe(1770720000000);
    expect(result[1].fundingRate).toEqual(new Decimal("-0.00005776"));
  });

  // BUG-1042: the venue credited 0.00336559 USDT for this rate on a 0.73 SOL short at 60.
  it("gives the funding the venue booked, in the 24h estimate and in the grid backtest", async () => {
    const answer = (data: unknown[]) =>
      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify({ code: 0, data, msg: "Success" }),
        headers: new Headers({ "content-type": "application/json" }),
      } as unknown as Response);
    const hour = 3_600_000;
    answer([{ symbol: "SOLUSDT", markPrice: "60", fundingRate: "0.007684", fundingTime: String(2 * hour) }]);
    const settlements = await apiService.fetchBitunixFundingRateHistory("SOLUSDT", 10);
    const [{ fundingRate }] = settlements;

    // One settlement in 24 hours.
    expect(signedFundingCashFlow24h(new Decimal("43.8"), fundingRate, 24, "short")?.toFixed(8)).toBe("-0.00336559");
    expect(signedFundingCashFlow24h(new Decimal("43.8"), fundingRate, 24, "long")?.toFixed(8)).toBe("0.00336559");

    const grid = estimateGridFunding({
      fills: [{ candleIndex: 0, slotIndex: 0, leg: "open", side: "sell", price: new Decimal(60), quantity: new Decimal("0.73"), liquidity: "maker", fee: new Decimal(0) }],
      candleOpenTimes: [0, hour, 2 * hour],
      candleMs: hour,
      settlements,
    });
    expect(grid?.paid.toFixed(8)).toBe("-0.00336559");

    // The popover shows the current rate beside the average of the history.
    answer([{ symbol: "SOLUSDT", markPrice: "60", lastPrice: "60", fundingRate: "0.007684", fundingInterval: 8, nextFundingTime: "1770710400000" }]);
    const current = await apiService.fetchBitunixFundingRates();
    expect(current.get("SOLUSDT")?.fundingRate).toEqual(fundingRate);
  });

  it("throws when API returns invalid payload", async () => {
    const mockResponse = {
      code: 0,
      data: [{ symbol: "BTCUSDT" }], // missing fundingRate and fundingTime
      msg: "Success",
    };
    vi.mocked(global.fetch).mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify(mockResponse),
      headers: new Headers({ "content-type": "application/json" }),
    } as unknown as Response);

    await expect(apiService.fetchBitunixFundingRateHistory("BTCUSDT")).rejects.toThrow();
  });
});
