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

import { describe, it, expect, vi, afterEach } from "vitest";
import { windowManager, SAVE_DEBOUNCE_MS } from "./WindowManager.svelte";
import { WindowBase } from "./WindowBase.svelte";
import { ChartWindow } from "./implementations/ChartWindow.svelte";
import { Z_LAYERS, MAX_SAFE_WINDOW_Z_INDEX, WINDOW_STACK_Z_SPAN } from "./zLayers";
import { registerWindowStorePort } from "./storePort";
import { windowStorePort } from "../../stores/windowStorePort";

// `createFromData` rebuilds a ChartWindow, which reads its state through the
// port the app layout normally registers.
registerWindowStorePort(windowStorePort);

class TestWindow extends WindowBase {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    get component(): any {
        return null;
    }
}

let nextTestId = 0;
const openedIds: string[] = [];

function openTestWindow() {
    const win = new TestWindow({ id: `manager-test-window-${nextTestId++}` });
    // windowType 'window' defaults allowMultipleInstances to false, under
    // which WindowManager.open() treats a second instance as a duplicate
    // and just focuses the first one instead of registering it -- these
    // tests need several independent windows open at once.
    win.allowMultipleInstances = true;
    windowManager.open(win);
    openedIds.push(win.id);
    return win;
}

function openTypedWindow(windowType: "chart" | "settings" | "modal") {
    const win = new TestWindow({
        id: `manager-target-${nextTestId++}`,
        windowType,
    });
    win.allowMultipleInstances = true;
    windowManager.open(win);
    openedIds.push(win.id);
    return win;
}

afterEach(() => {
    while (openedIds.length) {
        windowManager.close(openedIds.pop()!);
    }
});

describe("WindowManager Escape-to-close (FEAT-0044)", () => {
    // Only one closeOnBlur window is ever set up per test here: closing
    // one via Escape must not take a bystander with it, so the other window
    // stays deliberately non-dismissible. (bringToFront() used to sweep
    // every other closeOnBlur window as well; BUG-0422 removed that -- it
    // killed real dialogs, e.g. a policy confirm opening above a chip
    // dialog -- while click-outside and Escape dismissal are unchanged.)
    it("closes a closeOnBlur window on Escape, leaving a non-dismissible window open", () => {
        const w1 = openTestWindow();
        const w2 = openTestWindow();
        w2.closeOnBlur = true;

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

        expect(windowManager.isOpen(w2.id)).toBe(false);
        expect(windowManager.isOpen(w1.id)).toBe(true);
        openedIds.splice(openedIds.indexOf(w2.id), 1);
    });

    it("does nothing when no open window has closeOnBlur set", () => {
        const w1 = openTestWindow();

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

        expect(windowManager.isOpen(w1.id)).toBe(true);
    });

    it("does not close anything on a non-Escape key", () => {
        const w1 = openTestWindow();
        w1.closeOnBlur = true;

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

        expect(windowManager.isOpen(w1.id)).toBe(true);
    });
});

describe("WindowManager.bringToFront and maximized windows (FEAT-0044)", () => {
    it("reorders two maximized windows so the one brought to front has the higher maximizedZIndex", () => {
        const w1 = openTestWindow();
        const w2 = openTestWindow();
        w1.maximize();
        w2.maximize();
        expect(w2.maximizedZIndex).toBeGreaterThan(w1.maximizedZIndex);

        windowManager.bringToFront(w1.id);

        expect(w1.maximizedZIndex).toBeGreaterThan(w2.maximizedZIndex);
    });

    it("does not touch maximizedZIndex for a non-maximized window", () => {
        const w1 = openTestWindow();
        const before = w1.maximizedZIndex;

        windowManager.bringToFront(w1.id);

        expect(w1.maximizedZIndex).toBe(before);
    });
});

