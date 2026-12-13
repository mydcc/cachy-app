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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revealSetting, HIGHLIGHT_ATTR, HIGHLIGHT_MS } from "./revealSetting";
import type { SettingsIndexEntry } from "./settingsIndex";

const ENTRY: SettingsIndexEntry = {
    id: "risk.confirm",
    tab: "trading",
    subTab: "market",
    labelKey: "k.confirm",
};

function mountSetting(): { container: HTMLElement; toggle: HTMLInputElement } {
    document.body.innerHTML = `
        <div data-setting-id="risk.confirm">
            <label>Confirm orders <input type="checkbox" id="t" /></label>
        </div>`;
    const container = document.querySelector<HTMLElement>("[data-setting-id]")!;
    container.scrollIntoView = vi.fn();
    return { container, toggle: document.getElementById("t") as HTMLInputElement };
}

/**
 * The setting inside a 300 px scrollport, taller than the scrollport when
 * `height` says so. happy-dom has no layout, so the metrics are defined.
 */
function mountScrolled(height: number): {
    container: HTMLElement;
    scrollIntoView: ReturnType<typeof vi.fn>;
} {
    document.body.innerHTML = `
        <div id="scroller" style="overflow-y: auto">
            <div data-setting-id="risk.confirm"><label>Confirm orders</label></div>
        </div>`;
    const scroller = document.getElementById("scroller")!;
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 300 });
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 2000 });
    const container = document.querySelector<HTMLElement>("[data-setting-id]")!;
    Object.defineProperty(container, "offsetHeight", { configurable: true, value: height });
    const scrollIntoView = vi.fn();
    container.scrollIntoView = scrollIntoView;
    return { container, scrollIntoView };
}

describe("revealSetting", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
        vi.useRealTimers();
        document.body.innerHTML = "";
    });

    it("refuses an id the index does not know, without navigating", async () => {
        const select = vi.fn();
        const warn = vi.fn();
        const ok = await revealSetting("nope", { entries: [ENTRY], select, warn });
        expect(ok).toBe(false);
        expect(select).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledOnce();
    });

    it("navigates to the entry, scrolls to it and highlights it", async () => {
        const { container } = mountSetting();
        const select = vi.fn();
        const ok = await revealSetting(ENTRY.id, { entries: [ENTRY], select, warn: vi.fn() });
        expect(ok).toBe(true);
        expect(select).toHaveBeenCalledWith(ENTRY);
        expect(container.scrollIntoView).toHaveBeenCalled();
        expect(container.hasAttribute(HIGHLIGHT_ATTR)).toBe(true);
    });

    it("focuses the container, never the control, so Enter cannot flip a setting", async () => {
        const { container, toggle } = mountSetting();
        await revealSetting(ENTRY.id, { entries: [ENTRY], select: vi.fn(), warn: vi.fn() });
        expect(document.activeElement).toBe(container);
        expect(document.activeElement).not.toBe(toggle);
        expect(toggle.checked).toBe(false);
    });

    it("removes the highlight again after the highlight time", async () => {
        const { container } = mountSetting();
        await revealSetting(ENTRY.id, { entries: [ENTRY], select: vi.fn(), warn: vi.fn() });
        vi.advanceTimersByTime(HIGHLIGHT_MS + 1);
        expect(container.hasAttribute(HIGHLIGHT_ATTR)).toBe(false);
    });

    it("aligns a setting taller than its scrollport to the top, keeping its heading visible", async () => {
        const { scrollIntoView } = mountScrolled(2000);
        await revealSetting(ENTRY.id, { entries: [ENTRY], select: vi.fn(), warn: vi.fn() });
        expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: "start" }));
    });

    it("centers a setting that fits its scrollport", async () => {
        const { scrollIntoView } = mountScrolled(120);
        await revealSetting(ENTRY.id, { entries: [ENTRY], select: vi.fn(), warn: vi.fn() });
        expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: "center" }));
    });

    it("reports a setting that is indexed but not on the page instead of pretending", async () => {
        document.body.innerHTML = "";
        const warn = vi.fn();
        const ok = await revealSetting(ENTRY.id, { entries: [ENTRY], select: vi.fn(), warn });
        expect(ok).toBe(false);
        expect(warn).toHaveBeenCalledOnce();
    });
});
