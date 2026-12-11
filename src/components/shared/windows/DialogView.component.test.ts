/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import DialogView from "./DialogView.svelte";
import { DialogWindow } from "../../../lib/windows/implementations/DialogWindow.svelte";

describe("DialogView keyboard — BUG-0934", () => {
    let component: ReturnType<typeof mount> | undefined;
    let target: HTMLElement | undefined;

    afterEach(() => {
        if (component) unmount(component);
        target?.remove();
        component = undefined;
    });

    function open(type: "alert" | "confirm" | "prompt") {
        const resolve = vi.fn();
        const win = new DialogWindow("Title", "Message", type, "typed", resolve);
        target = document.body.appendChild(document.createElement("div"));
        target.className = "window-frame";
        component = mount(DialogView, { target, props: { window: win } });
        flushSync();
        return resolve;
    }

    function press(key: string): void {
        document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true }),
        );
        flushSync();
    }

    const buttons = () => [...target!.querySelectorAll("button")];

    /** What the browser does with Enter or Space on the focused button. */
    const activate = () => (document.activeElement as HTMLElement).click();

    it("focuses the dismissing button of a confirm dialog", () => {
        const resolve = open("confirm");

        activate();

        expect(resolve).toHaveBeenCalledWith(false);
    });

    it("answers a confirm dialog with no on Escape", () => {
        const resolve = open("confirm");

        press("Escape");

        expect(resolve).toHaveBeenCalledWith(false);
    });

    // The browser turns Enter on a focused button into its click; the dialog
    // must not answer "yes" on the key itself.
    it("does not accept a confirm dialog on Enter", () => {
        const resolve = open("confirm");

        press("Enter");
        activate();

        expect(resolve).toHaveBeenCalledExactlyOnceWith(false);
    });

    it("ignores Escape that ends an IME composition", () => {
        const resolve = open("prompt");

        document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true }),
        );

        expect(resolve).not.toHaveBeenCalled();
    });

    // Dragging the window or clicking the message moves the focus to the frame.
    it("answers Escape with the focus on the window frame", () => {
        const resolve = open("confirm");
        const frame = target!;
        frame.tabIndex = -1;
        frame.focus();

        press("Escape");

        expect(resolve).toHaveBeenCalledWith(false);
    });

    it("focuses the button of an alert dialog", () => {
        open("alert");

        expect(document.activeElement).toBe(buttons()[0]);
    });

    it("still confirms a prompt with Enter in its input", () => {
        const resolve = open("prompt");
        expect(document.activeElement).toBe(target!.querySelector("input"));

        press("Enter");

        expect(resolve).toHaveBeenCalledWith("typed");
    });

    it("does not confirm a prompt with Enter on its cancel button", () => {
        const resolve = open("prompt");
        buttons()[0].focus();

        press("Enter");

        expect(resolve).not.toHaveBeenCalled();
    });
});