describe("WindowManager keep-above stacking (FEAT-0742)", () => {
    it("keeps a keep-above window above a normal window focused later", () => {
        const keep = openTestWindow();
        keep.isKeepAbove = true;
        windowManager.bringToFront(keep.id);

        const normal = openTestWindow();

        expect(normal.isFocused).toBe(true);
        expect(keep.zIndex).toBeGreaterThanOrEqual(Z_LAYERS.windowKeepAbove);
        expect(keep.zIndex).toBeLessThan(Z_LAYERS.modal);
        expect(keep.zIndex).toBeGreaterThan(normal.zIndex);
    });

    it("keeps a keep-above window above a maximized ordinary window", () => {
        const keep = openTestWindow();
        keep.isKeepAbove = true;
        windowManager.bringToFront(keep.id);

        const maximized = openTestWindow();
        maximized.maximize();
        windowManager.bringToFront(maximized.id);

        expect(maximized.maximizedZIndex).toBeGreaterThanOrEqual(
            Z_LAYERS.windowMax,
        );
        expect(keep.zIndex).toBeGreaterThan(maximized.maximizedZIndex);
    });

    it("still orders two keep-above windows by focus", () => {
        const first = openTestWindow();
        const second = openTestWindow();
        first.isKeepAbove = true;
        second.isKeepAbove = true;

        windowManager.bringToFront(first.id);
        windowManager.bringToFront(second.id);
        expect(second.zIndex).toBeGreaterThan(first.zIndex);

        windowManager.bringToFront(first.id);
        expect(first.zIndex).toBeGreaterThan(second.zIndex);
        expect(first.zIndex).toBeLessThan(Z_LAYERS.modal);
    });

    it("raises a maximized keep-above window above a floating keep-above window", () => {
        const maximized = openTestWindow();
        maximized.isKeepAbove = true;
        maximized.maximize();

        const floating = openTestWindow();
        floating.isKeepAbove = true;

        windowManager.bringToFront(floating.id);
        windowManager.bringToFront(maximized.id);

        expect(maximized.isMaximized).toBe(true);
        expect(maximized.zIndex).toBeGreaterThan(floating.zIndex);

        windowManager.bringToFront(floating.id);
        expect(floating.zIndex).toBeGreaterThan(maximized.zIndex);
    });

    it("keeps focus order across the keep-above ordinal wrap", () => {
        const first = openTestWindow();
        first.isKeepAbove = true;
        windowManager.bringToFront(first.id);

        // Force the next keep-above raise across the band's span. The manager
        // must rewrite the band rather than let the ordinal wrap to the bottom.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (windowManager as any)._nextKeepAboveOrdinal = WINDOW_STACK_Z_SPAN;

        const second = openTestWindow();
        second.isKeepAbove = true;
        windowManager.bringToFront(second.id);

        expect(second.zIndex).toBeGreaterThan(first.zIndex);
        expect(second.zIndex).toBeGreaterThanOrEqual(
            Z_LAYERS.windowKeepAbove,
        );
        expect(second.zIndex).toBeLessThan(Z_LAYERS.modal);
        expect(first.zIndex).toBeGreaterThanOrEqual(
            Z_LAYERS.windowKeepAbove,
        );
    });

    it("records a focus recency independent of the z-band", () => {
        const keep = openTestWindow();
        keep.isKeepAbove = true;
        windowManager.bringToFront(keep.id);

        const normal = openTestWindow();
        windowManager.bringToFront(normal.id);
        expect(normal.lastFocusOrder).toBeGreaterThan(keep.lastFocusOrder);

        windowManager.bringToFront(keep.id);
        expect(keep.lastFocusOrder).toBeGreaterThan(normal.lastFocusOrder);
    });

    it("restores the flag and the band after close/reopen", () => {
        const id = `manager-test-keep-above-reopen-${nextTestId++}`;
        const first = new TestWindow({ id });
        first.isKeepAbove = true;
        first.saveState();
        windowManager.open(first);
        openedIds.push(first.id);

        windowManager.close(first.id);
        openedIds.splice(openedIds.indexOf(first.id), 1);

        const second = new TestWindow({ id });
        second.allowMultipleInstances = true;
        windowManager.open(second);
        openedIds.push(second.id);

        expect(second.isKeepAbove).toBe(true);
        expect(second.zIndex).toBeGreaterThanOrEqual(
            Z_LAYERS.windowKeepAbove,
        );
    });

    it("keeps a modal above a keep-above window", () => {
        const keep = openTestWindow();
        keep.isKeepAbove = true;
        windowManager.bringToFront(keep.id);

        const modal = new TestWindow({
            id: `manager-test-modal-${nextTestId++}`,
            windowType: "modal",
        });
        modal.allowMultipleInstances = true;
        windowManager.open(modal);
        openedIds.push(modal.id);

        windowManager.bringToFront(keep.id);

        expect(keep.zIndex).toBeLessThan(modal.zIndex);
        expect(modal.zIndex).toBeGreaterThanOrEqual(Z_LAYERS.modal);
    });

    it("keeps a promise dialog above a keep-above window", () => {
        const keep = openTestWindow();
        keep.isKeepAbove = true;
        windowManager.bringToFront(keep.id);

        const dialog = new TestWindow({
            id: `manager-test-dialog-${nextTestId++}`,
            windowType: "dialog",
        });
        dialog.allowMultipleInstances = true;
        windowManager.open(dialog);
        openedIds.push(dialog.id);

        windowManager.bringToFront(keep.id);

        expect(keep.zIndex).toBeLessThan(dialog.zIndex);
        expect(dialog.zIndex).toBeGreaterThanOrEqual(Z_LAYERS.modal);
    });

    it("returns to the normal band once the flag is turned off", () => {
        const win = openTestWindow();
        win.isKeepAbove = true;
        windowManager.bringToFront(win.id);
        expect(win.zIndex).toBeGreaterThanOrEqual(Z_LAYERS.windowKeepAbove);

        win.isKeepAbove = false;
        windowManager.bringToFront(win.id);

        expect(win.zIndex).toBeGreaterThanOrEqual(Z_LAYERS.window);
        expect(win.zIndex).toBeLessThan(Z_LAYERS.windowDock);
    });

    it("keeps a symbol picker above a keep-above window", () => {
        const keep = openTestWindow();
        keep.isKeepAbove = true;
        windowManager.bringToFront(keep.id);

        const picker = new TestWindow({
            id: `manager-test-picker-${nextTestId++}`,
            windowType: "symbolpicker",
        });
        picker.allowMultipleInstances = true;
        windowManager.open(picker);
        openedIds.push(picker.id);

        windowManager.bringToFront(keep.id);

        expect(keep.zIndex).toBeLessThan(picker.zIndex);
        expect(picker.zIndex).toBeGreaterThanOrEqual(Z_LAYERS.modal);
    });

    it("keeps a dialog in the reserved band through normalization", () => {
        const normal = openTestWindow();
        const dialog = new TestWindow({
            id: `manager-test-dialog-normalize-${nextTestId++}`,
            windowType: "dialog",
        });
        dialog.allowMultipleInstances = true;
        windowManager.open(dialog);
        openedIds.push(dialog.id);

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (windowManager as any)._nextZIndex = MAX_SAFE_WINDOW_Z_INDEX + 1;
        windowManager.bringToFront(normal.id);

        expect(dialog.zIndex).toBeGreaterThanOrEqual(Z_LAYERS.modal);
    });

    it("keeps the focus order of two keep-above windows through normalization", () => {
        const normal = openTestWindow();
        const first = openTestWindow();
        const second = openTestWindow();
        first.isKeepAbove = true;
        second.isKeepAbove = true;
        windowManager.bringToFront(first.id);
        windowManager.bringToFront(second.id);

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (windowManager as any)._nextZIndex = MAX_SAFE_WINDOW_Z_INDEX + 1;
        windowManager.bringToFront(normal.id);

        expect(second.zIndex).toBeGreaterThan(first.zIndex);
        expect(first.zIndex).toBeGreaterThanOrEqual(
            Z_LAYERS.windowKeepAbove,
        );
    });

    it("preserves the keep-above band when the counter is normalized", () => {
        const normal = openTestWindow();
        const keep = openTestWindow();
        keep.isKeepAbove = true;
        windowManager.bringToFront(keep.id);

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (windowManager as any)._nextZIndex = MAX_SAFE_WINDOW_Z_INDEX + 1;
        windowManager.bringToFront(normal.id);

        expect(keep.zIndex).toBeGreaterThanOrEqual(Z_LAYERS.windowKeepAbove);
        expect(keep.zIndex).toBeLessThan(Z_LAYERS.modal);
        expect(normal.zIndex).toBeLessThan(Z_LAYERS.windowDock);
        expect(keep.zIndex).toBeGreaterThan(normal.zIndex);
    });
});

