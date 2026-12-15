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
 * BUG-0953 — bracket levels leave the calculator at the symbol's decimal
 * precision (`quotePrecision`), so the venue is not handed a finer price. The
 * captured `10002` is consistent with this, not proof. Rounding goes towards
 * the entry, so a locked position size cannot derive a larger risk.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Decimal } from "decimal.js";
import { tradeState, INITIAL_TRADE_STATE } from "../stores/trade.svelte";
import { settingsState } from "../stores/settings.svelte";
import { marketState, type TradingPairInfo } from "../stores/market.svelte";
import { app } from "./app";
import { resultsState } from "../stores/results.svelte";
import { uiState } from "../stores/ui.svelte";
import { inputKey } from "./tradeCalculator.svelte";
import { describeStaleness } from "../lib/tradeStaleness";
import { formatApiNum } from "../utils/utils";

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
    venue: "bitunix",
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
    // The wire formatter does not add the unrounded decimals back.
    expect(formatApiNum(tradeState.stopLossPrice)).toBe("57.8");
    // The formula names the stop that is sent; the operands stay unrounded.
    expect(resultsState.atrFormulaText).toContain("≈ 57.8");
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

  it("rounds a locked-size stop towards the entry, so the risk cannot grow", () => {
    // 50000 - 49499.996 = 500.004 risk at size 1. Inverted rounding would
    // give 49499.99 and 500.01 — more than was sized.
    seed({
      stopLossPrice: "49499.996",
      isPositionSizeLocked: true,
      lockedPositionSize: "1",
      targets: [],
    });
    app.calculateAndDisplay();

    expect(tradeState.stopLossPrice).toBe("49500");
    expect(data().positionSize.toString()).toBe("1");
    const distance = new Decimal("50000").minus(tradeState.stopLossPrice);
    expect(distance.lte(new Decimal("500.004"))).toBe(true);
  });

  it("refuses to calculate without the venue's price precision", () => {
    marketState.setSymbolMeta("BTCUSDT", {
      symbol: "BTCUSDT",
      venue: "bitunix",
      basePrecision: 4,
    } as TradingPairInfo);
    seed();

    app.calculateAndDisplay();

    expect(tradeState.currentTradeData).toBeNull();
    expect(vi.mocked(uiState.showError)).toHaveBeenCalled();
  });

  it("refuses a limit entry finer than the venue tick instead of moving it", () => {
    seed({ entryOrderType: "limit", entryPrice: "50000.123" });

    app.calculateAndDisplay();

    expect(tradeState.currentTradeData).toBeNull();
    expect(vi.mocked(uiState.showError)).toHaveBeenCalled();
  });

  it("refuses a target that would round below the smallest tick", () => {
    seed({ targets: target("0.001") });

    app.calculateAndDisplay();

    expect(tradeState.currentTradeData).toBeNull();
    expect(vi.mocked(uiState.showError)).toHaveBeenCalled();
  });

  it("changes the key when the symbol's precision arrives late", () => {
    marketState.reset();
    seed({ ...atr, tradeType: "short" });
    const before = inputKey(tradeState);
    seedMeta();

    expect(inputKey(tradeState)).not.toBe(before);
  });
});
