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
 * FEAT-0022 -- the settings index and the Trading tab must agree.
 *
 * The index is what the search can find; `data-setting-id` is where it lands.
 * A setting in one but not the other is either unfindable or a result that goes
 * nowhere, so both directions are checked per sub-tab, and the marked block
 * must really show the indexed label (a wrong anchor would otherwise pass).
 *
 * Risk, Paper and Audit are money-path sub-tabs: their components are mounted
 * for real, not mocked, because the marker check is exactly what must hold
 * there too.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import en from "../../../locales/locales/en.json";
import de from "../../../locales/locales/de.json";

const ui = vi.hoisted(() => ({ settingsTradingSubTab: "market" }));

function lookup(dict: unknown, key: string): string | undefined {
  const value = key
    .split(".")
    .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], dict);
  return typeof value === "string" ? value : undefined;
}

/**
 * What a block says itself, not what its child blocks say. Without this, an
 * entry anchored on an ancestor of its own element would still "show its
 * label", because `textContent` includes the descendants.
 */
function ownText(block: Element): string {
  const copy = block.cloneNode(true) as Element;
  copy.querySelectorAll("[data-setting-id]").forEach((child) => child.remove());
  return copy.textContent ?? "";
}

vi.mock("../../../locales/i18n", async () => {
  const { readable } = await import("svelte/store");
  const english = (await import("../../../locales/locales/en.json")).default;
  const translate = (key: string) => {
    let value: unknown = english;
    for (const part of key.split(".")) {
      value = (value as Record<string, unknown>)?.[part];
    }
    return typeof value === "string" ? value : key;
  };
  return { _: readable(translate), locale: readable("en") };
});

vi.mock("../../../stores/ui.svelte", () => ({ uiState: ui }));

import TradingTab from "./TradingTab.svelte";
import { SETTINGS_INDEX } from "../../../lib/settings/settingsIndex";
import { revealSetting } from "../../../lib/settings/revealSetting";
import { settingsState } from "../../../stores/settings.svelte";
import { riskState } from "../../../stores/riskLimits.svelte";
import {
  expectEveryControlIndexed,
  type ControlException,
} from "../../../tests/helpers/settingsCompleteness";

const indexed = SETTINGS_INDEX.filter((entry) => entry.tab === "trading");
// Driven by the index: a sub-tab that gains entries is rendered and compared
// without anyone remembering to extend a list here.
const SUB_TABS = [...new Set(indexed.map((entry) => entry.subTab!))];

/**
 * Controls that are not settings. Each entry names one control and says what
 * it does instead; the test fails for anything not listed here and not inside a
 * marked block.
 */
const CONTROL_EXCEPTIONS: ControlException[] = [
  { selector: '[role="tablist"]', reason: "sub-tab navigation, not a setting" },
  { selector: "#trading-manage-performance", reason: "navigates to System → Performance" },
  { selector: "#risk-engage-kill-switch", reason: "the kill-switch action itself; the section is indexed" },
  { selector: "#risk-release-kill-switch", reason: "the kill-switch release action" },
  { selector: "#risk-close-all-positions", reason: "closes every position; the close-all section is indexed" },
  { selector: "#risk-reset-limits", reason: "clears every limit at once; the limits section is indexed" },
  { selector: "#paper-switch-mode", reason: "switches paper/live; the mode setting is indexed" },
  { selector: "#paper-reset-book", reason: "resets the paper book, an action on the panel" },
];

let host: HTMLElement | null = null;
let component: ReturnType<typeof mount> | null = null;

function renderSubTab(subTab: string): HTMLElement {
  ui.settingsTradingSubTab = subTab;
  host = document.createElement("div");
  document.body.appendChild(host);
  component = mount(TradingTab, { target: host });
  flushSync();
  return host;
}

afterEach(() => {
  if (component) unmount(component);
  component = null;
  host?.remove();
  host = null;
});

