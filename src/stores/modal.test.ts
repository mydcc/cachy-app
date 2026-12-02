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

// @vitest-environment jsdom

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { waitLocale } from "svelte-i18n";

// Mock the environment so we can toggle `browser`
vi.mock("$app/env", () => {
    let _browser = true;
    return {
        get browser() { return _browser; },
        set browser(val: boolean) { _browser = val; }
    };
});

import { i18nReady } from "../locales/i18n";
import { modalState } from "./modal.svelte";
import { windowManager } from "../lib/windows/WindowManager.svelte";
import { SymbolPickerWindow } from "../lib/windows/implementations/SymbolPickerWindow.svelte";
import { DialogWindow } from "../lib/windows/implementations/DialogWindow.svelte";

// Mock windowManager.open
vi.spyOn(windowManager, "open").mockImplementation(() => {});

describe("ModalManager", () => {
    let env: typeof import("$app/env");
    let originalBrowser: boolean;
    let consoleWarnSpy: ReturnType<typeof vi.spyOn>;

    beforeAll(async () => {
        await i18nReady;
        await waitLocale();
    });

    beforeEach(async () => {
        vi.clearAllMocks();
        // Mock console.warn to suppress output during SSR tests
        consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

        env = await import("$app/env");
        originalBrowser = env.browser;
        (env as { browser: boolean }).browser = true; // Default to browser environment
    });

    afterEach(() => {
        consoleWarnSpy.mockRestore();
        (env as { browser: boolean }).browser = originalBrowser;
    });

    it("should resolve to false in SSR environment", async () => {
        (env as { browser: boolean }).browser = false;

        const result = await modalState.show("Title", "Message", "alert");

        expect(result).toBe(false);
        expect(consoleWarnSpy).toHaveBeenCalledWith("Modal cannot be shown in SSR environment.");
        expect(windowManager.open).not.toHaveBeenCalled();
    });

    it("should open SymbolPickerWindow when type is symbolPicker", async () => {
        // Let it run synchronously and check if `open` was called
        modalState.show("Select Symbol", "Please select a symbol", "symbolPicker");

        expect(windowManager.open).toHaveBeenCalled();

        const callArgs = vi.mocked(windowManager.open).mock.calls[vi.mocked(windowManager.open).mock.calls.length - 1][0];
        expect(callArgs).toBeInstanceOf(SymbolPickerWindow);
        expect(callArgs.windowType).toBe("symbolpicker");
        expect(callArgs.component).toBeNull();
    });

    it("BUG-0009: resolves with false (not null) when the symbol picker is cancelled", async () => {
        const resultPromise = modalState.show("Select Symbol", "Please select a symbol", "symbolPicker");

        const callArgs = vi.mocked(windowManager.open).mock.calls[vi.mocked(windowManager.open).mock.calls.length - 1][0];
        const win = callArgs as SymbolPickerWindow;

        // Simulate cancel: the window is destroyed without a selection.
        win.destroy();

        const result = await resultPromise;

        // The declared return type is Promise<boolean | string> — null is
        // not a member of it. false matches DialogWindow's own cancel value.
        expect(result).toBe(false);
        expect(result).not.toBeNull();
    });

    it("should open DialogWindow with correct arguments for alert type", async () => {
        modalState.show("Alert Title", "Alert Message", "alert");

        expect(windowManager.open).toHaveBeenCalled();

        const callArgs = vi.mocked(windowManager.open).mock.calls[vi.mocked(windowManager.open).mock.calls.length - 1][0];
        expect(callArgs).toBeInstanceOf(DialogWindow);
        expect(callArgs.title).toBe("Alert Title");
        expect(callArgs.message).toBe("Alert Message");
        expect(callArgs.type).toBe("alert");
        expect(callArgs.defaultValue).toBe("");
        // BUG-0010: no extraClasses passed — alert must render unchanged,
        // at the 'dialog' registry's default size.
        expect(callArgs.extraClasses).toBe("");
        expect(callArgs.width).toBe(450);
        expect(callArgs.height).toBe(250);
    });

    it("should open DialogWindow with correct arguments for confirm type", async () => {
        modalState.show("Confirm Title", "Confirm Message", "confirm");

        expect(windowManager.open).toHaveBeenCalled();

        const callArgs = vi.mocked(windowManager.open).mock.calls[vi.mocked(windowManager.open).mock.calls.length - 1][0];
        expect(callArgs).toBeInstanceOf(DialogWindow);
        expect(callArgs.title).toBe("Confirm Title");
        expect(callArgs.message).toBe("Confirm Message");
        expect(callArgs.type).toBe("confirm");
        expect(callArgs.defaultValue).toBe("");
    });

    it("should open DialogWindow with correct arguments for prompt type with default value", async () => {
        modalState.show("Prompt Title", "Prompt Message", "prompt", "Default Value");

        expect(windowManager.open).toHaveBeenCalled();

        const callArgs = vi.mocked(windowManager.open).mock.calls[vi.mocked(windowManager.open).mock.calls.length - 1][0];
        expect(callArgs).toBeInstanceOf(DialogWindow);
        expect(callArgs.title).toBe("Prompt Title");
        expect(callArgs.message).toBe("Prompt Message");
        expect(callArgs.type).toBe("prompt");
        expect(callArgs.defaultValue).toBe("Default Value");
        // BUG-0010: prompt dialogs are unaffected by the extraClasses fix.
        expect(callArgs.extraClasses).toBe("");
        expect(callArgs.width).toBe(450);
        expect(callArgs.height).toBe(250);
    });

    it("threads extraClasses through to DialogWindow so it reaches the rendered root", async () => {
        modalState.show(
            "Themed",
            "<p>Read me</p>",
            "alert",
            "",
            "custom-dialog-theme",
        );

        const callArgs = vi.mocked(windowManager.open).mock.calls[vi.mocked(windowManager.open).mock.calls.length - 1][0];
        expect(callArgs).toBeInstanceOf(DialogWindow);
        // WindowContainer passes win.extraClasses straight to WindowFrame's
        // root `class={extraClasses}` — this is the value that ends up there.
        expect(callArgs.extraClasses).toBe("custom-dialog-theme");
    });

    it("BUG-0422: resolves false without opening when a dialog is already open", async () => {
        // A dialog the registry already holds, the way the chip-dialog flow
        // leaves one behind. Faked at the getter so no real window is
        // registered and no other test can observe it.
        const winsSpy = vi
            .spyOn(windowManager, "windows", "get")
            .mockReturnValue([{ windowType: "dialog" }] as never);
        const openSpy = vi.mocked(windowManager.open);
        try {
            openSpy.mockClear();
            const pending = modalState.show("Title", "Message", "confirm");
            if (openSpy.mock.calls.length > 0) {
                // Pre-fix path: a duplicate window was opened and its promise
                // can never settle through the manager; settle it like a
                // cancel so the test itself never hangs.
                const last = openSpy.mock.calls[openSpy.mock.calls.length - 1][0];
                (last as DialogWindow).closeWith(false);
            }
            await expect(pending).resolves.toBe(false);
            // Post-fix the duplicate is refused before open() runs.
            expect(openSpy).not.toHaveBeenCalled();
        } finally {
            winsSpy.mockRestore();
        }
    });
});