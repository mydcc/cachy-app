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

    it("is a tab stop while the table is wider than the panel (FEAT-0982)", () => {
        const width = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(1080);
        try {
            render();
            expect(host.querySelector<HTMLElement>('[role="region"]')?.tabIndex).toBe(0);
        } finally {
            width.mockRestore();
        }
    });

    it("scopes every table selector beneath its own wrapper", () => {
        const source = readFileSync("src/components/alerts/controlcenter/ControlTable.svelte", "utf8");

        expect(source).toContain(".control-table-wrap :global(table)");
        expect(source).not.toMatch(/^\s*:global\((?:table|thead|th|td)/m);
        expect(source).not.toMatch(/^\s*:global\(\.control-table-/m);
    });
});
