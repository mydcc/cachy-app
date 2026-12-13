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
 * Background is indexed at its type selector only: every block below it is
 * gated on the current background type (the URL field serves image and video),
 * so the selector is the one block a hit can always reveal.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import {
  expectEveryControlIndexed,
  type ControlException,
} from "../../../tests/helpers/settingsCompleteness";
import { settingsState } from "../../../stores/settings.svelte";
import { uiState } from "../../../stores/ui.svelte";
import type { BackgroundType } from "../../../stores/settings/settingsTypes";

const indexed = SETTINGS_INDEX.filter((entry) => entry.tab === "visuals");
const SUB_TABS = ["appearance", "layout", "background", "duck"];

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

type TradeFlowState = Pick<
  typeof settingsState.tradeFlowSettings,
  "flowMode" | "colorMode" | "enableAtmosphere"
>;

let backgroundTypeBefore: BackgroundType;
let tradeFlowBefore: TradeFlowState;
let windowRulesBefore: typeof settingsState.windowRules;

beforeEach(() => {
  backgroundTypeBefore = settingsState.backgroundType;
  windowRulesBefore = settingsState.windowRules;
  tradeFlowBefore = {
    flowMode: settingsState.tradeFlowSettings.flowMode,
    colorMode: settingsState.tradeFlowSettings.colorMode,
    enableAtmosphere: settingsState.tradeFlowSettings.enableAtmosphere,
  };
});

afterEach(() => {
  if (component) unmount(component);
  host?.remove();
  // The background test switches type and TradeFlow sub-modes; restore the
  // values it found rather than a hardcoded default.
  settingsState.backgroundType = backgroundTypeBefore;
  settingsState.windowRules = windowRulesBefore;
  Object.assign(settingsState.tradeFlowSettings, tradeFlowBefore);
});

describe("Visuals tab and settings index", () => {
  const EXCEPTIONS: ControlException[] = [
    { selector: '[role="tab"]', reason: "sub-tab navigation, not a setting" },
    // The background panel's type-gated blocks are not indexed as settings of
    // their own (FEAT-0022 decision); the type selector is their anchor.
    {
      selector: "#visuals-background-options",
      reason: "gated by the background type; the type selector is the anchor",
    },
  ];

  it.each(SUB_TABS)("sub-tab %s: every control sits inside an indexed block", (subTab) => {
    expectEveryControlIndexed(render(subTab), `visuals/${subTab}`, EXCEPTIONS);
  });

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

  it("background anchors only the type selector, in every state of the panel", () => {
    // One control per type proves the panel actually switched; `none` renders
    // none of them, which is the other half of the assertion.
    const sceneControl: Record<BackgroundType, string> = {
      none: "#bg-opacity",
      image: "#bg-url",
      video: "#bg-url",
      animation: "#anim-preset",
      threejs: "#galaxy-count",
      tradeflow: "#tf-width",
    };
    const idsOf = (root: HTMLElement) =>
      [...root.querySelectorAll("[data-setting-id]")].map((el) =>
        el.getAttribute("data-setting-id"),
      );

    const root = render("background");
    // Every block below the selector is gated on the current type, so the
    // selector must stay the single anchor: a hit can never point at a block
    // the current type does not render.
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
      expect(idsOf(root), type).toEqual(["visuals.background.type"]);
      expectEveryControlIndexed(root, `visuals/background/${type}`, EXCEPTIONS);
      expect(root.querySelector(sceneControl[type]) !== null, type).toBe(
        type !== "none",
      );
    }

    // The TradeFlow block gates further blocks on its own mode fields; none of
    // those may carry a marker either.
    settingsState.tradeFlowSettings.flowMode = "sonar";
    settingsState.tradeFlowSettings.colorMode = "custom";
    settingsState.tradeFlowSettings.enableAtmosphere = true;
    flushSync();
    expect(idsOf(root), "tradeflow sub-states").toEqual([
      "visuals.background.type",
    ]);
    expectEveryControlIndexed(root, "visuals/background/tradeflow-substates", EXCEPTIONS);

    settingsState.tradeFlowSettings.flowMode = "galaxy";
    flushSync();
    expect(idsOf(root), "tradeflow galaxy").toEqual([
      "visuals.background.type",
    ]);
  });

  it("the window-rules anchor covers a rendered rule card", () => {
    // The default state has no rule, so the card's controls are only reachable
    // through this state; the anchor must cover them, not just the heading.
    const rule = { windowType: "journal", enabled: true } as (typeof settingsState.windowRules)[number];
    settingsState.windowRules = [rule];
    const root = render("layout");
    expect(root.querySelector(".rule-card"), "rule card rendered").not.toBeNull();
    expectEveryControlIndexed(root, "visuals/layout/window-rule", EXCEPTIONS);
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
