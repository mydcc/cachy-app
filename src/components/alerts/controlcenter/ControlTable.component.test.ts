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

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import ControlTable from "./ControlTable.svelte";

const children = createRawSnippet(() => ({
    render: () => `
        <thead>
            <tr><th scope="col">Name</th><th scope="col">Status</th></tr>
        </thead>
    `,
}));

let host: HTMLElement;
let component: ReturnType<typeof mount> | null = null;

beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component) unmount(component);
    component = null;
    host.remove();
});

function render(): HTMLElement {
    component = mount(ControlTable, {
        target: host,
        props: { label: "Signal bots", children },
    }) as never;
    flushSync();
    return host;
}

describe("ControlTable", () => {
    it("renders a labelled keyboard-scrollable region with semantic headers", () => {
        render();

        const region = host.querySelector<HTMLElement>('[role="region"]');
        expect(region?.getAttribute("aria-label")).toBe("Signal bots");
        // FEAT-0982 — nothing scrolls here, so it is not a tab stop.
        expect(region?.hasAttribute("tabindex")).toBe(false);
        expect(region?.querySelector("table")).not.toBeNull();
        expect(
            [...region!.querySelectorAll<HTMLTableCellElement>("thead th")].map((cell) => cell.scope),
        ).toEqual(["col", "col"]);
    });

    it("is a tab stop only while the table overflows, driven by the observer (FEAT-0982)", () => {
        // happy-dom has no ResizeObserver; the stub records it and fires on demand.
        let fire: (() => void) | null = null;
        let disconnects = 0;
        const observed: string[] = [];
        class StubObserver {
            constructor(callback: () => void) {
                fire = callback;
            }
            observe(target: Element): void {
                observed.push(target.tagName);
            }
            unobserve(): void {}
            disconnect(): void {
                disconnects += 1;
            }
        }
        const original = globalThis.ResizeObserver;
        globalThis.ResizeObserver = StubObserver as never;
        const width = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(1080);
        try {
            render();
            const region = host.querySelector<HTMLElement>('[role="region"]')!;
            expect(region.tabIndex, "overflowing at mount").toBe(0);
            expect(observed, "the table's own growth goes unwatched").toContain("TABLE");

            width.mockReturnValue(0);
            fire!();
            flushSync();
            expect(region.hasAttribute("tabindex"), "stopped overflowing").toBe(false);

            width.mockReturnValue(1080);
            fire!();
            flushSync();
            expect(region.tabIndex, "overflowing again").toBe(0);

            unmount(component as never);
            component = null;
            expect(disconnects, "the observer is released on unmount").toBe(1);
        } finally {
            width.mockRestore();
            globalThis.ResizeObserver = original;
        }
    });

    it("scopes every table selector beneath its own wrapper", () => {
        const source = readFileSync("src/components/alerts/controlcenter/ControlTable.svelte", "utf8");

        expect(source).toContain(".control-table-wrap :global(table)");
        expect(source).not.toMatch(/^\s*:global\((?:table|thead|th|td)/m);
        expect(source).not.toMatch(/^\s*:global\(\.control-table-/m);
    });
});
