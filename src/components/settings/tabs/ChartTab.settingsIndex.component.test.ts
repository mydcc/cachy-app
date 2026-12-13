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

/**
 * FEAT-0022 -- the settings index and the Chart tab must agree.
 *
 * Same contract as the Trading tab: the marked blocks and the index entries
 * are the same set, each block shows its indexed label, and no marker sits on
 * a control (focus lands on the block, so Enter cannot flip a toggle).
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

// The indicator panel drags whole service graphs in for no assertion here.
vi.mock("./IndicatorSettings.svelte", async () => ({
  default: (await import("../../../tests/helpers/EmptySvelteComponent.svelte")).default,
}));

import ChartTab from "./ChartTab.svelte";
import { SETTINGS_INDEX } from "../../../lib/settings/settingsIndex";
import {
  expectEveryControlIndexed,
  type ControlException,
} from "../../../tests/helpers/settingsCompleteness";

// The indicator panel (entries with a category) has its own test.
const indexed = SETTINGS_INDEX.filter((entry) => entry.tab === "chart" && !entry.subTab);

const CONTROL_EXCEPTIONS: ControlException[] = [
  { selector: "#chart-reset-settings", reason: "resets every chart setting at once" },
];

let host: HTMLElement;
let component: ReturnType<typeof mount>;

function render(): HTMLElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  component = mount(ChartTab, { target: host });
  flushSync();
  return host;
}

afterEach(() => {
  unmount(component);
  host.remove();
});

describe("Chart tab and settings index", () => {
  it("every control sits inside an indexed block", () => {
    expectEveryControlIndexed(render(), "chart", CONTROL_EXCEPTIONS);
  });

  it("marked blocks and index entries are the same set", () => {
    const onPage = [...render().querySelectorAll("[data-setting-id]")]
      .map((el) => el.getAttribute("data-setting-id")!)
      .sort();
    expect(indexed.length).toBeGreaterThan(0);
    expect(onPage).toEqual(indexed.map((entry) => entry.id).sort());
  });

  it("each marked block shows its indexed label", () => {
    const root = render();
    for (const entry of indexed) {
      const block = root.querySelector(`[data-setting-id="${entry.id}"]`);
      expect(block?.textContent, entry.id).toContain(lookup(en, entry.labelKey)!);
    }
  });

  it("marks no control itself", () => {
    const controls = 'button, input, select, textarea, [role="button"], [role="switch"], [role="checkbox"]';
    const marked = [...render().querySelectorAll("[data-setting-id]")];
    expect(marked.length).toBeGreaterThan(0);
    for (const el of marked) expect(el.matches(controls), el.getAttribute("data-setting-id")!).toBe(false);
  });

  it("every entry resolves in both languages, with its tab name", () => {
    for (const entry of indexed) {
      for (const [name, dict] of [["en", en], ["de", de]] as const) {
        expect(lookup(dict, entry.labelKey), `${name} ${entry.labelKey}`).toBeTruthy();
        expect(lookup(dict, `settings.tabs.${entry.tab}`), `${name} tab`).toBeTruthy();
      }
    }
  });
});
