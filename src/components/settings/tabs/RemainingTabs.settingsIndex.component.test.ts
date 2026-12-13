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
 * FEAT-0022 -- the settings index and the AI, Connections, System and Cloud
 * tabs must agree: per view, the marked blocks and the index entries are the
 * same set, each block shows its indexed label, and no marker sits on a
 * control. That matters most here: these tabs hold API keys, consent switches,
 * a restore and a factory reset.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount, type Component } from "svelte";
import en from "../../../locales/locales/en.json";
import de from "../../../locales/locales/de.json";

function lookup(dict: unknown, key: string): string | undefined {
  const value = key
    .split(".")
    .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], dict);
  return typeof value === "string" ? value : undefined;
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

import AiTab from "./AiTab.svelte";
import ConnectionsTab from "./ConnectionsTab.svelte";
import SystemTab from "./SystemTab.svelte";
import CloudTab from "./CloudTab.svelte";
import { SETTINGS_INDEX } from "../../../lib/settings/settingsIndex";
import { revealSetting } from "../../../lib/settings/revealSetting";
import { settingsState } from "../../../stores/settings.svelte";
import { uiState } from "../../../stores/ui.svelte";
import {
  expectEveryControlIndexed,
  type ControlException,
} from "../../../tests/helpers/settingsCompleteness";

const TABS: Record<string, Component> = {
  ai: AiTab,
  connections: ConnectionsTab,
  system: SystemTab,
  cloud: CloudTab,
};

const indexed = SETTINGS_INDEX.filter((entry) => entry.tab in TABS);
const VIEWS: [string, string][] = [
  ["ai", "intelligence"],
  ["ai", "behavior"],
  ["ai", "agents"],
  ["connections", "exchanges"],
  ["connections", "data"],
  ["connections", "rss"],
  ["system", "performance"],
  ["system", "data"],
  ["system", "maintenance"],
  ["system", "controls"],
  ["cloud", ""],
];

/**
 * Controls that act on settings or hold credentials instead of being a
 * setting, and blocks the feature deliberately leaves unindexed. One list per
 * test file; keep each selector narrow enough that it names one control or one
 * documented block.
 */
const CONTROL_EXCEPTIONS: ControlException[] = [
  { selector: '[role="tab"]', reason: "sub-tab navigation, not a setting" },
  // The provider manager is out of FEAT-0022's scope (see the item). The
  // provider switcher block is indexed; this section adds no anchor.
  { selector: "#ai-provider-manager", reason: "provider manager, out of scope per FEAT-0022" },
  // The access-token card renders on both Connections sub-tabs; it is indexed
  // once (exchanges), so the data-tab copy is the same field, not a second one.
  { selector: "#app-access-token-data", reason: "same field as the indexed exchanges card" },
  { selector: "#connections-token-visibility-data", reason: "visibility toggle of that same field" },
  { selector: "#connections-token-create-data", reason: "creates the token for that same field" },
  // The cloud panel only exists while the opt-in is on. The opt-in is the
  // single anchor (FEAT-0022 decision), so its fields are covered there.
  { selector: "#cloud-host-input", reason: "renders only while the cloud opt-in is on" },
  { selector: "#cloud-db-input", reason: "renders only while the cloud opt-in is on" },
  { selector: "#cloud-token-input", reason: "renders only while the cloud opt-in is on" },
  { selector: "#cloud-connect", reason: "connects the opt-in; an action, not a setting" },
  { selector: "#cloud-erase", reason: "erasure action on the opt-in, not a setting" },
  { selector: "#cloud-message-input", reason: "chat composer of the opt-in, not a setting" },
  { selector: "#cloud-send", reason: "chat send action of the opt-in, not a setting" },
  // Diagnostics, not a setting: the debug switch is the indexed setting.
  { selector: "#engine-debug-panel", reason: "diagnostic panel behind the debug switch" },
];

let host: HTMLElement | undefined;
let component: ReturnType<typeof mount> | undefined;

function render(tab: string, subTab: string): HTMLElement {
  if (tab === "ai") uiState.settingsAiSubTab = subTab;
  if (tab === "connections") uiState.settingsConnectionsSubTab = subTab;
  if (tab === "system") uiState.settingsSystemSubTab = subTab;
  host = document.createElement("div");
  document.body.appendChild(host);
  component = mount(TABS[tab], { target: host });
  flushSync();
  return host;
}

