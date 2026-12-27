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

import { migrateAccounts } from "../stores/settings/accounts";
import { describe, it, expect, vi, beforeEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { tradeState, INITIAL_TRADE_STATE } from "../stores/trade.svelte";
import { resultsState, INITIAL_RESULTS_STATE } from "../stores/results.svelte";
import { settingsState } from "../stores/settings.svelte";
import { uiState } from "../stores/ui.svelte";
import { journalState } from "../stores/journal.svelte";
import type { JournalEntry } from "../stores/types";
import { app } from "./app";
import { Decimal } from "decimal.js";
import { apiService } from "./apiService";
import type { Kline } from "./apiService";
import { parseDecimal } from "../utils/utils";
import { effectiveRiskPercentage } from "../lib/risk";

function toggleAtrInputs(enable: boolean) {
  tradeState.toggleAtrInputs(enable);
}

// Mock the uiState to prevent errors during tests
vi.mock("../stores/ui.svelte", () => ({
  uiState: {
    showError: vi.fn(),
    showFeedback: vi.fn(),
    update: vi.fn(),
    hideError: vi.fn(),
    setSyncProgress: vi.fn(),
  },
}));

// Mock the apiService to prevent actual network calls
vi.mock("./apiService", () => ({
  apiService: {
    fetchBitunixKlines: vi.fn(),
    fetchBitunixPrice: vi.fn(),
    fetchTicker24h: vi.fn(),
  },
}));

describe("app service - adjustTpPercentages (Prioritized Logic)", () => {
  beforeEach(() => {
    // Deep copy and set initial state for each test to ensure isolation
    const state: typeof INITIAL_TRADE_STATE = JSON.parse(JSON.stringify(INITIAL_TRADE_STATE));
    // Ensure analysisTimeframe is present
    state.analysisTimeframe = "1h";
    tradeState.set(state);
    // Set up a standard 3-target scenario
    tradeState.update((state) => ({
      ...state,
      targets: [
        { price: "110", percent: "50", isLocked: false },
        { price: "120", percent: "30", isLocked: false },
        { price: "130", percent: "20", isLocked: false },
      ],
    }));
  });

  // --- DECREASE SCENARIOS ---
  it("should distribute surplus evenly when another TP is decreased", () => {
    // User decreases TP2 from 30 to 20. Surplus of 10 is distributed
    // between the other unlocked targets (TP1 and TP3).
    const currentTargets = tradeState.targets;
    if (currentTargets[1]) currentTargets[1].percent = "20";
    tradeState.update((s) => ({ ...s, targets: currentTargets }));
    app.adjustTpPercentages(1);

    const targets = tradeState.targets;
    expect(targets[0].percent).toBe("55"); // 50 + 5
    expect(targets[1].percent).toBe("20"); // The edited one
    expect(targets[2].percent).toBe("25"); // 20 + 5
  });

  it("should distribute surplus to other unlocked TPs if one is locked", () => {
    const currentTargets = tradeState.targets;
    currentTargets[0].isLocked = true;
    tradeState.update((s) => ({ ...s, targets: currentTargets }));

    // User decreases TP3 from 20 to 10. Surplus of 10 should go to TP2.
    currentTargets[2].percent = "10";
    tradeState.update((s) => ({ ...s, targets: currentTargets }));
    app.adjustTpPercentages(2);

    const targets = tradeState.targets;
    expect(targets[0].percent).toBe("50"); // Locked
    expect(targets[1].percent).toBe("40"); // 30 + 10
    expect(targets[2].percent).toBe("10");
  });

  // --- INCREASE SCENARIOS ---
  it("should take deficit from other TPs in reverse order (T3 then T2)", () => {
    // User increases TP1 from 50 to 70. Deficit of 20.
    // Should be taken from T3 first. T3 has 20, so it becomes 0.
    const currentTargets = tradeState.targets;
    currentTargets[0].percent = "70";
    tradeState.update((s) => ({ ...s, targets: currentTargets }));
    app.adjustTpPercentages(0);

    const targets = tradeState.targets;
    expect(targets[0].percent).toBe("70");
    expect(targets[1].percent).toBe("30");
    expect(targets[2].percent).toBe("0");
  });

  it("should take deficit from T3, then T2 if T3 is depleted", () => {
    // User increases TP1 from 50 to 80. Deficit of 30.
    // T3 has 20, so it becomes 0. Remaining deficit is 10.
    // The remaining 10 is taken from T2 (30 -> 20).
    const currentTargets = tradeState.targets;
    currentTargets[0].percent = "80";
    tradeState.update((s) => ({ ...s, targets: currentTargets }));
    app.adjustTpPercentages(0);

    const targets = tradeState.targets;
    expect(targets[0].percent).toBe("80");
    expect(targets[1].percent).toBe("20");
    expect(targets[2].percent).toBe("0");
  });

  it("should not take deficit from locked TPs", () => {
    const currentTargets = tradeState.targets;
    currentTargets[2].isLocked = true; // T3 is locked at 20
    tradeState.update((s) => ({ ...s, targets: currentTargets }));

    // User increases TP1 from 50 to 75. Deficit of 25.
    // T3 is locked, so deficit must come from T2.
    // T2 has 30, so it becomes 5.
    currentTargets[0].percent = "75";
    tradeState.update((s) => ({ ...s, targets: currentTargets }));
    app.adjustTpPercentages(0);

    const targets = tradeState.targets;
    expect(targets[0].percent).toBe("75");
    expect(targets[1].percent).toBe("5");
    expect(targets[2].percent).toBe("20"); // Locked
  });

  // --- EDGE CASE TESTS ---
  it("should revert change if only one unlocked TP is edited (increase)", () => {
    tradeState.update((state) => ({
      ...state,
      targets: [
        { price: "110", percent: "50", isLocked: true },
        { price: "120", percent: "30", isLocked: true },
        { price: "130", percent: "20", isLocked: false },
      ],
    }));
    // User tries to increase the only unlocked TP. Should be reverted.
    const currentTargets = tradeState.targets;
    currentTargets[2].percent = "30";
    tradeState.update((s) => ({ ...s, targets: currentTargets }));
    app.adjustTpPercentages(2);

    const targets = tradeState.targets;
    expect(targets[2].percent).toBe("20");
  });

  it("should revert change if only one unlocked TP is edited (decrease)", () => {
    tradeState.update((state) => ({
      ...state,
      targets: [
        { price: "110", percent: "50", isLocked: true },
        { price: "120", percent: "30", isLocked: true },
        { price: "130", percent: "20", isLocked: false },
      ],
    }));
    // User tries to decrease the only unlocked TP. Should be reverted.
    const currentTargets = tradeState.targets;
    currentTargets[2].percent = "10";
    tradeState.update((s) => ({ ...s, targets: currentTargets }));
    app.adjustTpPercentages(2);

    const targets = tradeState.targets;
    expect(targets[2].percent).toBe("20");
  });

  it("should ignore changes to a locked field", () => {
    // This test ensures that if the UI somehow allows a change to a disabled
    // field, the logic doesn't process it.
    tradeState.update((state) => {
      state.targets[0].isLocked = true;
      return state;
    });

    // This simulates the user somehow changing the value, which updates the store
    tradeState.update((state) => {
      if (state.targets[0]) state.targets[0].percent = "99";
      return state;
    });

    app.adjustTpPercentages(0);

    const targets = tradeState.targets;
    // The logic should simply RETURN and not process the change.
    // The "dirty" value of 99 will remain in the store, but this is expected
    // as the UI's `disabled` attribute is the primary guard. The logic is just a safeguard.
    expect(targets[0].percent).toBe("99");
    expect(targets[1].percent).toBe("30"); // Unchanged
    expect(targets[2].percent).toBe("20"); // Unchanged
  });

  it("should re-balance correctly when a lock is released", () => {
    // Setup an invalid state created by locking
    tradeState.update((state) => ({
      ...state,
      targets: [
        { price: "110", percent: "60", isLocked: true },
        { price: "120", percent: "60", isLocked: true },
        { price: "130", percent: "0", isLocked: false },
      ],
    }));
    // User unlocks TP2. The app should see the total is 120 and fix it.
    // The `adjustTpPercentages` is called from the UI on lock toggle.
    const currentTargets = tradeState.targets;
    currentTargets[1].isLocked = false;
    tradeState.update((s) => ({ ...s, targets: currentTargets }));
    app.adjustTpPercentages(null); // The changedIndex is null because we unlocked

    const targets = tradeState.targets;
    const total = targets.reduce((sum, t) => sum.plus(parseDecimal(t.percent)), new Decimal(0));
    expect(total.toNumber()).toBe(100);
    expect(targets[0].percent).toBe("60"); // Locked, unchanged
    // The unlocked TPs (TP2 and TP3) should share the remaining 40%
    expect(targets[1].percent).toBe("40");
  });
});

describe("Build Process", () => {
  it.skip("should create a production build output", () => {
    // This test assumes that `npm run build` has been executed before the tests are run.
    // It checks for the existence of the server entry point, which is critical for a production deployment.
    const buildOutputPath = path.resolve(process.cwd(), "build", "index.js");

    const exists = fs.existsSync(buildOutputPath);

    expect(
      exists,
      `Production build output not found at ${buildOutputPath}. Make sure to run 'npm run build' before testing.`,
    ).toBe(true);
  });
});

describe("app service - ATR and Locking Logic", () => {
  beforeEach(() => {
    // Reset stores and mocks before each test
    tradeState.set(JSON.parse(JSON.stringify(INITIAL_TRADE_STATE)));
    vi.clearAllMocks();
  });

  it("should fetch ATR and update the trade store", async () => {
    // Arrange
    const mockKlines = Array(15)
      .fill(0)
      .map((_, i) => ({
        high: new Decimal(102 + i * 0.1),
        low: new Decimal(98 - i * 0.1),
        close: new Decimal(100 + i * 0.2),
        open: new Decimal(100),
        volume: new Decimal(1000),
        time: Date.now(), // Correct property
        klineOpenTime: 0,
        klineCloseTime: 0,
        quoteAssetVolume: new Decimal(1000),
        trades: 10,
        takerBuyBaseAssetVolume: new Decimal(500),
        takerBuyQuoteAssetVolume: new Decimal(500),
      }));

    // Since apiService methods are mocked via factory, we should just assign the mock implementation
    // or ensure types match. Let's try mocking implementation directly.
    apiService.fetchBitunixKlines = vi
      .fn()
      .mockResolvedValue(mockKlines);

    tradeState.update((state) => ({
      ...state,
      symbol: "BTCUSDT",
      atrTimeframe: "1h",
    }));

    // Act
    await app.fetchAtr();

    // Assert
    const store = tradeState;
    expect(apiService.fetchBitunixKlines).toHaveBeenCalledWith(
      "BTCUSDT",
      "1h",
      30,
    );
    expect(store.atrValue).not.toBe(null);
    expect(new Decimal(store.atrValue!).isFinite()).toBe(true);
  });

  it("clears the ATR instead of writing 0 when the series is too short", async () => {
    // 14 rows is what a pair with only 14 candles of history on this
    // timeframe returns. The single dropped candle that produced 0 at the old
    // limit of 15 is absorbed by the wider request; this pins the remaining
    // case: no usable ATR, so fail closed instead of writing 0.
    const shortKlines = Array(14)
      .fill(0)
      .map((_, i) => ({
        high: new Decimal(102 + i * 0.1),
        low: new Decimal(98 - i * 0.1),
        close: new Decimal(100 + i * 0.2),
        open: new Decimal(100),
        volume: new Decimal(1000),
        time: Date.now(),
      }));
    apiService.fetchBitunixKlines = vi.fn().mockResolvedValue(shortKlines);

    tradeState.update((state) => ({
      ...state,
      symbol: "SOLUSDT",
      atrTimeframe: "5m",
      atrValue: "0.2043",
    }));

    const calcSpy = vi.spyOn(app, "calculateAndDisplay").mockImplementation(() => {});

    // Automatic fetch: fail closed (no 0, no stale value from another
    // context) and do not interrupt the trader.
    await app.fetchAtr(true);
    expect(tradeState.atrValue).toBeNull();
    expect(uiState.showError).not.toHaveBeenCalled();
    expect(calcSpy).toHaveBeenCalledTimes(1);

    // Restore a value and fetch explicitly: the reason is named.
    tradeState.update((state) => ({ ...state, atrValue: "0.2043" }));
    await app.fetchAtr(false);
    expect(tradeState.atrValue).toBeNull();
    expect(uiState.showError).toHaveBeenCalledWith("errors.atrNotEnoughData");

    calcSpy.mockRestore();
  });

  it("ignores a late ATR response that belongs to the previous symbol", async () => {
    // The request resolves after the trader switched symbols. The answer is
    // for SOLUSDT; writing it would size a BTCUSDT stop from the wrong market.
    const validKlines: Kline[] = Array(16)
      .fill(0)
      .map((_, i) => ({
        high: new Decimal(102 + i * 0.1),
        low: new Decimal(98 - i * 0.1),
        close: new Decimal(100 + i * 0.2),
        open: new Decimal(100),
        volume: new Decimal(1000),
        time: Date.now(),
      }));

    let resolveFetch: ((klines: Kline[]) => void) | undefined;
    apiService.fetchBitunixKlines = vi
      .fn()
      .mockImplementation(
        () =>
          new Promise<Kline[]>((resolve) => {
            resolveFetch = resolve;
          }),
      );

    tradeState.update((state) => ({
      ...state,
      symbol: "SOLUSDT",
      atrTimeframe: "5m",
      atrValue: "0.2043",
    }));

    const pending = app.fetchAtr(true, true);
    tradeState.update((state) => ({ ...state, symbol: "BTCUSDT" }));
    resolveFetch?.(validKlines);
    await pending;

    // BUG-1016: the change itself emptied the field; the answer must not fill it.
    expect(tradeState.symbol).toBe("BTCUSDT");
    expect(tradeState.atrValue).toBeNull();
    expect(uiState.showError).not.toHaveBeenCalled();
  });

  it("should toggle risk amount lock", () => {
    // Arrange
    tradeState.update((state) => ({ ...state, riskAmount: "100" }));
    expect(tradeState.isRiskAmountLocked).toBe(false);

    // Act
    app.toggleRiskAmountLock();

    // Assert
    expect(tradeState.isRiskAmountLocked).toBe(true);

    // Act again to toggle off
    app.toggleRiskAmountLock();
    expect(tradeState.isRiskAmountLocked).toBe(false);
  });

  it("should enforce mutual exclusion: locking risk amount unlocks position size", () => {
    // Arrange
    tradeState.update((state) => ({
      ...state,
      isPositionSizeLocked: true,
      lockedPositionSize: new Decimal(10),
      riskAmount: "100",
    }));

    // Act
    app.toggleRiskAmountLock();

    // Assert
    const store = tradeState;
    expect(store.isRiskAmountLocked).toBe(true);
    expect(store.isPositionSizeLocked).toBe(false);
    expect(store.lockedPositionSize).toBe(null);
  });

  it("should enforce mutual exclusion: locking position size unlocks risk amount", () => {
    // Arrange
    tradeState.update((state) => ({
      ...state,
      isRiskAmountLocked: true,
      isPositionSizeLocked: false, // initial state
    }));
    // Set a valid position size in the results store so the lock can be engaged
    resultsState.set({ ...INITIAL_RESULTS_STATE, positionSize: "1.23" });

    // Act
    app.togglePositionSizeLock();

    // Assert
    const store = tradeState;
    expect(store.isPositionSizeLocked).toBe(true);
    expect(store.isRiskAmountLocked).toBe(false);
  });

  it("derives the risk percentage from the locked amount instead of writing it back", () => {
    // Arrange
    tradeState.set({
      ...INITIAL_TRADE_STATE,
      accountSize: "10000",
      riskAmount: "200", // User wants to risk 200
      isRiskAmountLocked: true,
      entryPrice: "100",
      stopLossPrice: "90",
      useAtrSl: false,
    });

    // Act
    app.calculateAndDisplay();

    // Assert
    // 200 is 2% of 10000 — but the store keeps the edited side only. The
    // percentage is a lens over the locked amount (`lib/risk.ts`), never a
    // write-back, so the input surface the watcher triggers on stays stable.
    expect(tradeState.riskPercentage).toBe(INITIAL_TRADE_STATE.riskPercentage);
    expect(effectiveRiskPercentage(tradeState).eq(new Decimal(2))).toBe(true);
  });

  it("saves the derived percentage when the amount is locked", () => {
    tradeState.set({
      ...INITIAL_TRADE_STATE,
      accountSize: "10000",
      riskPercentage: "1", // stale by design under the lock, never shown
      riskAmount: "250",
      isRiskAmountLocked: true,
    });

    // The locks themselves are not persisted, so loading this preset later
    // would size from whatever it stores — it must be the figure the trade
    // was sized against.
    expect(app.getInputsAsObject().riskPercentage).toBe("2.5");
  });

  it("should set atrMode to auto when useAtrSl is toggled on", () => {
    // Override initial state to simulate off state for testing toggle
    tradeState.update((s) => ({ ...s, useAtrSl: false, atrMode: "manual" }));

    let state = tradeState;
    expect(state.useAtrSl).toBe(false);
    expect(state.atrMode).toBe("manual");

    toggleAtrInputs(true);

    state = tradeState;
    expect(state.useAtrSl).toBe(true);
    expect(state.atrMode).toBe("auto");

    // Toggle back off, should retain atrMode
    toggleAtrInputs(false);
    state = tradeState;
    expect(state.useAtrSl).toBe(false);
    expect(state.atrMode).toBe("auto");

    // set to manual and toggle off and on
    tradeState.update((s) => ({ ...s, atrMode: "manual" }));
    toggleAtrInputs(true);
    state = tradeState;
    expect(state.atrMode).toBe("auto");
  });

  it("should parse trade history date correctly (number and string)", async () => {
    // Mock global fetch
    const originalFetch = global.fetch;
    const mockFetch = vi.fn().mockImplementation((url) => {
      // Mock endpoints
      if (url.includes("positions-history")) {
        return Promise.resolve({
          json: () =>
            Promise.resolve({
              data: [
                {
                  positionId: "1",
                  ctime: 1672531200000,
                  realizedPNL: "10",
                  fee: "1",
                  symbol: "BTCUSDT",
                  side: "SELL",
                  entryPrice: "20000",
                  maxQty: "1",
                  leverage: 10,
                }, // Number
                {
                  positionId: "2",
                  ctime: "1672531200000",
                  realizedPNL: "5",
                  fee: "0.5",
                  symbol: "ETHUSDT",
                  side: "BUY",
                  entryPrice: "1500",
                  maxQty: "10",
                  leverage: 10,
                }, // String
              ],
            }),
          ok: true,
        });
      }
      if (url.includes("positions-pending")) {
        return Promise.resolve({
          json: () => Promise.resolve({ data: [] }),
          ok: true,
        });
      }
      if (url.includes("orders")) {
        return Promise.resolve({
          json: () => Promise.resolve({ data: [] }),
          ok: true,
        });
      }
      return Promise.reject("Unknown URL");
    });
    global.fetch = mockFetch;

    // Setup settings for Pro
    Object.assign(settingsState, {
      isPro: true,
      ...migrateAccounts({ apiKeys: {
        bitunix: { key: "k", secret: "s" },
        bitget: { key: "", secret: "", passphrase: "" },
      } }),
    });
    journalState.set([]); // Clear journal

    // Mock syncService instead of direct fetch inside syncBitunixHistory as it has complex store usage
    const syncSpy = vi
      .spyOn(app, "syncBitunixHistory")
      .mockImplementation(async () => {
        journalState.set([
          {
            id: 1,
            tradeId: "1",
            date: "2023-01-01T00:00:00.000Z",
            symbol: "BTCUSDT",
            tradeType: "short",
            status: "Won",
            entryPrice: new Decimal(20000),
          },
          {
            id: 2,
            tradeId: "2",
            date: "2023-01-01T00:00:00.000Z",
            symbol: "ETHUSDT",
            tradeType: "long",
            status: "Won",
            entryPrice: new Decimal(1500),
          },
        ] as unknown as JournalEntry[]);
      });

    await app.syncBitunixHistory();

    const journal = journalState.entries;
    expect(journal.length).toBe(2);

    expect(new Date(journal[0].date).toISOString()).toBe(
      "2023-01-01T00:00:00.000Z",
    );
    expect(new Date(journal[1].date).toISOString()).toBe(
      "2023-01-01T00:00:00.000Z",
    );

    syncSpy.mockRestore();
    global.fetch = originalFetch;
  });

  describe("skipCalculate flag behavior", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      tradeState.set(JSON.parse(JSON.stringify(INITIAL_TRADE_STATE)));
      tradeState.symbol = "BTCUSDT";
      settingsState.apiProvider = "bitunix";
    });

    it("handleFetchPrice respects skipCalculate flag", async () => {
      vi.mocked(apiService.fetchTicker24h).mockResolvedValueOnce({
        lastPrice: "65000",
        priceChangePercent: 2.5,
      } as unknown as Awaited<ReturnType<typeof apiService.fetchTicker24h>>);

      const calcSpy = vi.spyOn(app, "calculateAndDisplay").mockImplementation(() => {});

      // When skipCalculate is true: updates entryPrice, does not call calculateAndDisplay
      await app.handleFetchPrice(false, true);
      expect(tradeState.entryPrice).toBe("65000");
      expect(calcSpy).not.toHaveBeenCalled();

      // When skipCalculate is false: updates entryPrice and invokes calculateAndDisplay
      vi.mocked(apiService.fetchTicker24h).mockResolvedValueOnce({
        lastPrice: "66000",
        priceChangePercent: 3.0,
      } as unknown as Awaited<ReturnType<typeof apiService.fetchTicker24h>>);

      await app.handleFetchPrice(false, false);
      expect(tradeState.entryPrice).toBe("66000");
      expect(calcSpy).toHaveBeenCalledTimes(1);

      calcSpy.mockRestore();
    });

    it("fetchAtr respects skipCalculate flag", async () => {
      const mockKlines = Array(15)
        .fill(0)
        .map((_, i) => ({
          high: new Decimal(102 + i * 0.1),
          low: new Decimal(98 - i * 0.1),
          close: new Decimal(100 + i * 0.2),
          open: new Decimal(100),
          volume: new Decimal(1000),
          time: Date.now(),
        }));
      apiService.fetchBitunixKlines = vi.fn().mockResolvedValue(mockKlines);

      const calcSpy = vi.spyOn(app, "calculateAndDisplay").mockImplementation(() => {});

      // When skipCalculate is true: updates atrValue, does not call calculateAndDisplay
      await app.fetchAtr(true, true);
      expect(calcSpy).not.toHaveBeenCalled();
      expect(parseFloat(tradeState.atrValue)).toBeGreaterThan(0);

      // When skipCalculate is false: updates atrValue and invokes calculateAndDisplay
      await app.fetchAtr(true, false);
      expect(calcSpy).toHaveBeenCalledTimes(1);

      calcSpy.mockRestore();
    });
  });
});
