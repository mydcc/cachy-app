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
import { settingsState } from "../../../stores/settings.svelte";
import { uiState } from "../../../stores/ui.svelte";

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
};

beforeEach(() => {
  before = {
    activeProviderId: settingsState.activeProviderId,
    debugMode: settingsState.debugMode,
    hotkeyMode: settingsState.hotkeyMode,
    cloudEnabled: settingsState.cloudEnabled,
  };
});

afterEach(() => {
  if (component) unmount(component);
  component = undefined;
  host?.remove();
  Object.assign(settingsState, before);
});

describe("AI, Connections, System and Cloud tabs and settings index", () => {
  it("every entry of these tabs belongs to a tested view", () => {
    // Pinned views, not derived: an entry filed under a sub-tab that does not
    // exist, or a view that loses all its entries, must both fail.
    const tested = VIEWS.flatMap(([tab, subTab]) => expectedIds(tab, subTab));
    expect(tested.sort()).toEqual(indexed.map((e) => e.id).sort());
    for (const [tab, subTab] of VIEWS) {
      expect(expectedIds(tab, subTab).length, `${tab}/${subTab}`).toBeGreaterThan(0);
    }
  });

  it.each(VIEWS)("%s/%s: marked blocks and index entries are the same set", (tab, subTab) => {
    expect(idsOf(render(tab, subTab))).toEqual(expectedIds(tab, subTab));
  });

  it.each(VIEWS)("%s/%s: blocks show their label and are not controls", (tab, subTab) => {
    const root = render(tab, subTab);
    const controls =
      'button, input, select, textarea, a, summary, label[for], [role="button"], [role="switch"], [role="checkbox"]';
    for (const entry of indexed.filter((e) => e.tab === tab && (e.subTab ?? "") === subTab)) {
      const block = root.querySelector(`[data-setting-id="${entry.id}"]`)!;
      expect(block.textContent?.trim().startsWith(lookup(en, entry.labelKey)!), entry.id).toBe(true);
      expect(block.matches(controls), entry.id).toBe(false);
    }
  });

  it("a custom AI provider adds no anchor of its own", () => {
    const root = render("ai", "intelligence");
    settingsState.activeProviderId = "user-test";
    flushSync();
    // The provider manager replaced the built-in card.
    expect(root.textContent).toContain(lookup(en, "settings.ai.customProviders.empty"));
    expect(idsOf(root)).toEqual(expectedIds("ai", "intelligence"));
  });

  it("debug mode adds no anchor on the performance view", () => {
    const root = render("system", "performance");
    settingsState.debugMode = true;
    flushSync();
    expect(root.textContent).toContain(lookup(en, "settings.system.debug.panelTitle"));
    expect(idsOf(root)).toEqual(expectedIds("system", "performance"));
  });

  it("the custom hotkey mode adds no anchor", () => {
    settingsState.hotkeyMode = "mode2";
    const root = render("system", "controls");
    expect(root.textContent).toContain(lookup(en, "settings.hotkeys.activePreset"));
    settingsState.hotkeyMode = "custom";
    flushSync();
    expect(root.textContent).not.toContain(lookup(en, "settings.hotkeys.activePreset"));
    expect(idsOf(root)).toEqual(expectedIds("system", "controls"));
  });

  it("the cloud tab anchors only the opt-in, on and off", () => {
    settingsState.cloudEnabled = false;
    const root = render("cloud", "");
    expect(idsOf(root)).toEqual(["cloud.enable"]);
    settingsState.cloudEnabled = true;
    flushSync();
    expect(root.textContent).toContain(lookup(en, "cloud.hostLabel"));
    expect(idsOf(root)).toEqual(["cloud.enable"]);
  });

  it("every entry resolves in both languages", () => {
    for (const entry of indexed) {
      expect(lookup(en, entry.labelKey), `en ${entry.labelKey}`).toBeTruthy();
      expect(lookup(de, entry.labelKey), `de ${entry.labelKey}`).toBeTruthy();
    }
  });
});
