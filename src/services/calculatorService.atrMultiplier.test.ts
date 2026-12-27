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
 * BUG-1028 — an unreadable ATR multiplier is stored as "0". An empty one is
 * read as the default, so "0" has to stop the calculation.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Decimal } from "decimal.js";
import { tradeState, INITIAL_TRADE_STATE } from "../stores/trade.svelte";
import { resultsState } from "../stores/results.svelte";
import { settingsState } from "../stores/settings.svelte";
import { marketState, type TradingPairInfo } from "../stores/market.svelte";
import { uiState } from "../stores/ui.svelte";
import { app } from "./app";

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

function seedTrade(over: Record<string, unknown> = {}) {
    const state = JSON.parse(JSON.stringify(INITIAL_TRADE_STATE));
    tradeState.set({
        ...state,
        symbol: "BTCUSDT",
        tradeType: "long",
        accountSize: "10000",
        riskPercentage: "1",
        entryPrice: "50000",
        stopLossPrice: "49500",
        leverage: "10",
        useAtrSl: false,
        isRiskAmountLocked: false,
        isPositionSizeLocked: false,
        targets: [],
        ...over,
    });
}

function seedMeta(key: string, over: Partial<TradingPairInfo> = {}) {
    marketState.setSymbolMeta(key, {
        symbol: key,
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
        ...over,
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    marketState.reset();
    settingsState.apiProvider = "bitunix";
});

afterEach(() => marketState.reset());

describe("ATR multiplier", () => {
    const atr = { useAtrSl: true, atrMode: "manual", atrValue: "100" };

    it.each([
        ["0", "-"],
        ["2", "0.5"],
    ])("sizes a multiplier of %j as %j", (atrMultiplier, size) => {
        seedMeta("BTCUSDT");
        seedTrade({ ...atr, atrMultiplier });

        app.calculateAndDisplay();

        expect(resultsState.positionSize).toBe(size);
    });
});