describe("WindowManager.openAcademy (FEAT-0045)", () => {
    afterEach(() => {
        windowManager.close("academy");
    });

    it("focuses the existing academy window instead of duplicating it on a second call", async () => {
        await windowManager.openAcademy();
        const firstCount = windowManager.windows.filter(
            (w) => w.windowType === "academy",
        ).length;
        await windowManager.openAcademy();
        const secondCount = windowManager.windows.filter(
            (w) => w.windowType === "academy",
        ).length;

        expect(firstCount).toBe(1);
        expect(secondCount).toBe(1);
    });

    it("is closeable via its fixed 'academy' id", async () => {
        await windowManager.openAcademy();
        expect(windowManager.isOpen("academy")).toBe(true);

        windowManager.close("academy");
        expect(windowManager.isOpen("academy")).toBe(false);
    });
});

describe("WindowManager capacity limit (FEAT-0050)", () => {
    it("evicts the oldest window once the 20-window cap is hit", () => {
        const wins = Array.from({ length: 20 }, () => openTestWindow());
        expect(windowManager.isOpen(wins[0].id)).toBe(true);

        const w21 = openTestWindow();

        expect(windowManager.isOpen(wins[0].id)).toBe(false);
        expect(windowManager.isOpen(w21.id)).toBe(true);
        expect(windowManager.windows.length).toBe(20);
        openedIds.splice(openedIds.indexOf(wins[0].id), 1);
    });

    it("does not evict the currently focused window even if it is the oldest", () => {
        const wins = Array.from({ length: 20 }, () => openTestWindow());
        // Re-focus the oldest window -- bringToFront() changes its zIndex
        // but not its position in the manager's internal list, so a naive
        // "evict index 0" strategy would still pick it even though it's the
        // one currently in front.
        windowManager.bringToFront(wins[0].id);

        const w21 = openTestWindow();

        expect(windowManager.isOpen(wins[0].id)).toBe(true);
        expect(windowManager.isOpen(w21.id)).toBe(true);
        openedIds.splice(openedIds.indexOf(wins[0].id), 1);
        windowManager.close(wins[0].id);
    });
});

