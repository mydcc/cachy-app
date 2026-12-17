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
 * FEAT-0977 -- the desk's one search, filter and sort bar.
 *
 * The bar keeps the model's arrays but offers one value per group, so these
 * tests hold it to exactly that: a pick replaces the group with one entry,
 * "Any" empties it, and the panel closes on Escape or when focus leaves --
 * never handing Escape on to the desk.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import AlertFilters from "./AlertFilters.svelte";

vi.mock("../../../locales/i18n", () => {
    const translate = (key: string) => key;
    return {
        _: {
            subscribe: (fn: (value: typeof translate) => void) => {
                fn(translate);
                return () => {};
            },
        },
    };
});

let component: ReturnType<typeof mount> | null = null;
let target: HTMLElement;

function render(props: { filterable?: boolean } = {}): HTMLElement {
    target = document.createElement("div");
    document.body.appendChild(target);
    component = mount(AlertFilters, {
        target,
        props: { timeframes: [], filterable: props.filterable ?? true },
    });
    flushSync();
    return target;
}

function openPanel(el: HTMLElement): HTMLElement {
    el.querySelector<HTMLButtonElement>('[data-testid="desk-filter-toggle"]')!.click();
    flushSync();
    const panel = el.querySelector<HTMLElement>('[data-testid="desk-filter-panel"]');
    if (!panel) throw new Error("filter panel did not open");
    return panel;
}

function pick(el: HTMLElement, field: string, value: string): void {
    el.querySelector<HTMLButtonElement>(`[data-testid="desk-filter-${field}"]`)!.click();
    flushSync();
    const option = el.querySelector<HTMLElement>(`li[role="option"][data-value="${value}"]`);
    if (!option) throw new Error(`no option ${value} for ${field}`);
    option.click();
    flushSync();
}

afterEach(() => {
    if (component) unmount(component);
    component = null;
    target?.remove();
    document.body.innerHTML = "";
});

describe("AlertFilters", () => {
    it("offers the filter panel and the sort only where filters apply", () => {
        const all = render({ filterable: true });
        expect(all.querySelector('[data-testid="desk-filter-toggle"]')).not.toBeNull();
        expect(all.querySelector('[data-testid="desk-sort"]')).not.toBeNull();

        unmount(component!);
        target.remove();

        const bots = render({ filterable: false });
        expect(bots.querySelector('[data-testid="desk-filter-toggle"]')).toBeNull();
        // Bots and grids are ordered by symbol: a visible alarm ordering would lie.
        expect(bots.querySelector('[data-testid="desk-sort"]')).toBeNull();
    });

    it("FEAT-0982: keeps the decorative arrow out of the filter button's name", () => {
        const toggle = render().querySelector('[data-testid="desk-filter-toggle"]')!;
        expect(toggle.querySelector('[aria-hidden="true"]')?.textContent).toBe("▾");
    });

    it("keeps exactly one value per filter group and clears it with Any", () => {
        const el = render();
        openPanel(el);

        pick(el, "status", "armed");
        const trigger = el.querySelector<HTMLButtonElement>('[data-testid="desk-filter-status"]')!;
        expect(trigger.dataset.value).toBe("armed");
        expect(el.querySelector('[data-testid="desk-filter-count"]')?.textContent).toContain("1");

        pick(el, "status", "");
        expect(trigger.dataset.value).toBe("");
        expect(el.querySelector('[data-testid="desk-filter-count"]')).toBeNull();
    });

    it("resets the search and every filter from the clear button", () => {
        const el = render();
        const search = el.querySelector<HTMLInputElement>('[data-testid="desk-search-input"]')!;
        search.value = "BTC";
        search.dispatchEvent(new Event("input", { bubbles: true }));
        openPanel(el);
        pick(el, "status", "armed");

        el.querySelector<HTMLButtonElement>(".clear")!.click();
        flushSync();

        expect(search.value).toBe("");
        expect(
            el.querySelector<HTMLButtonElement>('[data-testid="desk-filter-status"]')!.dataset.value,
        ).toBe("");
    });

    it("closes the panel on Escape and keeps the desk out of it", () => {
        const el = render();
        const panel = openPanel(el);

        const escape = new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
        });
        panel.dispatchEvent(escape);
        flushSync();

        expect(el.querySelector('[data-testid="desk-filter-panel"]')).toBeNull();
        expect(escape.defaultPrevented).toBe(true);
    });

    it("closes the panel when focus moves to the search field", () => {
        const el = render();
        const panel = openPanel(el);
        const search = el.querySelector<HTMLInputElement>('[data-testid="desk-search-input"]')!;

        panel.dispatchEvent(
            new FocusEvent("focusout", { bubbles: true, relatedTarget: search }),
        );
        flushSync();

        expect(el.querySelector('[data-testid="desk-filter-panel"]')).toBeNull();
    });

    it("closes the panel on a pointer press outside it", () => {
        const el = render();
        openPanel(el);

        document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        flushSync();

        expect(el.querySelector('[data-testid="desk-filter-panel"]')).toBeNull();
    });
});