describe("Trading tab and settings index", () => {
  it.each(SUB_TABS)("sub-tab %s: marked blocks and index entries are the same set", (subTab) => {
    const root = renderSubTab(subTab);
    const onPage = [...root.querySelectorAll("[data-setting-id]")]
      .map((el) => el.getAttribute("data-setting-id")!)
      .sort();
    const expected = indexed
      .filter((entry) => entry.subTab === subTab)
      .map((entry) => entry.id)
      .sort();
    expect(expected.length).toBeGreaterThan(0);
    expect(onPage).toEqual(expected);
  });

  it.each(SUB_TABS)("sub-tab %s: each marked block shows its indexed label", (subTab) => {
    const root = renderSubTab(subTab);
    for (const entry of indexed.filter((e) => e.subTab === subTab)) {
      const block = root.querySelector(`[data-setting-id="${entry.id}"]`);
      const label = lookup(en, entry.labelKey)!;
      expect(ownText(block!), entry.id).toContain(label);
    }
  });

  it.each(SUB_TABS)("sub-tab %s: every control sits inside an indexed block", (subTab) => {
    expectEveryControlIndexed(renderSubTab(subTab), `trading/${subTab}`, CONTROL_EXCEPTIONS);
  });

  it("the fee-rates block is indexed by its heading, not by one of its fields", () => {
    const root = renderSubTab("market");
    const entry = indexed.find((e) => e.id === "trading.feeRates")!;
    const heading = root.querySelector('[data-setting-id="trading.feeRates"] label');
    // The visible heading carries the venue ("Fee Rates — Bitunix"); the index
    // label is the same text without the placeholder.
    expect(heading?.textContent?.startsWith(lookup(en, entry.labelKey)!)).toBe(true);
  });

  it("marks no control itself, so a marker can never receive focus on a control", () => {
    const controls =
      'button, input, select, textarea, a[href], summary, [role="button"], [role="switch"], [role="checkbox"]';
    for (const subTab of SUB_TABS) {
      const root = renderSubTab(subTab);
      const marked = [...root.querySelectorAll("[data-setting-id]")];
      expect(marked.length).toBeGreaterThan(0);
      for (const el of marked) expect(el.matches(controls), el.getAttribute("data-setting-id")!).toBe(false);
      unmount(component!);
      component = null;
      host?.remove();
      host = null;
    }
  });

  it.each([
    ["trading.confirmDelete", "market"],
    ["trading.autoTrading", "market"],
    ["trading.risk.maxLeverage", "risk"],
    ["trading.risk.killSwitch.blockAdds", "risk"],
  ])(
    "revealing %s focuses the setting's block and leaves the setting untouched",
    async (id, subTab) => {
      const root = renderSubTab(subTab);
      const before = {
        confirmTradeDeletion: settingsState.confirmTradeDeletion,
        autoTrading: settingsState.autoTrading,
        maxLeverage: riskState.limits.maxLeverage,
        blockAdds: riskState.killSwitchConfig.blockAdds,
      };
      // A store property that does not exist would compare undefined with
      // undefined below and the assertion could never fail.
      for (const [name, value] of Object.entries(before)) {
        expect(value, name).not.toBeUndefined();
      }
      const ok = await revealSetting(id, { select: () => {}, warn: vi.fn() });
      expect(ok).toBe(true);

      const active = document.activeElement as HTMLElement;
      expect(active).toBe(root.querySelector(`[data-setting-id="${id}"]`));
      expect(active.matches('input, button, [role="switch"]')).toBe(false);

      for (const key of ["Enter", " "]) {
        active.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        active.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
      }
      expect(settingsState.confirmTradeDeletion).toBe(before.confirmTradeDeletion);
      expect(settingsState.autoTrading).toBe(before.autoTrading);
      expect(riskState.limits.maxLeverage).toBe(before.maxLeverage);
      expect(riskState.killSwitchConfig.blockAdds).toBe(before.blockAdds);
    },
  );

  it("every indexed setting is findable by its label in both languages", () => {
    for (const entry of SETTINGS_INDEX) {
      expect(lookup(en, entry.labelKey), `en ${entry.labelKey}`).toBeTruthy();
      expect(lookup(de, entry.labelKey), `de ${entry.labelKey}`).toBeTruthy();
      // The result list prints the tab name under each hit.
      expect(lookup(en, `settings.tabs.${entry.tab}`), `en tab ${entry.tab}`).toBeTruthy();
      expect(lookup(de, `settings.tabs.${entry.tab}`), `de tab ${entry.tab}`).toBeTruthy();
    }
  });

  it("index ids are unique", () => {
    const ids = SETTINGS_INDEX.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