const idsOf = (root: HTMLElement) =>
  [...root.querySelectorAll("[data-setting-id]")]
    .map((el) => el.getAttribute("data-setting-id")!)
    .sort();

const expectedIds = (tab: string, subTab: string) =>
  indexed
    .filter((e) => e.tab === tab && (e.subTab ?? "") === subTab)
    .map((e) => e.id)
    .sort();

let before: {
  activeProviderId: string;
  debugMode: boolean;
  hotkeyMode: typeof settingsState.hotkeyMode;
  cloudEnabled: boolean;
  aiSubTab: typeof uiState.settingsAiSubTab;
  connectionsSubTab: typeof uiState.settingsConnectionsSubTab;
  systemSubTab: typeof uiState.settingsSystemSubTab;
};

beforeEach(() => {
  before = {
    activeProviderId: settingsState.activeProviderId,
    debugMode: settingsState.debugMode,
    hotkeyMode: settingsState.hotkeyMode,
    cloudEnabled: settingsState.cloudEnabled,
    aiSubTab: uiState.settingsAiSubTab,
    connectionsSubTab: uiState.settingsConnectionsSubTab,
    systemSubTab: uiState.settingsSystemSubTab,
  };
});

afterEach(() => {
  if (component) unmount(component);
  component = undefined;
  host?.remove();
  Object.assign(settingsState, before);
  uiState.settingsAiSubTab = before.aiSubTab;
  uiState.settingsConnectionsSubTab = before.connectionsSubTab;
  uiState.settingsSystemSubTab = before.systemSubTab;
});

