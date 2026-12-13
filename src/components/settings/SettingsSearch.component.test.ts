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
 * FEAT-0022 -- the settings search field.
 *
 * Pins what a trader sees and does: typing lists matching labels, the keyboard
 * walks the list, Enter hands the chosen id to the host and nothing else, and
 * Escape clears. The field never receives or shows entered setting values.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, tick, unmount } from "svelte";
import en from "../../locales/locales/en.json";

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

import SettingsSearch from "./SettingsSearch.svelte";
import type { SettingsIndexEntry } from "../../lib/settings/settingsIndex";

const ENTRIES: SettingsIndexEntry[] = [
  { id: "trading.feePreference", tab: "trading", subTab: "market", labelKey: "settings.feePreference" },
  { id: "trading.autoFetchBalance", tab: "trading", subTab: "market", labelKey: "settings.autoFetchBalance" },
  { id: "trading.historyLength", tab: "trading", subTab: "chart", labelKey: "settings.trading.historyLength" },
];

let host: HTMLElement;
let component: ReturnType<typeof mount>;
let onReveal: ReturnType<typeof vi.fn>;

function input(): HTMLInputElement {
  return host.querySelector<HTMLInputElement>("input")!;
}

function type(text: string): void {
  const el = input();
  el.value = text;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

function press(key: string): void {
  input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  flushSync();
}

function options(): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>('[role="option"]')];
}

beforeEach(() => {
  onReveal = vi.fn();
  host = document.createElement("div");
  document.body.appendChild(host);
  component = mount(SettingsSearch, { target: host, props: { entries: ENTRIES, onReveal } });
  flushSync();
});

afterEach(() => {
  unmount(component);
  host.remove();
});

describe("SettingsSearch", () => {
  it("shows no list until something is typed", () => {
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("lists the settings whose label matches", () => {
    type("balance");
    expect(options().map((o) => o.textContent)).toEqual([
      expect.stringContaining(en.settings.autoFetchBalance),
    ]);
    expect(input().getAttribute("aria-expanded")).toBe("true");
  });

  it("names the tab each result lives on", () => {
    type("balance");
    expect(options()[0].textContent).toContain(en.settings.tabs.trading);
  });

  it("marks the first result active so Enter has a target", () => {
    type("e");
    const first = options()[0];
    expect(input().getAttribute("aria-activedescendant")).toBe(first.id);
    expect(first.getAttribute("aria-selected")).toBe("true");
  });

  it("moves the active result with the arrow keys and wraps", () => {
    type("e");
    const all = options();
    expect(all.length).toBeGreaterThan(1);
    press("ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe(all[1].id);
    press("ArrowUp");
    press("ArrowUp");
    expect(input().getAttribute("aria-activedescendant")).toBe(all[all.length - 1].id);
  });

  it("scrolls the arrowed-to result into view", async () => {
    const scrolled: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    try {
      type("e");
      const all = options();
      press("ArrowDown");
      await tick();
      await tick();
      expect(scrolled).toEqual([all[1].id]);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("points aria-controls at the listbox only while the listbox exists", () => {
    expect(input().hasAttribute("aria-controls")).toBe(false);
    type("balance");
    const id = input().getAttribute("aria-controls");
    expect(id).toBeTruthy();
    expect(host.querySelector(`[role="listbox"]#${id}`)).not.toBeNull();
    type("zzzz");
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(input().hasAttribute("aria-controls")).toBe(false);
  });

  it("closes the list and clears the field when focus leaves it", () => {
    type("balance");
    expect(options().length).toBe(1);
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    input().dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: outside }),
    );
    flushSync();
    outside.remove();
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(input().value).toBe("");
  });

  it("keeps the query when the whole window loses focus", () => {
    type("balance");
    const spy = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      input().dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      flushSync();
      expect(input().value).toBe("balance");
      expect(options().length).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("clears when focus goes nowhere while the window keeps focus", () => {
    type("balance");
    const spy = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      input().dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      flushSync();
      expect(input().value).toBe("");
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps the list open when focus moves within the search", () => {
    type("balance");
    input().dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: options()[0] }),
    );
    flushSync();
    expect(options().length).toBe(1);
  });

  it("does not let a press on the list take focus from the field", () => {
    type("balance");
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    options()[0].dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  it("hands the active id to the host on Enter and clears the field", () => {
    type("history");
    press("Enter");
    expect(onReveal).toHaveBeenCalledExactlyOnceWith("trading.historyLength");
    expect(input().value).toBe("");
    expect(host.querySelector('[role="listbox"]')).toBeNull();
  });

  it("hands over the arrowed-to result on Enter, not the first one", () => {
    type("e");
    const all = options();
    press("ArrowDown");
    press("Enter");
    expect(onReveal).toHaveBeenCalledExactlyOnceWith(all[1].dataset.resultId);
    expect(all[1].dataset.resultId).not.toBe(all[0].dataset.resultId);
  });

  it("hands over the clicked result, not the first one", () => {
    type("e");
    const [first, second] = options();
    const firstId = first.dataset.resultId;
    second.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flushSync();
    expect(onReveal).toHaveBeenCalledOnce();
    expect(second.dataset.resultId).toBeTruthy();
    expect(second.dataset.resultId).not.toBe(firstId);
    expect(onReveal.mock.calls[0][0]).toBe(second.dataset.resultId);
  });

  it("does nothing on Enter when nothing matches", () => {
    type("zzzz");
    press("Enter");
    expect(onReveal).not.toHaveBeenCalled();
  });

  it("says so when nothing matches", () => {
    type("zzzz");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("zzzz");
  });

  it("clears on Escape without handing anything to the host", () => {
    type("balance");
    press("Escape");
    expect(input().value).toBe("");
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(onReveal).not.toHaveBeenCalled();
  });
});
