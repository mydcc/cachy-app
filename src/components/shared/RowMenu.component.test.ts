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
 * FEAT-0977 -- the shared "..." row menu.
 *
 * The menu is a native popover in the browser, which happy-dom does not
 * implement, so the open state is driven by a synthetic toggle event. What is
 * held here is the contract the desk rows rely on: the trigger names the menu,
 * items report disabled and danger, and a chosen item gets the trigger back so
 * a closing question can return focus to it.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import RowMenu, { type RowMenuItem } from "./RowMenu.svelte";

let component: ReturnType<typeof mount> | null = null;
let target: HTMLElement;

function toggle(menu: HTMLElement, newState: "open" | "closed"): void {
    const event = Object.assign(new Event("toggle"), { newState });
    menu.dispatchEvent(event);
    flushSync();
}

afterEach(() => {
    if (component) unmount(component);
    component = null;
    target?.remove();
});

describe("RowMenu", () => {
    function render(items: RowMenuItem[]): HTMLElement {
        target = document.createElement("div");
        document.body.appendChild(target);
        component = mount(RowMenu, { target, props: { label: "More actions", items } });
        flushSync();
        return target;
    }

    it("names the trigger, links it to its menu and reports the open state", () => {
        const el = render([{ label: "Test", onselect: vi.fn() }]);
        const trigger = el.querySelector<HTMLButtonElement>(".row-menu-trigger")!;
        const menu = el.querySelector<HTMLElement>(".row-menu")!;

        expect(trigger.getAttribute("aria-label")).toBe("More actions");
        expect(trigger.getAttribute("aria-controls")).toBe(menu.id);
        expect(trigger.getAttribute("aria-expanded")).toBe("false");

        toggle(menu, "open");
        expect(trigger.getAttribute("aria-expanded")).toBe("true");

        toggle(menu, "closed");
        expect(trigger.getAttribute("aria-expanded")).toBe("false");
    });

    it("FEAT-0982: keeps a busy item reachable and announced, and refuses it", () => {
        const onselect = vi.fn();
        const el = render([{ label: "Run", testid: "menu-busy", busy: true, onselect }]);
        const item = el.querySelector<HTMLButtonElement>('[data-testid="menu-busy"]')!;

        item.click();

        expect(item.disabled).toBe(false);
        expect(item.getAttribute("aria-disabled")).toBe("true");
        expect(item.getAttribute("aria-busy")).toBe("true");
        expect(onselect).not.toHaveBeenCalled();
    });

    it("hands the chosen item the trigger, and keeps disabled items inert", () => {
        const onTest = vi.fn();
        const onDisabled = vi.fn();
        const el = render([
            { label: "Test", testid: "menu-test", onselect: onTest },
            {
                label: "Delete",
                testid: "menu-delete",
                danger: true,
                onselect: vi.fn(),
            },
            {
                label: "Later",
                testid: "menu-disabled",
                disabled: true,
                onselect: onDisabled,
            },
        ]);
        const trigger = el.querySelector<HTMLButtonElement>(".row-menu-trigger")!;

        el.querySelector<HTMLButtonElement>('[data-testid="menu-test"]')!.click();
        expect(onTest).toHaveBeenCalledWith(trigger);

        const disabled = el.querySelector<HTMLButtonElement>('[data-testid="menu-disabled"]')!;
        expect(disabled.disabled).toBe(true);
        disabled.click();
        expect(onDisabled).not.toHaveBeenCalled();

        expect(
            el.querySelector('[data-testid="menu-delete"]')!.classList.contains("danger"),
        ).toBe(true);
    });
});
