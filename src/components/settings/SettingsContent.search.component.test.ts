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

/**
 * FEAT-0022 -- search -> tab switch -> highlighted setting, end to end.
 *
 * The parts are tested alone with injected fakes; this pins the wiring in
 * `SettingsContent` (onReveal -> revealSetting -> selectSettingsEntry) and the
 * one-tick assumption between "tab selected" and "element on the page".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, tick, unmount } from "svelte";

vi.mock("../../locales/i18n", async () => {
  const { readable } = await import("svelte/store");
  const english = (await import("../../locales/locales/en.json")).default;
  const translate = (key: string, options?: { values?: Record<string, string> }) => {
    let value: unknown = english;
    for (const part of key.split(".")) {
      value = (value as Record<string, unknown>)?.[part];
    }
    if (typeof value !== "string") return key;
    return value.replace(/\{(\w+)\}/g, (_m, name) => options?.values?.[name] ?? "");
  };
  return { _: readable(translate), locale: readable("en") };
});

// Tab bodies other than Trading carry no assertion here; the panels Trading
// embeds drag whole service graphs in.
vi.mock("./tabs/IndicatorAlertAction.svelte", async () => ({
  default: (await import("../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("./tabs/VisualsTab.svelte", async () => ({
  default: (await import("../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("./tabs/AiTab.svelte", async () => ({
  default: (await import("../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("./tabs/ConnectionsTab.svelte", async () => ({
  default: (await import("../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("./tabs/SystemTab.svelte", async () => ({
  default: (await import("../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("./tabs/CloudTab.svelte", async () => ({
  default: (await import("../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("./PaperTradingSettings.svelte", async () => ({
  default: (await import("../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
// RiskLimitsSettings stays real: the money-path panel is the one whose block
// must be found after a single tick, next to the ones mocked above.
vi.mock("./ConfirmationSettings.svelte", async () => ({
  default: (await import("../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("./NotificationSettings.svelte", async () => ({
  default: (await import("../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("./ExternalChannelSettings.svelte", async () => ({
  default: (await import("../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));
vi.mock("./OrderAuditSettings.svelte", async () => ({
  default: (await import("../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));

import SettingsContent from "./SettingsContent.svelte";
import { uiState } from "../../stores/ui.svelte";

let host: HTMLElement;
let component: ReturnType<typeof mount>;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(() => {
  unmount(component);
  host.remove();
});

describe("SettingsContent search", () => {
  it("opens the tab and sub-tab of a result and highlights its block", async () => {
    uiState.settingsTab = "system";
    uiState.settingsTradingSubTab = "market";
    component = mount(SettingsContent, { target: host });
    flushSync();
    expect(host.querySelector("[data-setting-id]")).toBeNull();

    const field = host.querySelector<HTMLInputElement>("input[type=search]")!;
    field.value = "history length";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    const option = host.querySelector<HTMLElement>('[role="option"]');
    expect(option?.dataset.resultId).toBe("trading.historyLength");

    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host.querySelector("[data-setting-highlight]")).not.toBeNull());

    expect(uiState.settingsTab).toBe("trading");
    expect(uiState.settingsTradingSubTab).toBe("chart");
    const marked = host.querySelector("[data-setting-highlight]")!;
    expect(marked.getAttribute("data-setting-id")).toBe("trading.historyLength");
    expect(document.activeElement).toBe(marked);
    await tick();
  });

  it("opens the indicator category inside the Chart tab", async () => {
    uiState.settingsTab = "trading";
    uiState.settingsIndicatorCategory = "general";
    component = mount(SettingsContent, { target: host });
    flushSync();

    const field = host.querySelector<HTMLInputElement>("input[type=search]")!;
    field.value = "macd";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host.querySelector("[data-setting-highlight]")).not.toBeNull());

    expect(uiState.settingsTab).toBe("chart");
    expect(uiState.settingsIndicatorCategory).toBe("trend");
    expect(host.querySelector("[data-setting-highlight]")!.getAttribute("data-setting-id")).toBe("indicator.macd");

    // A second reveal in the same window: the Chart tab is mounted now, so
    // the category has to change through the store, not only at mount time.
    field.value = "data precision";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() =>
      expect(
        host.querySelector("[data-setting-highlight]")?.getAttribute("data-setting-id"),
      ).toBe("indicator.precision"),
    );
    expect(uiState.settingsIndicatorCategory).toBe("general");
  });

  it("finds a block of the real Risk panel after the sub-tab switch", async () => {
    uiState.settingsTab = "system";
    uiState.settingsTradingSubTab = "market";
    component = mount(SettingsContent, { target: host });
    flushSync();
    expect(host.querySelector("[data-setting-id]")).toBeNull();

    const field = host.querySelector<HTMLInputElement>("input[type=search]")!;
    field.value = "max leverage";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host.querySelector("[data-setting-highlight]")).not.toBeNull());

    expect(uiState.settingsTab).toBe("trading");
    expect(uiState.settingsTradingSubTab).toBe("risk");
    const marked = host.querySelector("[data-setting-highlight]")!;
    expect(marked.getAttribute("data-setting-id")).toBe("trading.risk.maxLeverage");
    expect(document.activeElement).toBe(marked);
  });
});