describe("WindowManager news window limit (max 6 simultaneously)", () => {
    function openTestNewsWindow() {
        const win = new TestWindow({
            id: `news-test-window-${nextTestId++}`,
            windowType: "iframe",
            storageKey: "news_article",
        });
        win.allowMultipleInstances = true;
        windowManager.open(win);
        openedIds.push(win.id);
        return win;
    }

    it("evicts the oldest/bottom news window when a 7th news window is opened", () => {
        const newsWins = Array.from({ length: 6 }, () => openTestNewsWindow());
        expect(newsWins.every(w => windowManager.isOpen(w.id))).toBe(true);

        const seventhNews = openTestNewsWindow();

        // Oldest news window (newsWins[0]) should have been closed
        expect(windowManager.isOpen(newsWins[0].id)).toBe(false);
        expect(windowManager.isOpen(seventhNews.id)).toBe(true);
        const openNews = windowManager.windows.filter(w => w.windowType === "iframe");
        expect(openNews.length).toBe(6);
    });
});

describe("WindowManager z-index stays inside the 'window' layer (FEAT-0050)", () => {
    it("assigns a floating window a zIndex inside [Z_LAYERS.window, Z_LAYERS.windowDock)", () => {
        const w1 = openTestWindow();

        expect(w1.zIndex).toBeGreaterThanOrEqual(Z_LAYERS.window);
        expect(w1.zIndex).toBeLessThan(Z_LAYERS.windowDock);
    });

    it("normalizes back inside the layer once the counter approaches the unsafe ceiling", () => {
        const w1 = openTestWindow();
        const w2 = openTestWindow();

        // Force the shared counter to the edge documented in zLayers.ts's
        // own comment (MAX_SAFE_WINDOW_Z_INDEX must stay below
        // Z_LAYERS.windowDock) rather than looping bringToFront() ~989,000
        // times to reach it for real.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (windowManager as any)._nextZIndex = MAX_SAFE_WINDOW_Z_INDEX + 1;

        windowManager.bringToFront(w2.id);

        expect(w2.zIndex).toBeGreaterThanOrEqual(Z_LAYERS.window);
        expect(w2.zIndex).toBeLessThan(Z_LAYERS.windowDock);
        // Relative order survives the reset: the window not just brought to
        // front stays behind the one that was.
        expect(w2.zIndex).toBeGreaterThan(w1.zIndex);
    });
});

