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

import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it } from "vitest";
import RowConfirm from "./RowConfirm.svelte";

const children = createRawSnippet(() => ({ render: () => "<span>Delete it?</span>" }));

afterEach(() => {
    document.body.innerHTML = "";
});

/** Asks inside `home`; the returned function answers "yes" by removing the question. */
function ask(home: HTMLElement): () => Promise<void> {
    const component = mount(RowConfirm, { target: home, props: { oncancel: () => {}, children } });
    flushSync();
    return async () => {
        void unmount(component);
        flushSync();
        await Promise.resolve();
    };
}

function add<K extends keyof HTMLElementTagNameMap>(tag: K, parent: HTMLElement = document.body): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    parent.appendChild(node);
    return node;
}

describe("RowConfirm — focus after a yes (FEAT-0982)", () => {
    it("hands focus to the region around it and gives the borrowed tab stop back", async () => {
        const home = add("section");
        const elsewhere = add("input");
        const yes = ask(home);

        await yes();

        expect(document.activeElement).toBe(home);
        expect(home.getAttribute("tabindex")).toBe("-1");
        elsewhere.focus();
        expect(home.hasAttribute("tabindex")).toBe(false);
    });

    it("leaves a tab stop its owner set", async () => {
        const home = add("section");
        home.setAttribute("tabindex", "0");
        const elsewhere = add("input");

        await ask(home)();
        elsewhere.focus();

        expect(home.getAttribute("tabindex")).toBe("0");
    });

    it("passes over a region folded away", async () => {
        const outer = add("section");
        const folded = add("details", outer);
        add("summary", folded);
        const inner = add("section", folded);

        await ask(inner)();

        expect(document.activeElement).toBe(outer);
    });

    it("does not pull focus back from where the trader went", async () => {
        const home = add("section");
        const elsewhere = add("input");
        const yes = ask(home);
        elsewhere.focus();

        await yes();

        expect(document.activeElement).toBe(elsewhere);
    });
});