describe("AI, Connections, System and Cloud tabs and settings index", () => {
  it.each(VIEWS)("%s/%s: every control sits inside an indexed block", (tab, subTab) => {
    expectEveryControlIndexed(render(tab, subTab), `${tab}/${subTab || "(single)"}`, CONTROL_EXCEPTIONS);
  });

  it("every entry of these tabs belongs to a tested view", () => {
    // Pinned views, not derived: an entry filed under a sub-tab that does not
    // exist, or a view that loses all its entries, must both fail.
    const tested = VIEWS.flatMap(([tab, subTab]) => expectedIds(tab, subTab));
    expect(tested.sort()).toEqual(indexed.map((e) => e.id).sort());
    for (const [tab, subTab] of VIEWS) {
      expect(expectedIds(tab, subTab).length, `${tab}/${subTab}`).toBeGreaterThan(0);
    }
  });

  it("renders every sub-tab it tests", () => {
    for (const tab of ["ai", "connections", "system"]) {
      const subTab = VIEWS.find(([name]) => name === tab)![1];
      const root = render(tab, subTab);
      const rendered = root.querySelectorAll('[role="tab"]').length;
      const tested = VIEWS.filter(([name]) => name === tab).length;
      // The dashboard sub-tab has entries none (it only displays measurements)
      // and is checked for unanchored controls by its own test below.
      const displayOnly = tab === "system" ? 1 : 0;
      expect(rendered, tab).toBe(tested + displayOnly);
      unmount(component!);
      component = undefined;
      host?.remove();
      host = undefined;
    }
    // Cloud has no sub-tabs.
    const cloud = render("cloud", "");
    expect(cloud.querySelectorAll('[role="tab"]').length).toBe(0);
  });

  it("the display-only dashboard view has no unanchored control", () => {
    const root = render("system", "dashboard");
    expectEveryControlIndexed(root, "system/dashboard", CONTROL_EXCEPTIONS);
  });

  it.each(VIEWS)("%s/%s: marked blocks and index entries are the same set", (tab, subTab) => {
    expect(idsOf(render(tab, subTab))).toEqual(expectedIds(tab, subTab));
  });

  it.each(VIEWS)("%s/%s: blocks show their label and are containers", (tab, subTab) => {
    const root = render(tab, subTab);
    // Focus goes to the marked block itself, so the block must be an element
    // that Enter and Space cannot activate. `label` and `details` qualify
    // (their controls are activated by their own focus, not the container's),
    // which is why this is a whitelist rather than a control blacklist.
    const containers = new Set(["DIV", "SECTION", "LABEL", "DETAILS"]);
    for (const entry of indexed.filter((e) => e.tab === tab && (e.subTab ?? "") === subTab)) {
      const block = root.querySelector(`[data-setting-id="${entry.id}"]`)!;
      expect(block.textContent?.trim().startsWith(lookup(en, entry.labelKey)!), entry.id).toBe(true);
      expect(containers.has(block.tagName), `${entry.id} is a ${block.tagName}`).toBe(true);
    }
  });

  it.each([
    ["cloud", "", "cloud.enable", () => settingsState.cloudEnabled],
    ["ai", "behavior", "ai.behavior.shareTradeContext", () => settingsState.aiShareTradeContext],
    ["system", "performance", "system.performance.englishTerms", () => settingsState.forceEnglishTechnicalTerms],
  ] as const)(
    "revealing %s/%s and pressing Enter or Space changes nothing",
    async (tab, subTab, id, read) => {
      render(tab, subTab);
      const value = read();
      const ok = await revealSetting(id, { select: () => {}, warn: vi.fn() });
      expect(ok).toBe(true);

      const active = document.activeElement as HTMLElement;
      expect(active.getAttribute("data-setting-id")).toBe(id);
      for (const key of ["Enter", " "]) {
        active.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        active.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
      }
      expect(read()).toBe(value);
    },
  );

  it("a custom AI provider adds no anchor of its own", () => {
    const root = render("ai", "intelligence");
    settingsState.activeProviderId = "user-test";
    flushSync();
    // The provider manager replaced the built-in card.
    expect(root.textContent).toContain(lookup(en, "settings.ai.customProviders.empty"));
    expect(idsOf(root)).toEqual(expectedIds("ai", "intelligence"));
    expectEveryControlIndexed(root, "ai/intelligence/custom-provider", CONTROL_EXCEPTIONS);
  });

  it("debug mode adds no anchor on the performance view", () => {
    const root = render("system", "performance");
    settingsState.debugMode = true;
    flushSync();
    expect(root.textContent).toContain(lookup(en, "settings.system.debug.panelTitle"));
    expect(idsOf(root)).toEqual(expectedIds("system", "performance"));
    expectEveryControlIndexed(root, "system/performance/debug", CONTROL_EXCEPTIONS);
  });

  it("the custom hotkey mode adds no anchor", () => {
    settingsState.hotkeyMode = "mode2";
    const root = render("system", "controls");
    expect(root.textContent).toContain(lookup(en, "settings.hotkeys.activePreset"));
    settingsState.hotkeyMode = "custom";
    flushSync();
    expect(root.textContent).not.toContain(lookup(en, "settings.hotkeys.activePreset"));
    expect(idsOf(root)).toEqual(expectedIds("system", "controls"));
    expectEveryControlIndexed(root, "system/controls/custom-hotkeys", CONTROL_EXCEPTIONS);
  });

  it("the cloud tab anchors only the opt-in, on and off", () => {
    settingsState.cloudEnabled = false;
    const root = render("cloud", "");
    expect(idsOf(root)).toEqual(["cloud.enable"]);
    settingsState.cloudEnabled = true;
    flushSync();
    expect(root.textContent).toContain(lookup(en, "cloud.hostLabel"));
    expect(idsOf(root)).toEqual(["cloud.enable"]);
    expectEveryControlIndexed(root, "cloud/enabled", CONTROL_EXCEPTIONS);
  });

  it("every entry resolves in both languages", () => {
    for (const entry of indexed) {
      expect(lookup(en, entry.labelKey), `en ${entry.labelKey}`).toBeTruthy();
      expect(lookup(de, entry.labelKey), `de ${entry.labelKey}`).toBeTruthy();
    }
  });

  it("every keyword list resolves in both languages and carries no empty term", () => {
    const withKeywords = indexed.filter((entry) => entry.keywordsKey);
    expect(withKeywords.length, "keyword lists exist").toBeGreaterThan(0);
    for (const entry of withKeywords) {
      for (const [name, dict] of [
        ["en", en],
        ["de", de],
      ] as const) {
        const list = lookup(dict, entry.keywordsKey!);
        expect(list, `${name} ${entry.keywordsKey}`).toBeTruthy();
        for (const term of list!.split(",")) {
          expect(term.trim(), `${name} ${entry.keywordsKey}`).not.toBe("");
        }
      }
    }
  });
});