describe("WindowManager.isOpen (FEAT-0050)", () => {
    it("returns false for an id that matches no open window, without throwing", () => {
        // The failure mode behind FEAT-0044's dead windowManager.isOpen("academy")
        // branch: calling isOpen() with an id nothing currently open has.
        expect(() => windowManager.isOpen("does-not-exist")).not.toThrow();
        expect(windowManager.isOpen("does-not-exist")).toBe(false);
    });

    it("returns true once a window with that id is open, false after it closes", () => {
        const w1 = openTestWindow();
        expect(windowManager.isOpen(w1.id)).toBe(true);

        windowManager.close(w1.id);
        openedIds.splice(openedIds.indexOf(w1.id), 1);

        expect(windowManager.isOpen(w1.id)).toBe(false);
    });
});

describe("WindowManager.saveSession (FEAT-0050)", () => {
    afterEach(() => {
        vi.useRealTimers();
        sessionStorage.removeItem("cachy_open_windows");
    });

    it("debounces: nothing is written until SAVE_DEBOUNCE_MS has passed", () => {
        vi.useFakeTimers();
        sessionStorage.removeItem("cachy_open_windows");

        const w1 = openTestWindow();
        expect(sessionStorage.getItem("cachy_open_windows")).toBeNull();

        vi.advanceTimersByTime(SAVE_DEBOUNCE_MS + 10);

        const saved = sessionStorage.getItem("cachy_open_windows");
        expect(saved).not.toBeNull();
        const parsed = JSON.parse(saved!) as { id: string }[];
        expect(parsed.some((w) => w.id === w1.id)).toBe(true);
    });

    it("collapses several rapid opens into a single pending timer, not one per open", () => {
        // Counting sessionStorage.setItem calls directly is fragile here --
        // other suites in this file open/close windows using real timers
        // whose saves can still be in flight when this test's fake-timer
        // window starts. Asserting on the pending-timer count instead tests
        // the actual debounce mechanism (each saveSession() call clears the
        // previous timer before scheduling a new one) without depending on
        // what else is mid-flight.
        vi.useFakeTimers();
        const before = vi.getTimerCount();

        openTestWindow();
        const afterOne = vi.getTimerCount();
        openTestWindow();
        openTestWindow();
        const afterThree = vi.getTimerCount();

        // Opening the first window adds exactly one new pending timer (its
        // debounced save); opening two more must not add two more on top --
        // each call cancels the previous save's timer before scheduling its
        // own.
        expect(afterOne).toBe(before + 1);
        expect(afterThree).toBe(afterOne);
    });
});

describe("WindowManager resize handling (BUG-0043)", () => {
    it("calls handleViewportResize on every open window when the viewport resizes", () => {
        const w1 = openTestWindow();
        const w2 = openTestWindow();

        const spy1 = vi.spyOn(w1, "handleViewportResize");
        const spy2 = vi.spyOn(w2, "handleViewportResize");

        window.dispatchEvent(new Event("resize"));

        expect(spy1).toHaveBeenCalledTimes(1);
        expect(spy2).toHaveBeenCalledTimes(1);
    });

    it("does not call handleViewportResize on a window after it is closed", () => {
        const w1 = openTestWindow();
        const spy = vi.spyOn(w1, "handleViewportResize");

        windowManager.close(w1.id);
        openedIds.splice(openedIds.indexOf(w1.id), 1);

        window.dispatchEvent(new Event("resize"));

        expect(spy).not.toHaveBeenCalled();
    });

    it("registers exactly one 'resize' listener regardless of how many windows are open", () => {
        // windowManager is a singleton constructed once at module load, so
        // its own registration already happened; what this guards against
        // is a per-window registration creeping back in (BUG-0043's actual
        // defect). Opening several windows must add zero further
        // window-level 'resize' listeners -- WindowBase.test.ts proves that
        // constructing a WindowBase adds none, and this proves opening one
        // through the manager doesn't either.
        const addEventListenerSpy = vi.spyOn(window, "addEventListener");
        const before = addEventListenerSpy.mock.calls.filter(
            (call) => call[0] === "resize",
        ).length;

        openTestWindow();
        openTestWindow();
        openTestWindow();

        const after = addEventListenerSpy.mock.calls.filter(
            (call) => call[0] === "resize",
        ).length;
        expect(after).toBe(before);

        addEventListenerSpy.mockRestore();
    });
});

