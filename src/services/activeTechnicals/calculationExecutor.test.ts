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

import { describe, it, expect, beforeEach, vi } from "vitest";
import { Decimal } from "decimal.js";
import type { IndicatorSettings, Kline, TechnicalsData } from "../technicalsTypes";

const mocks = vi.hoisted(() => {
  const state = {
    settings: {
      historyLimit: 750,
      rsi: { enabled: true },
      stochRsi: { enabled: true },
    },
    settingsJson: "",
    marketData: {} as Record<string, unknown>,
  };
  state.settingsJson = JSON.stringify(state.settings);
  return {
    state,
    updateSymbol: vi.fn(),
    isBackfilling: vi.fn(() => false),
    initializeTechnicals: vi.fn(),
    updateTechnicals: vi.fn(),
    schedule: vi.fn((fn: () => void) => fn()),
    logger: {
      debug: vi.fn(),
      log: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  };
});

vi.mock("../../stores/indicator.svelte", () => ({
  indicatorState: {
    toJSON: () => structuredClone(mocks.state.settings),
    get _cachedJson() {
      return mocks.state.settingsJson;
    },
  },
}));

vi.mock("../../stores/market.svelte", () => ({
  marketState: {
    data: mocks.state.marketData,
    updateSymbol: mocks.updateSymbol,
  },
}));

vi.mock("../technicalsService", () => ({
  technicalsService: {
    initializeTechnicals: mocks.initializeTechnicals,
    updateTechnicals: mocks.updateTechnicals,
  },
}));

vi.mock("../marketWatcher", () => ({
  marketWatcher: {
    isBackfilling: mocks.isBackfilling,
  },
}));

vi.mock("../../utils/scheduler", () => ({
  scheduler: {
    schedule: mocks.schedule,
  },
}));

vi.mock("../../utils/utils", () => ({
  getIntervalMs: () => 3_600_000,
}));

vi.mock("../logger", () => ({
  logger: mocks.logger,
}));

import { CalculationExecutor } from "./calculationExecutor";

function emptyTechnicals(): TechnicalsData {
  return {
    oscillators: [],
    movingAverages: [],
    summary: { buy: 0, sell: 0, neutral: 0, action: "Neutral" },
  };
}

function kline(time: number, price: number): Kline {
  return {
    time,
    open: new Decimal(price),
    high: new Decimal(price + 1),
    low: new Decimal(price - 1),
    close: new Decimal(price),
    volume: new Decimal(1000),
  };
}

function syncSettingsJson(): void {
  mocks.state.settingsJson = JSON.stringify(mocks.state.settings);
}

describe("CalculationExecutor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.settings.rsi.enabled = true;
    syncSettingsJson();
    for (const symbol of Object.keys(mocks.state.marketData)) {
      delete mocks.state.marketData[symbol];
    }
    mocks.state.marketData.BTCUSDT = {
      klines: { "1h": [kline(1_000, 100), kline(3_600_000, 101)] },
      technicals: {},
    };
    mocks.isBackfilling.mockReturnValue(false);
    mocks.initializeTechnicals.mockResolvedValue(emptyTechnicals());
    mocks.updateTechnicals.mockResolvedValue(emptyTechnicals());
  });

  it("forwards the current indicator settings on the worker UPDATE path", async () => {
    const executor = new CalculationExecutor();

    await executor.performCalculation("BTCUSDT", "1h");
    expect(mocks.initializeTechnicals).toHaveBeenCalledTimes(1);

    // Toggling an indicator in settings changes the settings hash and forces
    // a fresh INITIALIZE with the new flag.
    mocks.state.settings.rsi.enabled = false;
    syncSettingsJson();
    await executor.performCalculation("BTCUSDT", "1h");
    expect(mocks.initializeTechnicals).toHaveBeenCalledTimes(2);
    expect(mocks.initializeTechnicals.mock.calls[1][3]).toMatchObject({
      rsi: { enabled: false },
    });

    // The next tick on the same candle upgrades to UPDATE — the worker must
    // receive the same settings, otherwise it falls back to all indicators
    // enabled and the Technicals panel shows toggled-off indicators again.
    await executor.performCalculation("BTCUSDT", "1h");
    expect(mocks.updateTechnicals).toHaveBeenCalledTimes(1);
    const updateSettings = mocks.updateTechnicals.mock.calls[0][3] as
      | IndicatorSettings
      | undefined;
    expect(updateSettings).toMatchObject({ rsi: { enabled: false } });
  });
});
