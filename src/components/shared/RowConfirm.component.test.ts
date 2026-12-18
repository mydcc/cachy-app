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

const answer = (overrides: Record<string, unknown> = {}) => ({
    cancelLabel: "Keep",
    actionLabel: "Delete",
    onaction: () => {},
    cancelTestid: "q-cancel",
    actionTestid: "q-action",
    ...overrides,
});

describe("RowConfirm — owns the answer buttons (FEAT-0994)", () => {
    it("puts cancel before the action", () => {
        const home = add("section");
        mount(RowConfirm, { target: home, props: { oncancel: () => {}, children, ...answer() } });
        flushSync();

        const buttons = [...home.querySelectorAll("button")];
        expect(buttons.map((b) => b.textContent?.trim())).toEqual(["Keep", "Delete"]);
        expect(buttons.map((b) => b.getAttribute("data-testid"))).toEqual(["q-cancel", "q-action"]);
    });

    it("tones the action danger by default and accent when asked", () => {
        const home = add("section");
        mount(RowConfirm, { target: home, props: { oncancel: () => {}, children, ...answer() } });
        flushSync();
        expect(home.querySelector('[data-testid="q-action"]')!.className).toContain("btn-danger");

        const accentHome = add("section");
        mount(RowConfirm, {
            target: accentHome,
            props: { oncancel: () => {}, children, ...answer({ actionTone: "accent" }) },
        });
        flushSync();
        expect(accentHome.querySelector('[data-testid="q-action"]')!.className).toContain("btn-accent");
    });

    it("renders no answer buttons when the answer props are incomplete", () => {
        const home = add("section");
        mount(RowConfirm, {
            target: home,
            props: { oncancel: () => {}, children, ...answer({ cancelLabel: undefined }) },
        });
        flushSync();

        expect(home.querySelectorAll("button")).toHaveLength(0);
    });

    it("calls oncancel from the cancel button and onaction from the action", () => {
        const home = add("section");
        const calls: string[] = [];
        mount(RowConfirm, {
            target: home,
            props: {
                oncancel: () => calls.push("cancel"),
                children,
                ...answer({ onaction: () => calls.push("action") }),
            },
        });
        flushSync();

        home.querySelector<HTMLButtonElement>('[data-testid="q-cancel"]')!.click();
        home.querySelector<HTMLButtonElement>('[data-testid="q-action"]')!.click();

        expect(calls).toEqual(["cancel", "action"]);
    });

    it("answers no on Escape", () => {
        const home = add("section");
        let cancelled = 0;
        mount(RowConfirm, { target: home, props: { oncancel: () => cancelled++, children, ...answer() } });
        flushSync();

        home.querySelector("div")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

        expect(cancelled).toBe(1);
    });

    it("keeps a disabled action from firing", () => {
        const home = add("section");
        let acted = 0;
        mount(RowConfirm, {
            target: home,
            props: { oncancel: () => {}, children, ...answer({ onaction: () => acted++, actionDisabled: true }) },
        });
        flushSync();

        const action = home.querySelector<HTMLButtonElement>('[data-testid="q-action"]')!;
        action.click();

        expect(action.disabled).toBe(true);
        expect(acted).toBe(0);
    });

    it("renders no buttons of its own for a question with its own layout", () => {
        const home = add("section");
        mount(RowConfirm, { target: home, props: { oncancel: () => {}, children } });
        flushSync();

        expect(home.querySelectorAll("button")).toHaveLength(0);
    });
});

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
