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

/*
 * BUG-1016 — an answer or a stored price for one symbol must not fill the form
 * of another.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: true }));

vi.mock("../stores/ui.svelte", () => ({
  uiState: { showError: vi.fn(), hideError: vi.fn(), showFeedback: vi.fn() },
}));

// Opens IndexedDB on import once `browser` is true; nothing here reads it.
vi.mock("./storageService", () => ({
  storageService: { getItem: vi.fn(async () => null), setItem: vi.fn(async () => {}) },
}));

vi.mock("./apiService", () => ({
  apiService: { fetchBitunixKlines: vi.fn(), fetchTicker24h: vi.fn() },
}));

import { app } from "./app";
import { apiService } from "./apiService";
import type { Kline } from "./apiService";
import { CONSTANTS } from "../lib/constants";
import { settingsState } from "../stores/settings.svelte";
import { tradeState } from "../stores/trade.svelte";
import { uiState } from "../stores/ui.svelte";

type Ticker = Awaited<ReturnType<typeof apiService.fetchTicker24h>>;

function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const ticker = (lastPrice: string) => ({ lastPrice }) as unknown as Ticker;

const KLINES = Array.from({ length: 16 }, (_, i) => ({
  open: new Decimal(100),
  high: new Decimal(102 + i * 0.1),
  low: new Decimal(98 - i * 0.1),
  close: new Decimal(100 + i * 0.2),
  volume: new Decimal(1000),
  time: i,
})) as unknown as Kline[];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(app, "calculateAndDisplay").mockImplementation(() => {});
  settingsState.apiProvider = "bitunix";
  tradeState.resetInputs(false, false);
  tradeState.symbol = "SOLUSDT";
  app.currentMarketPrice = null;
});

afterEach(() => {
  vi.restoreAllMocks();
  settingsState.apiProvider = "bitunix";
  tradeState.resetInputs(false, false);
});

describe("BUG-1016 — late answers", () => {
  it("drops a price that arrives after the symbol changed", async () => {
    const answer = held<Ticker>();
    vi.mocked(apiService.fetchTicker24h).mockReturnValueOnce(answer.promise);

    const pending = app.handleFetchPrice(false, true);
    tradeState.symbol = "LINKUSDT";
    answer.resolve(ticker("63"));
    await pending;

    expect(tradeState.symbol).toBe("LINKUSDT");
    expect(tradeState.entryPrice).toBeNull();
    expect(app.currentMarketPrice).toBeNull();
  });

  it("drops a price of the venue the trader has left", async () => {
    const answer = held<Ticker>();
    vi.mocked(apiService.fetchTicker24h).mockReturnValueOnce(answer.promise);

    const pending = app.handleFetchPrice(false, true);
    settingsState.apiProvider = "bitget";
    answer.resolve(ticker("63"));
    await pending;

    expect(tradeState.entryPrice).toBeNull();
  });

  it("does not report a failed read of a symbol that is no longer selected", async () => {
    const price = held<Ticker>();
    const klines = held<Kline[]>();
    vi.mocked(apiService.fetchTicker24h).mockReturnValueOnce(price.promise);
    vi.mocked(apiService.fetchBitunixKlines).mockReturnValueOnce(klines.promise);

    const pending = [app.handleFetchPrice(false, true), app.fetchAtr(false, true)];
    tradeState.symbol = "LINKUSDT";
    price.reject(new Error("offline"));
    klines.reject(new Error("offline"));
    await Promise.all(pending);

    expect(uiState.showError).not.toHaveBeenCalled();
  });

  it("still reports a failed read of the selected symbol", async () => {
    vi.mocked(apiService.fetchTicker24h).mockRejectedValueOnce(new Error("offline"));
    vi.mocked(apiService.fetchBitunixKlines).mockRejectedValueOnce(new Error("offline"));

    await app.handleFetchPrice(false, true);
    await app.fetchAtr(false, true);

    expect(uiState.showError).toHaveBeenCalledWith("errors.priceFetchFailed");
    expect(uiState.showError).toHaveBeenCalledWith("errors.atrFetchFailed");
  });

  it("takes an answer for the same symbol in another spelling", async () => {
    const price = held<Ticker>();
    const klines = held<Kline[]>();
    vi.mocked(apiService.fetchTicker24h).mockReturnValueOnce(price.promise);
    vi.mocked(apiService.fetchBitunixKlines).mockReturnValueOnce(klines.promise);
    tradeState.symbol = "sol";

    const pending = [app.handleFetchPrice(true, true), app.fetchAtr(true, true)];
    tradeState.symbol = "SOLUSDT";
    price.resolve(ticker("63"));
    klines.resolve(KLINES);
    await Promise.all(pending);

    expect(tradeState.entryPrice).toBe("63");
    expect(tradeState.atrValue).not.toBeNull();
  });
});

describe("BUG-1016 — values entered while an automatic read runs", () => {
  function start(isAuto: boolean) {
    const price = held<Ticker>();
    const klines = held<Kline[]>();
    vi.mocked(apiService.fetchTicker24h).mockReturnValueOnce(price.promise);
    vi.mocked(apiService.fetchBitunixKlines).mockReturnValueOnce(klines.promise);
    const pending = [app.handleFetchPrice(isAuto, true), app.fetchAtr(isAuto, true)];
    return async (candles: Kline[]) => {
      price.resolve(ticker("63"));
      klines.resolve(candles);
      await Promise.all(pending);
    };
  }

  it.each([
    ["a usable answer", KLINES],
    ["too few candles", KLINES.slice(0, 2)],
  ])("keeps them on %s", async (_name, candles) => {
    const finish = start(true);
    tradeState.entryPrice = "60";
    tradeState.atrValue = "0.7";
    await finish(candles);

    expect(tradeState.entryPrice).toBe("60");
    expect(tradeState.atrValue).toBe("0.7");
  });

  it.each([null, ""])("leaves them empty when they were removed meanwhile (%j)", async (empty) => {
    tradeState.entryPrice = "60";
    tradeState.atrValue = "0.7";
    const finish = start(true);
    tradeState.entryPrice = empty;
    tradeState.atrValue = empty;
    await finish(KLINES);

    expect(tradeState.entryPrice).toBe(empty);
    expect(tradeState.atrValue).toBe(empty);
  });

  it("fills fields that were empty all along, however empty is written", async () => {
    tradeState.entryPrice = null;
    tradeState.atrValue = null;
    const finish = start(true);
    tradeState.entryPrice = "";
    tradeState.atrValue = "";
    await finish(KLINES);

    expect(tradeState.entryPrice).toBe("63");
    expect(tradeState.atrValue).toBeTruthy();
  });

  it("refreshes values that were there before the read", async () => {
    tradeState.entryPrice = "60";
    tradeState.atrValue = "0.7";
    await start(true)(KLINES);

    expect(tradeState.entryPrice).toBe("63");
    expect(tradeState.atrValue).not.toBe("0.7");
  });

  it("replaces them when the trader asked for the read", async () => {
    const finish = start(false);
    tradeState.entryPrice = "60";
    tradeState.atrValue = "0.7";
    await finish(KLINES);

    expect(tradeState.entryPrice).toBe("63");
    expect(tradeState.atrValue).not.toBe("0.7");
  });
});

describe("BUG-1016 — presets", () => {
  function store(preset: Record<string, unknown>) {
    vi.mocked(globalThis.localStorage.getItem).mockImplementation((key: string) =>
      key === CONSTANTS.LOCAL_STORAGE_PRESETS_KEY ? JSON.stringify({ mine: preset }) : null,
    );
  }

  afterEach(() => {
    vi.mocked(globalThis.localStorage.getItem).mockReset();
  });

  it("does not take the live price of the old symbol as entry", () => {
    app.currentMarketPrice = new Decimal("63");
    tradeState.entryPrice = "62.5";
    tradeState.atrValue = "0.5";
    store({
      symbol: "BTCUSDT",
      useAtrSl: true,
      targets: [{ price: "70000", percent: "100", isLocked: false }],
    });

    app.loadPreset("mine");

    expect(tradeState.symbol).toBe("BTCUSDT");
    expect(tradeState.entryPrice).toBeNull();
    expect(tradeState.atrValue).toBeNull();
    // Symbol and targets come together, so the targets fit.
    expect(tradeState.targets.map((t) => t.price)).toEqual(["70000"]);
  });

  it("takes the live price when the preset is for the symbol on screen", () => {
    app.currentMarketPrice = new Decimal("63");
    store({ symbol: "SOLUSDT", useAtrSl: true });

    app.loadPreset("mine");

    expect(tradeState.entryPrice).toBe("63");
  });
});
