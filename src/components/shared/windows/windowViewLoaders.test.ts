// @vitest-environment node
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

import { afterEach, describe, expect, it, vi } from "vitest";

const handleLazyLoadFailureMock = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/staleDeploymentRecovery", () => ({
  handleLazyLoadFailure: handleLazyLoadFailureMock,
}));

const FakeDefaultView = vi.hoisted(() => (() => null) as unknown);
vi.mock("../AcademyContent.svelte", () => ({ default: FakeDefaultView }));
vi.mock("./AssistantView.svelte", () => ({ default: FakeDefaultView }));
vi.mock("./ChannelView.svelte", () => ({ default: FakeDefaultView }));
vi.mock("./CandleChartView.svelte", () => ({ default: FakeDefaultView }));
vi.mock("../../alerts/controlcenter/ControlCenterView.svelte", () => ({
  default: FakeDefaultView,
}));
vi.mock("./DialogView.svelte", () => ({ default: FakeDefaultView }));
vi.mock("./IframeView.svelte", () => ({ default: FakeDefaultView }));
vi.mock("./MarkdownView.svelte", () => ({ default: FakeDefaultView }));
vi.mock("./SymbolPickerView.svelte", () => ({ default: FakeDefaultView }));

import {
  getCachedWindowView,
  loadWindowView,
  resetWindowViewLoadersForTests,
  type WindowViewComponent,
} from "./windowViewLoaders";

const FakeView = (() => null) as unknown as WindowViewComponent;

describe("windowViewLoaders", () => {
  afterEach(() => {
    vi.clearAllMocks();
    resetWindowViewLoadersForTests();
  });

  it("returns null when no loader is registered for a windowType", async () => {
    resetWindowViewLoadersForTests({});
    expect(getCachedWindowView("journal")).toBeNull();
    await expect(loadWindowView("journal")).resolves.toBeNull();
  });

  it("serves the eager views before any load, and keeps them on overrides", () => {
    // The dialog must be renderable on the first frame (it is a confirmation
    // the caller already awaited), so it is cached at module load rather than
    // fetched. A reset with an override map must not undo that.
    resetWindowViewLoadersForTests({ academy: () => Promise.resolve({ default: FakeView }) });
    expect(getCachedWindowView("dialog")).toBe(FakeDefaultView);
  });

  it("deduplicates concurrent loads and caches the resolved component", async () => {
    let resolveLoad!: (mod: { default: WindowViewComponent }) => void;
    const loader = vi.fn(
      () =>
        new Promise<{ default: WindowViewComponent }>((resolve) => {
          resolveLoad = resolve;
        }),
    );
    resetWindowViewLoadersForTests({ academy: loader });

    const first = loadWindowView("academy");
    const second = loadWindowView("academy");
    expect(loader).toHaveBeenCalledTimes(1);

    resolveLoad({ default: FakeView });
    await expect(first).resolves.toBe(FakeView);
    await expect(second).resolves.toBe(FakeView);
    expect(getCachedWindowView("academy")).toBe(FakeView);

    await expect(loadWindowView("academy")).resolves.toBe(FakeView);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("delegates load failures to handleLazyLoadFailure and allows retry", async () => {
    const err = new Error("chunk failed");
    const loader = vi
      .fn<() => Promise<{ default: WindowViewComponent }>>()
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce({ default: FakeView });
    resetWindowViewLoadersForTests({ chart: loader });

    await expect(loadWindowView("chart")).resolves.toBeNull();
    expect(handleLazyLoadFailureMock).toHaveBeenCalledWith(
      "WindowView:chart",
      err,
    );
    expect(getCachedWindowView("chart")).toBeNull();

    await expect(loadWindowView("chart")).resolves.toBe(FakeView);
    expect(getCachedWindowView("chart")).toBe(FakeView);
  });

  it("clears inflight state when concurrent callers await a rejecting load", async () => {
    const err = new Error("concurrent failure");
    const loader = vi
      .fn<() => Promise<{ default: WindowViewComponent }>>()
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce({ default: FakeView });
    resetWindowViewLoadersForTests({ controlcenter: loader });

    const [a, b] = await Promise.all([
      loadWindowView("controlcenter"),
      loadWindowView("controlcenter"),
    ]);
    expect(a).toBeNull();
    expect(b).toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);
    expect(handleLazyLoadFailureMock).toHaveBeenCalledTimes(1);

    await expect(loadWindowView("controlcenter")).resolves.toBe(FakeView);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("resolves every lazily registered windowType through DEFAULT_LOADERS", async () => {
    resetWindowViewLoadersForTests();
    for (const type of [
      "academy",
      "assistant",
      "channel",
      "chart",
      "controlcenter",
      "iframe",
      "symbolpicker",
      "guide",
      "changelog",
      "privacy",
      "whitepaper",
      "modal",
    ] as const) {
      await expect(loadWindowView(type)).resolves.toBe(FakeDefaultView);
      expect(getCachedWindowView(type)).toBe(FakeDefaultView);
    }
  });
});