describe("WindowManager.bringToFront keeps modal dialogs open (BUG-0422)", () => {
    it("lets a closeOnBlur modal and a dialog coexist when focus moves between them", () => {
        // windowType 'modal' through the real registry: closeOnBlur on,
        // like the chip dialogs a policy confirm opens above.
        const modal = new TestWindow({ id: "manager-modal-probe", windowType: "modal" });
        modal.allowMultipleInstances = true;
        windowManager.open(modal);
        openedIds.push(modal.id);
        const dialog = openTestWindow();

        windowManager.bringToFront(dialog.id);

        // Fails before the fix: bringToFront() swept every other closeOnBlur
        // window, so opening a policy confirm killed the chip dialog beneath
        // it and the confirm died unseen in the wake.
        expect(windowManager.isOpen(modal.id)).toBe(true);
        expect(windowManager.isOpen(dialog.id)).toBe(true);
    });

    it("still closes a closeOnBlur settings window when focus moves away", () => {
        const settings = new TestWindow({ id: "manager-settings-probe", windowType: "settings" });
        settings.allowMultipleInstances = true;
        windowManager.open(settings);
        openedIds.push(settings.id);
        const other = openTestWindow();

        windowManager.bringToFront(other.id);

        // The settings pane documents auto-close on blur; only modal
        // dialogs are exempt from the sweep.
        expect(windowManager.isOpen(settings.id)).toBe(false);
        expect(windowManager.isOpen(other.id)).toBe(true);
        openedIds.splice(openedIds.indexOf(settings.id), 1);
    });
});

/**
 * FEAT-0389 -- the Super-Alert panel is the one window that is dismissible by
 * Escape without being dismissible by a click elsewhere.
 *
 * Those two properties usually travel together (WindowManager reuses
 * `closeOnBlur` as its definition of "dismissible"), and this panel
 * deliberately breaks them apart: a click on the chart beside it must not
 * close it, because reading the chart is the whole reason it is not a modal.
 * The exception is a named window type in the handler, so a test that only
 * covered `closeOnBlur` would not notice it disappearing.
 */
describe("WindowManager Escape and the alert side panel (FEAT-0389)", () => {
    function openAlertPanelWindow() {
        const win = new TestWindow({
            id: `alert-panel-${nextTestId++}`,
            windowType: "alertpanel",
        });
        windowManager.open(win);
        openedIds.push(win.id);
        return win;
    }

    it("closes on Escape even though a click elsewhere must not close it", () => {
        const panel = openAlertPanelWindow();

        // The premise. If this ever flips to true the panel has become an
        // ordinary dismissible window and the chart-click guarantee is gone,
        // which is a different bug than the one below.
        expect(panel.closeOnBlur).toBe(false);

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

        expect(windowManager.isOpen(panel.id)).toBe(false);
        openedIds.splice(openedIds.indexOf(panel.id), 1);
    });

    it("leaves a minimized panel alone, the same as any other window", () => {
        const panel = openAlertPanelWindow();
        panel.isMinimized = true;

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

        expect(windowManager.isOpen(panel.id)).toBe(true);
    });

    it("does not take a plain window with it", () => {
        const bystander = openTestWindow();
        const panel = openAlertPanelWindow();

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

        expect(windowManager.isOpen(panel.id)).toBe(false);
        expect(windowManager.isOpen(bystander.id)).toBe(true);
        openedIds.splice(openedIds.indexOf(panel.id), 1);
    });
});

/**
 * BUG-0667 -- a modal opened *inside* a window must not take that window
 * with it.
 *
 * `bringToFront()` sweeps every other `closeOnBlur` window, which is how a
 * settings pane documents its own dismissal: click elsewhere, it closes.
 * Registering a modal is not a click elsewhere, and neither is clicking the
 * dialog itself. The account-switch confirm (FEAT-0026) is mounted from
 * inside the settings pane, whose registry entry carries `closeOnBlur`, so
 * the sweep closed the pane in the same tick that registered the dialog —
 * and, before the second half of this fix, again on the first pointer-down
 * inside the dialog. Unmounting the pane unmounts the dialog with it, so a
 * trader who clicked "Make active" on a second account saw no dialog and no
 * switch, or saw it and lost it on the way to Confirm.
 */
