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

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import AlertBanner from "./AlertBanner.svelte";

const children = createRawSnippet(() => ({
    render: () => "<p>The engine cannot evaluate right now. Stored rules are untouched.</p>",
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

function render(
    props: { role?: string; testid?: string; class?: string } = {
        role: "alert",
        testid: "cc-engine-warning",
        class: "cc-engine-warning",
    },
): HTMLElement {
    component = mount(AlertBanner, {
        target: host,
        props: { ...props, children },
    }) as never;
    flushSync();
    return host;
}

describe("AlertBanner", () => {
    it("renders the warning with the caller's role, test id and class", () => {
        render();

        const banner = host.querySelector('[data-testid="cc-engine-warning"]');
        expect(banner).not.toBeNull();
        expect(banner!.getAttribute("role")).toBe("alert");
        expect(banner!.classList.contains("banner")).toBe(true);
        expect(banner!.classList.contains("banner--warning")).toBe(true);
        expect(banner!.classList.contains("cc-engine-warning")).toBe(true);
        expect(banner!.textContent).toContain("The engine cannot evaluate right now.");
        expect(banner!.textContent).toContain("Stored rules are untouched.");
    });

    it("passes the caller's role through instead of fixing one (suspended rules are a status, not an alert)", () => {
        render({ role: "status", class: "engine-warning" });

        const banner = host.querySelector(".banner--warning");
        expect(banner!.getAttribute("role")).toBe("status");
        expect(banner!.classList.contains("engine-warning")).toBe(true);
    });

    it("leaves out the test id and the role when the caller sets none", () => {
        render({});

        const banner = host.querySelector(".banner--warning");
        expect(banner).not.toBeNull();
        expect(banner!.hasAttribute("data-testid")).toBe(false);
        expect(banner!.hasAttribute("role")).toBe(false);
    });
});
