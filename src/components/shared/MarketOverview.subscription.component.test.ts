// @vitest-environment happy-dom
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

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import MarketOverview from "./MarketOverview.svelte";
import { marketWatcher } from "../../services/marketWatcher";

vi.mock("../../services/logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../services/marketWatcher", () => ({
  marketWatcher: {
    register: vi.fn(),
    unregister: vi.fn(),
  },
}));

vi.mock("../../services/activeTechnicalsManager.svelte", () => ({
  activeTechnicalsManager: {
    register: vi.fn(),
    unregister: vi.fn(),
  },
}));

vi.mock("../../services/trackingService", () => ({
  trackInteraction: vi.fn(),
  // settings.svelte.ts installs this at module load; the mock must carry it
  // or importing the real settings store fails.
  setTelemetryConsentProvider: vi.fn(),
}));

vi.mock("../../locales/i18n", () => ({
  _: {
    subscribe: (fn: (translate: (key: string) => string) => void) => {
      fn((key: string) => key);
      return () => {};
    },
  },
  locale: {
    subscribe: (fn: (locale: string) => void) => {
      fn("de");
      return () => {};
    },
  },
}));

import { Decimal } from "decimal.js";
import { fundingRateService } from "../../services/fundingRateService.svelte";
import { marketState } from "../../stores/market.svelte";
import { settingsState } from "../../stores/settings.svelte";

describe("MarketOverview subscription lifecycle", () => {
  let mounted: ReturnType<typeof mount> | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    settingsState.showMarketActivity = false;
  });

  afterEach(() => {
    if (mounted) unmount(mounted);
    mounted = undefined;
    document.body.innerHTML = "";
    marketState.data = {};
    vi.restoreAllMocks();
  });

  it("registers price and ticker exactly once on mount, and unregisters on unmount", () => {
    const component = mount(MarketOverview, {
      target: document.body,
      props: { customSymbol: "BTCUSDT" },
    });
    flushSync();

    expect(marketWatcher.register).toHaveBeenCalledTimes(2);
    expect(marketWatcher.register).toHaveBeenCalledWith("BTCUSDT", "price");
    expect(marketWatcher.register).toHaveBeenCalledWith("BTCUSDT", "ticker");

    unmount(component);
    flushSync();

    expect(marketWatcher.unregister).toHaveBeenCalledTimes(2);
    expect(marketWatcher.unregister).toHaveBeenCalledWith("BTCUSDT", "price");
    expect(marketWatcher.unregister).toHaveBeenCalledWith("BTCUSDT", "ticker");
  });

  it("writes the funding rate like its popover does, in the app language (BUG-1042)", () => {
    settingsState.showMarketActivity = true;
    // Opening the popover asks the venue for the history; not here.
    vi.spyOn(fundingRateService, "fetchHistory").mockResolvedValue({} as never);
    // The prices fade in; unmounting before the end would leave a rejected animation behind.
    vi.spyOn(HTMLElement.prototype, "animate").mockReturnValue({ cancel() {}, finished: Promise.resolve() } as unknown as Animation);
    // Written directly: the store only takes buffered updates over in a browser.
    Object.assign(marketState.getOrCreateSymbol("BTCUSDT"), {
      lastPrice: new Decimal(60000),
      fundingRate: new Decimal("0.00007684"),
    });
    mounted = mount(MarketOverview, { target: document.body, props: { customSymbol: "BTCUSDT" } });
    flushSync();
    const trigger = document.querySelector(".funding-popover-container")!;
    expect(trigger.textContent).toContain("0.0077%");

    trigger.dispatchEvent(new MouseEvent("mouseenter"));
    flushSync();
    const popover = trigger.querySelector('[role="tooltip"]')!.textContent!;
    expect(popover).toContain("0.0077%");
    // The market data names no interval yet.
    expect(popover).toContain("marketOverview.fundingRateInterval: -");
  });

  it("writes the header price with comma thousands (BUG-1074)", () => {
    vi.spyOn(HTMLElement.prototype, "animate").mockReturnValue({ cancel() {}, finished: Promise.resolve() } as unknown as Animation);
    Object.assign(marketState.getOrCreateSymbol("BTCUSDT"), { lastPrice: new Decimal("65000.5") });
    mounted = mount(MarketOverview, { target: document.body, props: { customSymbol: "BTCUSDT" } });
    flushSync();
    expect(document.querySelector('[aria-live="off"]')!.textContent!.replace(/\s/g, "")).toContain("65,000.5");
  });
});