describe("WindowManager keeps the window a modal was opened from (BUG-0667)", () => {
    /** Production shapes: an id-carrying settings window, a modal. */
    function openSettingsHost() {
        const settings = new TestWindow({ id: "settings", windowType: "settings" });
        windowManager.open(settings);
        openedIds.push(settings.id);
        return settings;
    }

    /**
     * No explicit id, like `ModalFrameWindow`. The registry gives the `modal`
     * type `allowMultipleInstances: true`, so `WindowBase` does *not* pin the
     * id to the windowType and each dialog carries a generated one — which is
     * exactly why the exemption keys on `windowType` and not on an id.
     */
    function openModalFromHost() {
        const modal = new TestWindow({ windowType: "modal" });
        windowManager.open(modal);
        openedIds.push(modal.id);
        return modal;
    }

    it("leaves the settings pane open when a modal registers inside it", () => {
        const settings = openSettingsHost();

        const modal = openModalFromHost();

        // Fails before the fix: the sweep closed the settings pane, which
        // unmounted the dialog that had just been registered.
        expect(windowManager.isOpen(settings.id)).toBe(true);
        expect(windowManager.isOpen(modal.id)).toBe(true);
    });

    it("leaves it open when the dialog is clicked, not only when it opens", () => {
        // `WindowFrame` calls `bringToFront(win.id)` on every pointer-down, so
        // the registration exemption alone was not enough: the first click on
        // Confirm swept the host and unmounted the dialog before the click
        // could land. This is the shape of the reported symptom one
        // interaction later, and nothing else in the suite reaches it.
        const settings = openSettingsHost();
        const modal = openModalFromHost();

        windowManager.bringToFront(modal.id);

        expect(windowManager.isOpen(settings.id)).toBe(true);
        expect(windowManager.isOpen(modal.id)).toBe(true);
    });

    it("stacks the modal above the pane that opened it", () => {
        const settings = openSettingsHost();

        const modal = openModalFromHost();

        // Otherwise the dialog renders behind the pane it belongs to.
        expect(modal.zIndex).toBeGreaterThan(settings.zIndex);
    });

    it("stacks it above the pane even when the pane is maximized", () => {
        // `WindowFrame` renders `isMaximized ? maximizedZIndex : zIndex`, and
        // `maximizedZIndex` sits at Z_LAYERS.windowMax (~1_020_000). A plain
        // counter z-index (~11_000) put the dialog behind a maximized pane —
        // which is the reported symptom on any viewport narrow enough for the
        // pane to maximize itself (`isResponsive`, breakpoint 768).
        const settings = openSettingsHost();
        settings.isMaximized = true;
        settings.refreshMaximizedZIndex();

        const modal = openModalFromHost();

        expect(modal.zIndex).toBeGreaterThan(settings.maximizedZIndex);
    });

    it("still closes a settings pane when focus moves to a plain window", () => {
        // The sweep itself must survive: only a modal taking focus is exempt,
        // because a modal is a blocking task rather than the user moving on.
        const settings = openSettingsHost();
        const other = openTestWindow();

        windowManager.bringToFront(other.id);

        expect(windowManager.isOpen(settings.id)).toBe(false);
        expect(windowManager.isOpen(other.id)).toBe(true);
        openedIds.splice(openedIds.indexOf(settings.id), 1);
    });
});

