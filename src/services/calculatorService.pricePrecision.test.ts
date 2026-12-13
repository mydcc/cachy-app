// @vitest-environment happy-dom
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

/*
 * BUG-0953 — bracket levels leave the calculator at the symbol's price
 * precision. The venue rejects the whole order otherwise. Rounding goes
 * towards the entry, so the sized risk is never exceeded.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Decimal } from "decimal.js";
import { tradeState, INITIAL_TRADE_STATE } from "../stores/trade.svelte";
import { resultsState } from "../stores/results.svelte";
import { settingsState } from "../stores/settings.svelte";
import { marketState, type TradingPairInfo } from "../stores/market.svelte";
import { app } from "./app";
import { inputKey } from "./tradeCalculator.svelte";
import { describeStaleness } from "../lib/tradeStaleness";

vi.mock("../stores/ui.svelte", () => ({
  uiState: {
    showError: vi.fn(),
    showFeedback: vi.fn(),
    update: vi.fn(),
    hideError: vi.fn(),
    setSyncProgress: vi.fn(),
  },
}));

vi.mock("./apiService", () => ({
  apiService: {
    fetchBitunixKlines: vi.fn(),
    fetchBitunixPrice: vi.fn(),
    fetchTicker24h: vi.fn(),
  },
}));

function seedMeta() {
  marketState.setSymbolMeta("BTCUSDT", {
    symbol: "BTCUSDT",
    basePrecision: 4,
    quotePrecision: 2,
    minTradeVolume: new Decimal("0.0001"),
    maxLimitOrderVolume: new Decimal("100000"),
    maxMarketOrderVolume: new Decimal("50000"),
    minLeverage: 1,
    maxLeverage: 125,
    defaultLeverage: 20,
    priceProtectScope: null,
    symbolStatus: "OPEN",
    isApiSupported: true,
  } as TradingPairInfo);
}

function seed(over: Record<string, unknown> = {}) {
  tradeState.set({
    ...INITIAL_TRADE_STATE,
    symbol: "BTCUSDT",
    tradeType: "long",
    accountSize: "10000",
    riskPercentage: "1",
    riskAmount: null,
    entryPrice: "50000",
    stopLossPrice: "49500",
    leverage: "10",
    useAtrSl: false,
    isRiskAmountLocked: false,
    isPositionSizeLocked: false,
    lockedPositionSize: null,
    targets: [],
    ...over,
  });
}

beforeEach(() => {
  marketState.reset();
  settingsState.apiProvider = "bitunix";
  seedMeta();
});

afterEach(() => {
  settingsState.apiProvider = "bitunix";
  marketState.reset();
});

// stop distance 0.6057: half-up would move the stop AWAY from the entry
const atr = {
  entryPrice: "57.2",
  useAtrSl: true,
  atrValue: "0.4038",
  atrMultiplier: "1.5",
};
const target = (price: string) => [{ price, percent: "100", isLocked: false }];
const data = () => tradeState.currentTradeData!;

describe("BUG-0953 — bracket prices at symbol precision", () => {
  it("rounds a short's ATR stop and target towards the entry", () => {
    seed({ ...atr, tradeType: "short", targets: target("56.123456") });
    app.calculateAndDisplay();

    expect(data().stopLossPrice.toString()).toBe("57.8");
    expect(tradeState.stopLossPrice).toBe("57.8");
    expect(data().targets[0].price.toString()).toBe("56.13");
    // Sized from the price that is actually sent, so the order gate agrees.
    // 100 risk / 0.6 distance, cut to the base precision of 4.
    expect(data().positionSize.toString()).toBe("166.6666");
    // Loss at the sent stop, before fees, stays within the 100 risked.
    expect(data().positionSize.times("0.6").lte(new Decimal("100"))).toBe(true);
  });

  it("rounds a long's ATR stop and target towards the entry", () => {
    seed({ ...atr, tradeType: "long", targets: target("58.129999") });
    app.calculateAndDisplay();

    expect(data().stopLossPrice.toString()).toBe("56.6");
    expect(data().targets[0].price.toString()).toBe("58.12");
  });


  it("writes rounded targets back, so the panel is not stale forever", () => {
    seed({ targets: target("51000.1234") });
    app.calculateAndDisplay();

    expect(tradeState.targets[0].price).toBe("51000.12");
    expect(describeStaleness(tradeState.currentTradeData, tradeState).stale).toBe(false);
  });

  it("recalculates when the symbol's precision arrives late", () => {
    marketState.reset();
    seed({ ...atr, tradeType: "short" });
    const before = inputKey(tradeState);
    seedMeta();

    expect(inputKey(tradeState)).not.toBe(before);
  });
});
