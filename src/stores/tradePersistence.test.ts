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
 * today the failure is a dev-only console line and production stays silent.
 *
 * The unit project runs with `browser = false`, which makes the store skip
 * persistence entirely; this file pins the browser flag to true so the real
 * save path runs.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../tests/helpers/app-environment", () => ({
  browser: true,
  dev: true,
  building: false,
}));

vi.mock("../locales/i18n", async () => {
  const { readable } = await import("svelte/store");
  return { _: readable((key: string) => key), locale: readable("en") };
});

import { tradeState } from "./trade.svelte";
import { toastService } from "../services/toastService.svelte";

/** Fire the store's own save, without waiting for a state effect to settle. */
function saveNow(): void {
  (tradeState as unknown as { save(): void }).save();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Trade draft persistence (BUG-0962)", () => {
  it("tells the trader once when the write fails, also in production", async () => {
    const error = vi.spyOn(toastService, "error").mockImplementation(() => {});
    const setItem = vi
      .spyOn(globalThis.localStorage, "setItem")
      .mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });

    saveNow();
    await new Promise((resolve) => setTimeout(resolve, 1100));

    expect(setItem, "the store attempted a save").toHaveBeenCalled();
    expect(error, "one message per session").toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain("tradeDraftSaveFailed");

    saveNow();
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(error, "no repeat on the next failed save").toHaveBeenCalledTimes(1);
  });

  it("stays quiet when the write succeeds", async () => {
    const error = vi.spyOn(toastService, "error").mockImplementation(() => {});
    const setItem = vi
      .spyOn(globalThis.localStorage, "setItem")
      .mockReturnValue(undefined);

    saveNow();
    await new Promise((resolve) => setTimeout(resolve, 1100));

    expect(setItem).toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});