describe("BUG-0711 — a chart window's timeframe is persisted on change", () => {
    function savedTimeframe(symbol: string): string | undefined {
        const saved = JSON.parse(
            sessionStorage.getItem("cachy_open_windows") ?? "[]",
        ) as Array<{ type: string; symbol?: string; timeframe?: string }>;
        return saved.find(
            (item) => item.type === "chart" && item.symbol === symbol,
        )?.timeframe;
    }

    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
        sessionStorage.removeItem("cachy_open_windows");
    });

    it("writes the changed timeframe without another window action", () => {
        vi.useFakeTimers();
        const win = new ChartWindow("PERSIST-TEST", { timeframe: "15m" });
        windowManager.open(win);

        try {
            // The open-save must already carry the restored timeframe, and the
            // change must not need another window action to be written.
            vi.advanceTimersByTime(SAVE_DEBOUNCE_MS + 1);
            expect(savedTimeframe("PERSIST-TEST")).toBe("15m");

            win.timeframe = "5m";
            expect(savedTimeframe("PERSIST-TEST")).toBe("15m"); // still debounced

            vi.advanceTimersByTime(SAVE_DEBOUNCE_MS + 1);
            expect(savedTimeframe("PERSIST-TEST")).toBe("5m");
        } finally {
            windowManager.close(win.id);
        }
    });

    it("flushes a pending timeframe change on beforeunload", () => {
        vi.useFakeTimers();
        const win = new ChartWindow("PERSIST-UNLOAD", { timeframe: "15m" });
        windowManager.open(win);

        try {
            vi.advanceTimersByTime(SAVE_DEBOUNCE_MS + 1);
            expect(savedTimeframe("PERSIST-UNLOAD")).toBe("15m");

            win.timeframe = "5m";
            // No timer advance: the reload path has to flush it.
            window.dispatchEvent(new Event("beforeunload"));
            expect(savedTimeframe("PERSIST-UNLOAD")).toBe("5m");
        } finally {
            windowManager.close(win.id);
        }
    });

    it("does not throw when session storage is blocked", () => {
        const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        const storage = vi
            .spyOn(window, "sessionStorage", "get")
            .mockImplementation(() => {
                throw new DOMException("blocked", "SecurityError");
            });

        // A timeframe change must still update the chart when the browser
        // refuses storage access; only the persistence is lost.
        expect(() => windowManager.requestSessionSave()).not.toThrow();
        expect(errorSpy).toHaveBeenCalledWith(
            expect.stringContaining("Failed to schedule window session save"),
            expect.any(DOMException),
        );

        storage.mockRestore();
    });
});

describe("FEAT-0770 — apply-now target", () => {
    it("remembers the most recently focused window, not the first one", () => {
        const first = openTypedWindow("chart");
        const second = openTypedWindow("chart");

        windowManager.bringToFront(first.id);
        windowManager.bringToFront(second.id);

        expect(windowManager.lastActiveWindow).toBe(second);

        windowManager.bringToFront(first.id);
        expect(windowManager.lastActiveWindow).toBe(first);
    });

    it("ignores the settings window", () => {
        const chart = openTypedWindow("chart");
        windowManager.bringToFront(chart.id);

        // Open the editor while the chart still exists: focusing it must not
        // make the editor itself the target of an "Apply now".
        const settings = openTypedWindow("settings");
        expect(windowManager.isOpen(settings.id)).toBe(true);

        expect(windowManager.lastActiveWindow).toBe(chart);
    });

    it("stays null until a non-settings window has been focused", () => {
        const settings = openTypedWindow("settings");

        windowManager.bringToFront(settings.id);

        expect(windowManager.lastActiveWindow).toBeNull();
    });

    it("returns null once the remembered window is closed", () => {
        const chart = openTypedWindow("chart");
        windowManager.bringToFront(chart.id);

        windowManager.close(chart.id);
        openedIds.splice(openedIds.indexOf(chart.id), 1);

        expect(windowManager.lastActiveWindow).toBeNull();
    });
});

describe("FEAT-0770 — re-stacking and the apply target", () => {
    it("moves a window between bands without moving focus", () => {
        const chart = openTypedWindow("chart");
        const other = openTypedWindow("chart");
        windowManager.bringToFront(other.id);

        chart.isKeepAbove = true;
        windowManager.restack(chart.id);

        expect(chart.zIndex).toBeGreaterThanOrEqual(Z_LAYERS.windowKeepAbove);
        // A re-stack must not steal focus: the button lives in another window.
        expect(chart.isFocused).toBe(false);
        expect(other.isFocused).toBe(true);

        chart.isKeepAbove = false;
        windowManager.restack(chart.id);

        expect(chart.zIndex).toBeLessThan(Z_LAYERS.windowKeepAbove);
    });

    it("ignores a modal when remembering the apply target", () => {
        const chart = openTypedWindow("chart");
        const modal = openTypedWindow("modal");

        windowManager.bringToFront(chart.id);
        windowManager.bringToFront(modal.id);

        // A modal is not a rule target; it must not displace the window the
        // user was working in, or cancelling it would leave the action dead.
        expect(windowManager.lastActiveWindow).toBe(chart);

        windowManager.close(modal.id);
        openedIds.splice(openedIds.indexOf(modal.id), 1);

        expect(windowManager.lastActiveWindow).toBe(chart);
    });
});
