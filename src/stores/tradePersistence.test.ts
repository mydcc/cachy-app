// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
 * FOR A PARTICULAR PURPOSE. See the GNU Affero General Public License for more
 * details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * BUG-0962 — the trade draft is Class A data and only ever lives in this
 * browser. When the browser refuses the write (quota, private mode, a storage
 * backend that throws), the trader must learn that the draft is not on disk;
 * before the fix the failure was a dev-only console line and production stayed
 * silent.
 *
 * Two isolation rules make the guards able to fail:
 *
 * - every test imports a fresh module graph, because the store's
 *   once-per-session latch is instance state and would otherwise mask a
 *   regression in the next test;
 * - `localStorage.setItem` is the bare `vi.fn` the setup file installs, not a
 *   spy this file owns — `spyOn` returns it unchanged and `restoreAllMocks`
 *   would not clear its history, so it is reset explicitly.
 *
 * The unit project runs with `browser = false`, which makes the store skip
 * persistence; this file mocks the flag to true so the real save path runs.
 * Effects are inert in the unit project, so the test drives that path through
 * `save()`, which reaches the same debounced callback the auto-save effect
 * calls in the browser.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../tests/helpers/app-environment", () => ({
  browser: true,
  dev: true,
  building: false,
}));

// The gate lets one test hold the dictionary back, so "wait for it before
// showing the message" can fail when the wait is removed.
const i18nGate = vi.hoisted(() => ({
  ready: Promise.resolve() as Promise<void>,
  release: null as null | (() => void),
}));

vi.mock("../locales/i18n", async () => {
  const { readable } = await import("svelte/store");
  return {
    // Identity translator: the assertions then name the key the code asked
    // for, and a wrong key fails instead of silently passing.
    _: readable((key: string) => key),
    locale: readable("en"),
    // A getter, not the promise: the mocked module is evaluated once, but the
    // import is a live binding, so the store reads whatever the gate holds at
    // report time.
    get i18nReady() {
      return i18nGate.ready;
    },
  };
});

type TradeStore = typeof import("./trade.svelte");
type ToastModule = typeof import("../services/toastService.svelte");

/** A module graph of its own, so the once-per-session latch starts unset. */
async function freshStore(): Promise<{
  trade: TradeStore["tradeState"];
  toast: ToastModule["toastService"];
}> {
  const { tradeState } = await import("./trade.svelte");
  const { toastService } = await import("../services/toastService.svelte");
  return { trade: tradeState, toast: toastService };
}

function saveNow(trade: TradeStore["tradeState"]): void {
  (trade as unknown as { save(): void }).save();
}

/** Let the 1000 ms debounce fire and the queued toast microtask settle. */
function flushSave(): Promise<void> {
  return vi.advanceTimersByTimeAsync(1000);
}

function quotaError(): void {
  throw new DOMException("quota", "QuotaExceededError");
}

