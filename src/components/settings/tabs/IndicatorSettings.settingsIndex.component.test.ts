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
 * FEAT-0022 -- the settings index and the indicator panel must agree, per
 * category pill: same set of ids, each block shows its label, and no marker on
 * a control.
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

// The alert action drags the alert services in for no assertion here.
vi.mock("./IndicatorAlertAction.svelte", async () => ({
  default: (await import("../../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));

import IndicatorSettings from "./IndicatorSettings.svelte";
import { SETTINGS_INDEX } from "../../../lib/settings/settingsIndex";
import { expectEveryControlIndexed } from "../../../tests/helpers/settingsCompleteness";
import { uiState } from "../../../stores/ui.svelte";

const indexed = SETTINGS_INDEX.filter((entry) => entry.tab === "chart" && entry.subTab);
const CATEGORIES = [...new Set(indexed.map((entry) => entry.subTab!))];

let host: HTMLElement;
let component: ReturnType<typeof mount>;

function render(category: string): HTMLElement {
  uiState.settingsIndicatorCategory = category;
  host = document.createElement("div");
  document.body.appendChild(host);
  component = mount(IndicatorSettings, { target: host });
  flushSync();
  return host;
}

afterEach(() => {
  unmount(component);
  host.remove();
});

describe("Indicator panel and settings index", () => {
  it.each(CATEGORIES)("category %s: every control sits inside an indexed block", (category) => {
    expectEveryControlIndexed(render(category), `indicators/${category}`, [
      { selector: '[role="tablist"]', reason: "category navigation, not a setting" },
    ]);
  });

  it("covers every category pill", () => {
    const root = render("general");
    expect(root.querySelectorAll('[role="tab"]').length).toBe(CATEGORIES.length);
  });

  it.each(CATEGORIES)("category %s: marked blocks and index entries are the same set", (category) => {
    const onPage = [...render(category).querySelectorAll("[data-setting-id]")]
      .map((el) => el.getAttribute("data-setting-id")!)
      .sort();
    const expected = indexed.filter((e) => e.subTab === category).map((e) => e.id).sort();
    expect(expected.length).toBeGreaterThan(0);
    expect(onPage).toEqual(expected);
  });

  it.each(CATEGORIES)("category %s: blocks show their label and are not controls", (category) => {
    const root = render(category);
    const controls = 'button, input, select, textarea, [role="button"], [role="switch"], [role="checkbox"]';
    for (const entry of indexed.filter((e) => e.subTab === category)) {
      const block = root.querySelector(`[data-setting-id="${entry.id}"]`)!;
      expect(block.textContent, entry.id).toContain(lookup(en, entry.labelKey)!);
      expect(block.matches(controls), entry.id).toBe(false);
    }
  });

  it("a pill click switches the category of the mounted panel and keeps the pill in view", () => {
    const root = render("general");
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      const trend = [...root.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) =>
        b.textContent?.includes(lookup(en, "settings.technicals.tabs.trend")!),
      )!;
      expect(trend).toBeTruthy();
      trend.click();
      flushSync();
      // The mounted case: a plain read instead of `$derived`, or a no-op
      // handler, leaves the panel on the old category.
      expect(uiState.settingsIndicatorCategory).toBe("trend");
      expect(root.querySelector('[data-setting-id="indicator.macd"]')).not.toBeNull();
      expect(scrolled).toContain(trend);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("every entry resolves in both languages", () => {
    for (const entry of indexed) {
      expect(lookup(en, entry.labelKey), `en ${entry.labelKey}`).toBeTruthy();
      expect(lookup(de, entry.labelKey), `de ${entry.labelKey}`).toBeTruthy();
    }
  });
});
