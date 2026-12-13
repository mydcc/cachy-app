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
 * FEAT-0022 -- the settings index and the Visuals sub-tabs must agree.
 *
 * Same contract as the Chart tab: per sub-tab, the marked blocks and the index
 * entries are the same set, each block shows its indexed label, and no marker
 * sits on a control (focus lands on the block, so Enter cannot flip a toggle).
 * Background is indexed at its type selector only: each scene control below it
 * exists for exactly one background type, so the selector is the one block a
 * hit can always reveal.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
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

import VisualsTab from "./VisualsTab.svelte";
import { SETTINGS_INDEX } from "../../../lib/settings/settingsIndex";
import { settingsState } from "../../../stores/settings.svelte";
import { uiState } from "../../../stores/ui.svelte";
import type { BackgroundType } from "../../../stores/settings/settingsTypes";

const indexed = SETTINGS_INDEX.filter((entry) => entry.tab === "visuals");
const SUB_TABS = [...new Set(indexed.map((entry) => entry.subTab!))];

let host: HTMLElement | undefined;
let component: ReturnType<typeof mount> | undefined;

function render(subTab: string): HTMLElement {
  uiState.settingsVisualsSubTab = subTab;
  host = document.createElement("div");
  document.body.appendChild(host);
  component = mount(VisualsTab, { target: host });
  flushSync();
  return host;
}

afterEach(() => {
  if (component) unmount(component);
  host?.remove();
  // The background test walks every scene type; leave the default behind.
  settingsState.backgroundType = "none";
});

describe("Visuals tab and settings index", () => {
  it("indexes exactly the intended sub-tabs", () => {
    // Pinned, not derived: a guard that reads its groups from the index stays
    // green when a whole sub-tab drops out of both sides at once.
    expect(indexed.length).toBeGreaterThan(0);
    expect(new Set(SUB_TABS)).toEqual(
      new Set(["appearance", "layout", "background", "duck"]),
    );
  });

  it.each(SUB_TABS)("sub-tab %s: marked blocks and index entries are the same set", (subTab) => {
    const onPage = [...render(subTab).querySelectorAll("[data-setting-id]")]
      .map((el) => el.getAttribute("data-setting-id")!)
      .sort();
    const expected = indexed.filter((e) => e.subTab === subTab).map((e) => e.id).sort();
    expect(expected.length).toBeGreaterThan(0);
    expect(onPage).toEqual(expected);
  });

  it.each(SUB_TABS)("sub-tab %s: blocks show their label and are not controls", (subTab) => {
    const root = render(subTab);
    // `label[for]` is a control caption, not a block: toggle cards are bare
    // labels, so this catches a marker that slipped from a field onto its label.
    const controls =
      'button, input, select, textarea, label[for], [role="button"], [role="switch"], [role="checkbox"]';
    for (const entry of indexed.filter((e) => e.subTab === subTab)) {
      const block = root.querySelector(`[data-setting-id="${entry.id}"]`)!;
      // Leading text, not "somewhere inside": a block also contains help text,
      // so `toContain` would accept a description as the setting's label.
      expect(block.textContent?.trim().startsWith(lookup(en, entry.labelKey)!), entry.id).toBe(
        true,
      );
      expect(block.matches(controls), entry.id).toBe(false);
    }
  });

  it("background anchors only the type selector, for every scene type", () => {
    const root = render("background");
    // The scene controls below the selector exist only for their own type, so
    // the selector must stay the single anchor: a hit can never point at a
    // block the current type does not render.
    for (const type of [
      "none",
      "image",
      "video",
      "animation",
      "threejs",
      "tradeflow",
    ] as BackgroundType[]) {
      settingsState.backgroundType = type;
      flushSync();
      const ids = [...root.querySelectorAll("[data-setting-id]")].map((el) =>
        el.getAttribute("data-setting-id"),
      );
      expect(ids, type).toEqual(["visuals.background.type"]);
    }
  });

  it("the density block is marked at the field, not at its caption", () => {
    const block = render("layout").querySelector('[data-setting-id="visuals.layout.density"]')!;
    // The marker must cover the control it names; on the caption the highlight
    // and focus would sit on a label instead of the setting.
    expect(block.querySelector("select#density-mode"), "density").not.toBeNull();
  });

  it("a pill click switches the mounted sub-tab", () => {
    const root = render("appearance");
    const layout = [...root.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) =>
      b.textContent?.includes(lookup(en, "settings.visuals.subtabs.layout")!),
    )!;
    expect(layout).toBeTruthy();
    layout.click();
    flushSync();
    expect(uiState.settingsVisualsSubTab).toBe("layout");
    expect(root.querySelector('[data-setting-id="visuals.layout.density"]')).not.toBeNull();
  });

  it("every entry resolves in both languages", () => {
    for (const entry of indexed) {
      expect(lookup(en, entry.labelKey), `en ${entry.labelKey}`).toBeTruthy();
      expect(lookup(de, entry.labelKey), `de ${entry.labelKey}`).toBeTruthy();
    }
  });
});