beforeEach(() => {
  vi.useFakeTimers();
  // A fresh module graph per test: the latch lives on the singleton.
  vi.resetModules();
  i18nGate.ready = Promise.resolve();
  // The setup file's bare mock, not a spy: reset it by hand.
  vi.mocked(globalThis.localStorage.setItem).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Trade draft persistence (BUG-0962)", () => {
  it("tells the trader in a production build, once, and the message is sticky", async () => {
    vi.stubEnv("DEV", false);
    const { trade, toast } = await freshStore();
    const error = vi.spyOn(toast, "error").mockImplementation(() => {});
    const setItem = vi.mocked(globalThis.localStorage.setItem);
    setItem.mockImplementation(quotaError);

    saveNow(trade);
    await flushSave();

    expect(setItem, "the store attempted the save").toHaveBeenCalledTimes(1);
    expect(error, "one message, independent of DEV").toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain("tradeDraftSaveFailed");
    expect(error.mock.calls[0][1], "sticky, so it cannot vanish unseen").toBe(0);

    saveNow(trade);
    await flushSave();

    // Without this the silence assertion has no subject: it would also pass if
    // the second save never happened.
    expect(setItem, "the second save really ran").toHaveBeenCalledTimes(2);
    expect(error, "no repeat within the session").toHaveBeenCalledTimes(1);
  });

  it("stays quiet when the write succeeds", async () => {
    const { trade, toast } = await freshStore();
    const error = vi.spyOn(toast, "error").mockImplementation(() => {});
    const setItem = vi.mocked(globalThis.localStorage.setItem);
    setItem.mockImplementation(() => {});

    saveNow(trade);
    await flushSave();

    expect(setItem, "positive control: the save ran").toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
  });

  it("does not spend the session warning on a serialisation error", async () => {
    const { trade, toast } = await freshStore();
    const error = vi.spyOn(toast, "error").mockImplementation(() => {});
    const setItem = vi.mocked(globalThis.localStorage.setItem);
    setItem.mockImplementation(() => {});

    // A field only `JSON.stringify` can choke on; the snapshot returns
    // `targets` by reference, so this reaches the serializer.
    (trade.targets as unknown as Array<Record<string, unknown>>).push({
      toJSON() {
        throw new Error("circular");
      },
    });
    saveNow(trade);
    await flushSave();

    expect(setItem, "the write never ran").not.toHaveBeenCalled();
    expect(error, "not a storage failure").not.toHaveBeenCalled();

    // The session's one warning is still there for a real storage failure.
    (trade.targets as unknown as Array<Record<string, unknown>>).pop();
    setItem.mockImplementation(quotaError);
    saveNow(trade);
    await flushSave();

    expect(error, "the quota failure still reports").toHaveBeenCalledTimes(1);
  });

  it("waits for the dictionary, so the toast never shows a raw key", async () => {
    i18nGate.ready = new Promise<void>((resolve) => {
      i18nGate.release = resolve;
    });
    const { trade, toast } = await freshStore();
    const error = vi.spyOn(toast, "error").mockImplementation(() => {});
    vi.mocked(globalThis.localStorage.setItem).mockImplementation(quotaError);

    saveNow(trade);
    await flushSave();
    expect(error, "held back until the locale resolves").not.toHaveBeenCalled();

    i18nGate.release?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(error, "then shown, with the translated key").toHaveBeenCalledTimes(1);
  });

  it("restores a draft with everything entered for its symbol (BUG-1016)", async () => {
    const getItem = vi.mocked(globalThis.localStorage.getItem);
    const { INITIAL_TRADE_STATE } = await import("./trade.svelte");
    vi.resetModules();
    const draft = {
      ...INITIAL_TRADE_STATE,
      symbol: "SOLUSDT",
      entryPrice: "62.5",
      useAtrSl: false,
      stopLossPrice: "61",
      atrValue: "0.5",
      targets: [{ price: "63", percent: "100", isLocked: false }],
      isPositionSizeLocked: true,
      lockedPositionSize: "10",
    };
    getItem.mockImplementation((key: string) =>
      key === "cachy_trade_store" ? JSON.stringify(draft) : null,
    );
    try {
      const { trade } = await freshStore();

      expect(trade.symbol).toBe("SOLUSDT");
      expect(trade.entryPrice).toBe("62.5");
      expect(trade.stopLossPrice).toBe("61");
      expect(trade.atrValue).toBe("0.5");
      expect(trade.targets.map((t) => t.price)).toEqual(["63"]);
      expect(trade.isPositionSizeLocked).toBe(true);
      expect(trade.lockedPositionSize?.toString()).toBe("10");
      expect(trade.clearedInputs).toEqual([]);

      // The same symbol keeps them, the next one does not.
      trade.symbol = "solusdt";
      expect(trade.entryPrice).toBe("62.5");
      trade.symbol = "BTCUSDT";
      expect(trade.entryPrice).toBeNull();
    } finally {
      getItem.mockReset();
    }
  });

  it("clears the values of a draft that was saved without its symbol (BUG-1016)", async () => {
    const getItem = vi.mocked(globalThis.localStorage.getItem);
    const { INITIAL_TRADE_STATE } = await import("./trade.svelte");
    vi.resetModules();
    getItem.mockImplementation((key: string) =>
      key === "cachy_trade_store"
        ? JSON.stringify({ ...INITIAL_TRADE_STATE, symbol: "", entryPrice: "62.5" })
        : null,
    );
    try {
      const { trade } = await freshStore();
      expect(trade.entryPrice).toBe("62.5");

      trade.symbol = "BTCUSDT";

      expect(trade.entryPrice).toBeNull();
    } finally {
      getItem.mockReset();
    }
  });
});
