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

/*
  Copyright (C) 2026 MYDCT
  Singleton Window Manager for Reactive UI Stacking
*/

import type { WindowBase } from "./WindowBase.svelte";
import { Z_LAYERS, WINDOW_STACK_Z_SPAN } from "./zLayers";
import { isReservedBandWindow } from "./windowBands";
import { isRuleTarget } from "./windowRules";
import { WINDOW_SWITCHER_CLASS } from "./windowSwitcher";
import { registerWindowSessionPort } from "./windowSessionPort";
import { ModalWindow } from "./implementations/ModalWindow.svelte";
import { IframeWindow } from "./implementations/IframeWindow.svelte";
// ChartWindow and ChannelWindow are imported dynamically in createFromData 
// to avoid circular dependencies during initialization.

const BASE_Z_INDEX = 11000;
const MAX_SAFE_Z_INDEX = 1000000;
/**
 * Height of the reserved modal band (`Z_LAYERS.modal`). Modals are few and
 * short-lived, and this keeps their ordinals clear of `Z_LAYERS.toast` above
 * them however long a session runs.
 */
const MODAL_Z_SPAN = 1000;

/**
 * Windows that own the reserved top band and must stay above keep-above
 * windows: a blocking modal, a promise dialog (alert/confirm/prompt) and the
 * promise-based symbol picker. The band is shared with modals even though,
 * unlike modals, dialogs and pickers are not exempt from the close-on-blur
 * sweep; keeping a confirm behind a keep-above journal or alert panel would
 * make it unanswerable (FEAT-0742).
 */
function usesReservedBand(win: WindowBase): boolean {
    return isReservedBandWindow(win.windowType);
}
// Shared with WindowFrame.svelte's own geometry-save debounce (BUG-0042) so
// there is one save cadence for window state, not two independent ones.
export const SAVE_DEBOUNCE_MS = 500;

// Shape of a window's serialized session-storage entry, as read back by
// createFromData() below. Wider than WindowSerializedState since each
// window type's own serialize() adds its own extra fields (symbol,
// timeframe, url) that this factory needs to read back out.
interface SerializedWindowData {
    type?: string;
    id?: string;
    title?: string;
    symbol?: string;
    timeframe?: string;
    url?: string;
}

/**
 * WindowManager is a singleton class that manages the lifecycle, stacking order,
 * and visibility of all windows in the application.
 */
class WindowManager {
    /** Reactive list of all currently open window instances. */
    private _windows = $state<WindowBase[]>([]);

    /**
     * FEAT-0770 — the last focused window that can carry a rule.
     *
     * `isRuleTarget` decides that, which excludes the settings editor and the
     * reader/content types. The editor matters most: it hosts the rules UI, so
     * by the time a user presses "Apply now" the focused window *is* the
     * editor. Tracking the last other one keeps the action meaning "apply to
     * the window I was working in" instead of "apply to the editor".
     */
    private _lastActiveWindowId = $state<string | null>(null);
    /** Internal counter for global stacking order. Incremented on every focus event. */
    private _nextZIndex = BASE_Z_INDEX;
    /**
     * Monotonic ordinal inside the keep-above band (FEAT-0742). A per-band
     * counter keeps focus order intact across the global counter's growth;
     * normalizeZIndices() rewrites it before it reaches the band's span.
     */
    private _nextKeepAboveOrdinal = 0;
    /** Monotonic "most recently focused" sequence for the keyboard switcher. */
    private _nextFocusOrder = 0;
    /** Timer for debounced session saving. */
    private _saveSessionTimer: ReturnType<typeof setTimeout> | null = null;

    constructor() {
        // Automatic rehydration from session storage if available
        if (typeof window !== 'undefined') {
            setTimeout(() => this.rehydrate(), 100);

            // Global Mouse Listener: Detects clicks on the "background" to deselect/close windows.
            window.addEventListener('mousedown', (e) => {
                const target = e.target as HTMLElement;

                // Ignore clicks originating inside any window.
                if (target.closest('.window-frame')) return;

                // Ignore clicks on main UI components (identified by .glass-panel).
                if (target.closest('.glass-panel')) return;

                // The keyboard window switcher is an overlay, not empty space.
                if (target.closest(`.${WINDOW_SWITCHER_CLASS}`)) return;

                // If we reach here, the click happened in the "empty space" behind the UI.
                this.handleBackgroundClick();
            });

            window.addEventListener('beforeunload', () => {
                if (this._saveSessionTimer) {
                    clearTimeout(this._saveSessionTimer);
                    this._performSaveSession();
                }
            });

            // One shared listener for every open window instead of one per
            // instance (BUG-0043) -- re-applies responsive rules and
            // re-clamps geometry so a window can't be left off-screen after
            // the viewport shrinks.
            window.addEventListener('resize', () => {
                for (const win of this._windows) {
                    win.handleViewportResize();
                }
            });

            // Escape closes the topmost dismissible window. No window type
            // had this before FEAT-0044 -- ModalFrame's own overlay used to
            // handle it locally, but only when that overlay happened to hold
            // focus, which nothing arranged. Reuses closeOnBlur rather than
            // adding a separate flag: a window that closes when you click
            // elsewhere is, by the same definition, dismissible by Escape.
            //
            // The alert side panel is `closeOnBlur: false` on purpose (a
            // background click on the chart must not dismiss it, FEAT-0389)
            // but still needs to be Escape-dismissible -- so it's named here
            // explicitly rather than folded into closeOnBlur.
            window.addEventListener('keydown', (e) => {
                if (e.key !== 'Escape') return;
                const dismissible = this._windows.filter(
                    w => (w.closeOnBlur || w.windowType === 'alertpanel') && !w.isMinimized
                );
                if (dismissible.length === 0) return;
                const topmost = dismissible.reduce((a, b) => a.zIndex > b.zIndex ? a : b);
                this.close(topmost.id);
            });
        }
    }

    /**
     * Persists the current list of open windows to session storage.
     * Debounced to prevent race conditions and excessive writes.
     */
    private saveSession() {
        if (typeof sessionStorage === 'undefined') return;

        if (this._saveSessionTimer) {
            clearTimeout(this._saveSessionTimer);
        }

        this._saveSessionTimer = setTimeout(() => {
            this._performSaveSession();
            this._saveSessionTimer = null;
        }, SAVE_DEBOUNCE_MS);
    }

    /**
     * Persist the session after a change that a window serializes but does not
     * trigger open()/close() for — a chart window's timeframe (BUG-0711).
     * Debounced through the same timer as the lifecycle saves; meaningful only
     * for a window already registered via open().
     */
    requestSessionSave() {
        try {
            this.saveSession();
        } catch (e) {
            // Blocked storage (privacy mode, opaque origin) must not break the
            // action that changed the state.
            console.error("Failed to schedule window session save:", e);
        }
    }

    /**
     * Internal method to execute the session save logic.
     */
    private _performSaveSession() {
        try {
            const openWindows = this._windows
                .filter(w => w.windowType !== 'dialog') // Don't persist temporary alerts
                .map(w => w.serialize());
            sessionStorage.setItem('cachy_open_windows', JSON.stringify(openWindows));
        } catch (e) {
            console.error("Failed to save window session:", e);
        }
    }

    /**
     * Attempts to recreate windows from the last browser session (tab reload).
     */
    private async rehydrate() {
        if (typeof sessionStorage === 'undefined') return;
        try {
            const saved = sessionStorage.getItem('cachy_open_windows');
            if (saved) {
                let data: unknown[];
                try {
                    data = JSON.parse(saved);
                } catch (parseError) {
                    console.error("Corrupt session data found. Clearing session storage.", parseError);
                    sessionStorage.removeItem('cachy_open_windows');

                    return;
                }

                if (!Array.isArray(data)) {
                    console.warn("Invalid session data format (not an array). Clearing session.");
                    sessionStorage.removeItem('cachy_open_windows');
                    return;
                }

                const validInstances: WindowBase[] = [];

                // Process each window item individually to prevent total failure
                for (const item of data) {
                    try {
                        const instance = await this.createFromData(item);
                        if (instance) {
                            validInstances.push(instance);
                        } else {
                            console.warn("Failed to recreate window from data (null result):", item);
                        }
                    } catch (itemError) {
                        console.error("Error rehydrating specific window:", item, itemError);
                        // Continue with other windows (fail-safe)
                    }
                }

                // Open all successfully created instances
                for (const instance of validInstances) {
                    this.open(instance);
                }

                // Opening a restored window focuses it, but that is not the
                // user picking a window to work in. Leaving the target set
                // would enable "Apply now" on a guess right after a reload.
                this._lastActiveWindowId = null;
            }
        } catch (e) {
            console.error("Critical failure during window rehydration:", e);
        }
    }

    /**
     * Factory method to create window instances from serialized data.
     */
    private async createFromData(data: unknown): Promise<WindowBase | null> {
        if (!data || typeof data !== 'object') return null;
        const d = data as SerializedWindowData;
        if (!d.type) return null;

        switch (d.type) {
            case 'chart': {
                const { ChartWindow } = await import("./implementations/ChartWindow.svelte");
                // The session JSON is untrusted input; a non-string would
                // become a durable, never-matching timeframe in the window.
                const timeframe = typeof d.timeframe === "string" ? d.timeframe : undefined;
                return new ChartWindow(d.symbol || "BTCUSDT", { timeframe });
            }
            case 'channel': {
                const { ChannelWindow } = await import("./implementations/ChannelWindow.svelte");
                return new ChannelWindow(d.url as string, d.title, d.id);
            }
            case 'iframe':
                return new IframeWindow(d.url as string, d.title as string);
            case 'academy': {
                const { AcademyWindow } = await import("./implementations/AcademyWindow.svelte");
                return new AcademyWindow(d.title);
            }
            default:
                return null;
        }
    }

    /** Returns the current list of managed windows. */
    get windows() {
        return this._windows;
    }

    /**
     * FEAT-0770 — the window "Apply now" targets, or `null` when that window
     * has been closed since it was focused.
     */
    get lastActiveWindow(): WindowBase | null {
        const id = this._lastActiveWindowId;
        return id ? (this._windows.find((w) => w.id === id) ?? null) : null;
    }

    /**
     * Registers and opens a new window instance.
     * @param windowInstance The WindowBase derivative to open.
     */
    open(windowInstance: WindowBase) {
        // 1. Singleton Check: Prevent duplicate opening of the exact same instance by ID.
        const existingById = this._windows.find(w => w.id === windowInstance.id);
        if (existingById) {
            this.bringToFront(existingById.id);
            return;
        }

        // 2. Type-based Singleton Control: Ensure single-instance windows don't duplicate.
        if (!windowInstance.allowMultipleInstances) {
            const existingByType = this._windows.find(
                w => w.windowType === windowInstance.windowType
            );
            if (existingByType) {
                this.bringToFront(existingByType.id);
                return;
            }
        }

        // 3. Global Capacity Management: Prevent excessive memory/DOM usage.
        // 3a. News/Article Window Limit: Maximum 6 news windows open simultaneously.
        const isNewsWindow = (w: WindowBase) => w.windowType === 'iframe';
        if (isNewsWindow(windowInstance)) {
            const openNewsWindows = this._windows.filter(isNewsWindow);
            if (openNewsWindows.length >= 6) {
                // Close the oldest / bottom (lowest z-index) inactive news window
                const candidates = [...openNewsWindows].sort((a, b) => {
                    if (a.isFocused !== b.isFocused) {
                        return a.isFocused ? 1 : -1;
                    }
                    return (a.zIndex ?? 0) - (b.zIndex ?? 0);
                });
                const oldestNews = candidates[0];
                if (oldestNews) {
                    this.close(oldestNews.id);
                }
            }
        }

        // 3b. Global window limit across all windows (Dialogs/Modals excluded)
        const activeWindows = this._windows.filter(w => w.windowType !== 'dialog');
        if (activeWindows.length >= 20) {
            // FIFO strategy: close the oldest window, skipping the
            // currently focused one -- array position tracks insertion
            // order, not focus, so the oldest-inserted window can still be
            // the one the user is actively looking at (FEAT-0050).
            const oldest = activeWindows.find(w => !w.isFocused) ?? activeWindows[0];
            this.close(oldest.id);
        }

        // 4. Registration and activation.
        windowInstance.isMinimized = false;
        this._windows.push(windowInstance);
        // BUG-0667: the sweep decision lives in `bringToFront`, which knows
        // which window is taking focus. Registering a modal used to sweep its
        // host — the settings pane — in the same tick, which unmounted the
        // dialog with it. Every other caller keeps the sweep: focus moving to
        // a plain window is focus the user moved.
        this.bringToFront(windowInstance.id);
        this.saveSession();
    }

    /**
     * Removes a window from the management pool and triggers its destruction.
     * @param id The unique ID of the window to close.
     */
    close(id: string) {
        const win = this._windows.find(w => w.id === id);
        if (win) {
            if (typeof win.destroy === 'function') {
                win.destroy();
            }
            this._windows = this._windows.filter(w => w.id !== id);
            // FEAT-0770: the apply target is this window. Clearing it here
            // keeps the stored id truthful instead of relying on the getter's
            // "not found" fallback for the rest of the session.
            if (this._lastActiveWindowId === id) this._lastActiveWindowId = null;
            this.saveSession();
        }
    }

    /**
     * Toggles a window's open state by ID.
     * 
     * Enhanced UX: If the window is currently minimized, the first toggle 
     * click will RESTORE it to the front instead of closing it.
     * 
     * @param id Unique identifier.
     * @param createFn Closure to instantiate the window if it's currently closed.
     */
    toggle(id: string, createFn: () => WindowBase) {
        const existing = this._windows.find(w => w.id === id);

        if (existing) {
            // As requested: Close the window regardless of whether it is minimized or open.
            this.close(id);
        } else {
            // Not open yet, instantiate and register.
            // windowInstance will restore its persistence state (e.g. isMinimized) in constructor.
            this.open(createFn());
        }
    }

    /** Checks if a window with the given ID is currently active. */
    isOpen(id: string) {
        return this._windows.some(w => w.id === id);
    }

    /**
     * Utility for quick modal creation.
     * `component`/`options` stay untyped here because they're forwarded
     * verbatim into ModalWindow's own constructor, which is `any`-typed for
     * the same reason WindowBase's abstract `component` getter is (see
     * that getter's comment): the set of possible Svelte components a modal
     * can host is heterogeneous enough that a proper union isn't worth it.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    openModal(component: any, title: string, options: any = {}) {
        this.open(new ModalWindow(component, title, options));
    }

    /**
     * Utility for external content integration.
     * `options` forwards verbatim into IframeWindow's own `any`-typed
     * constructor options, same reasoning as openModal() above.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    openIframe(url: string, title: string, options: any = {}) {
        this.open(new IframeWindow(url, title, options));
    }

    /**
     * Opens (or focuses, if already open) the Trading Academy window
     * (FEAT-0045). Dynamically imported like ChartWindow/ChannelWindow
     * above, not statically like ModalWindow/IframeWindow -- AcademyWindow
     * pulls in AcademyContent and its pattern-browsing views, heavier than
     * this module should carry at initialization time.
     */
    async openAcademy() {
        const { AcademyWindow } = await import("./implementations/AcademyWindow.svelte");
        this.open(new AcademyWindow());
    }

    /** Calculates the relative position of a minimized window within the docking bar. */
    getMinimizedIndex(id: string): number {
        return this._windows
            .filter(w => w.isMinimized)
            .findIndex(w => w.id === id);
    }

    /**
     * Updates stacking order and focus state.
     * Brings the specified window to the visual front.
     *
     * A **modal** takes focus without dismissing anything: it is a blocking
     * task on top of the window it was opened from, not the user moving on to
     * another window. BUG-0422 stopped a modal from *being* swept; sweeping
     * its host when the modal takes focus is the same defect seen from the
     * other side — the account-switch confirm closed the settings pane that
     * mounted it and unmounted itself before the trader could press Confirm
     * (BUG-0667). So the default is "sweep unless the window taking focus is
     * a modal"; `sweepCloseOnBlur` overrides that reading if a caller ever
     * needs to.
     *
     * Modals and promise dialogs also render in their own reserved band
     * (`Z_LAYERS.modal`, above every ordinary window including a maximized
     * one). A counter z-index let a maximized settings pane (≈1_020_000) draw
     * over a compact dialog (~11_000) — the reported symptom on a viewport
     * narrow enough for the pane to maximize itself.
     *
     * FEAT-0742 adds a second reserved band: a window with `isKeepAbove` takes
     * an ordinal in `Z_LAYERS.windowKeepAbove`, so focusing an ordinary window
     * can never draw over it, while modals stay above it. A keep-above window
     * renders that manager ordinal even while maximized, so the band has one
     * focus sequence.
     */
    bringToFront(id: string, options: { sweepCloseOnBlur?: boolean } = {}) {
        const win = this._windows.find(w => w.id === id);
        if (win) {
            // FEAT-0770: remember the window the user was actually working in.
            // The editor is excluded by WINDOW_RULE_TYPES itself.
            if (isRuleTarget(win.windowType)) {
                this._lastActiveWindowId = win.id;
            }
            this.restack(id);

            // Handle focus synchronization.
            // Close transient windows if another window takes focus -- but
            // never a modal dialog (BUG-0422). A modal is a blocking task
            // with a draft (chip dialogs, Academy, TpSlEdit); closing it
            // because focus moved destroys unconfirmed work in silence. That
            // is exactly what killed the policy confirm flow: the confirm
            // dialog opened above the still-open chip dialog, the sweep
            // closed the chip dialog mid-gesture, and the confirm died unseen
            // in the wake while its promise never settled. Click-outside and
            // Escape dismissal are unaffected -- they never went through here.
            //
            // BUG-0667: the same reasoning applies to the window a modal takes
            // focus *from*. See the method comment.
            if (options.sweepCloseOnBlur ?? win.windowType !== "modal") {
                this._windows.filter(w => w.id !== id && w.closeOnBlur && w.windowType !== "modal")
                    .forEach(w => this.close(w.id));
            }

            // 2. Update focus state for remaining windows.
            this._windows.forEach(w => {
                w.isFocused = (w.id === id);
            });
            win.lastFocusOrder = ++this._nextFocusOrder;
        }
    }

    /**
     * FEAT-0770 — re-assigns `id`'s z-index band without touching focus.
     *
     * `bringToFront` combines three jobs: the band, the focus handover and the
     * close-on-blur sweep. A caller that only changed a band flag on a window
     * it is *not* focusing needs the first alone — using `bringToFront` would
     * move focus there and, with the default sweep, close the editor window
     * that hosts the button.
     */
    restack(id: string) {
        const win = this._windows.find(w => w.id === id);
        if (!win) return;

        if (this._nextZIndex > MAX_SAFE_Z_INDEX) {
            this.normalizeZIndices(id);
        }
        const ordinal = this._nextZIndex++;
        if (usesReservedBand(win)) {
            win.zIndex = Z_LAYERS.modal + (ordinal % MODAL_Z_SPAN);
        } else if (win.isKeepAbove) {
            // FEAT-0742: a keep-above window stays above the ordinary counter
            // and the maximized band, but below a modal. Its own monotonic
            // ordinal keeps focus order among keep-above windows; rewrite the
            // band before the ordinal leaves its span.
            if (this._nextKeepAboveOrdinal >= WINDOW_STACK_Z_SPAN) {
                this.normalizeZIndices(id);
            }
            win.zIndex = Z_LAYERS.windowKeepAbove + this._nextKeepAboveOrdinal++;
        } else {
            win.zIndex = ordinal;
        }
        if (win.isMaximized) {
            // .window-frame.maximized binds to maximizedZIndex, not zIndex
            // directly (FEAT-0044) -- refresh it too, or an already-maximized
            // window would keep rendering its old band.
            win.refreshMaximizedZIndex();
        }
    }

    /**
     * Resets Z-Indices for all windows to prevent overflow, preserving relative order.
     * Note: Mutates $state properties in a loop; however, the impact is negligible
     * given the low window count and the high invocation threshold.
     * 
     * @param excludeId Optional ID of a window to skip (usually the one being brought to front).
     */
    private normalizeZIndices(excludeId?: string) {
        // Sort windows by their current Z-Index
        const sorted = [...this._windows].sort((a, b) => a.zIndex - b.zIndex);

        // Reset base counter
        this._nextZIndex = BASE_Z_INDEX;

        // Reassign new sequential Z-Indices. Modals and dialogs keep their own
        // band: the sort puts them last, so reassigning them from BASE_Z_INDEX
        // would drop every dialog back under a maximized window (BUG-0667).
        // FEAT-0742: keep-above windows have their own band too, preserving
        // their relative order while staying above the ordinary counter.
        let modalOrdinal = 0;
        let keepAboveOrdinal = 0;
        for (const win of sorted) {
            if (win.id === excludeId) continue;
            if (usesReservedBand(win)) {
                win.zIndex = Z_LAYERS.modal + modalOrdinal++;
                continue;
            }
            if (win.isKeepAbove) {
                win.zIndex =
                    Z_LAYERS.windowKeepAbove +
                    (keepAboveOrdinal++ % WINDOW_STACK_Z_SPAN);
                continue;
            }
            win.zIndex = this._nextZIndex++;
        }
        // The next keep-above raise continues after the ordinals just handed
        // out; a later overflow normalizes again.
        this._nextKeepAboveOrdinal = keepAboveOrdinal;
    }


    /** Evaluates and closes all windows marked for destruction on background clicks. */
    handleBackgroundClick() {
        this._windows.filter(w => w.closeOnBlur).forEach(w => this.close(w.id));
    }
}

export const windowManager = new WindowManager();

// The controllers in `implementations/` must not import this module: that
// would complete the `ChartWindow <-> WindowManager` cycle the arch ratchet
// freezes. They ask the port instead, and it calls the singleton lazily so a
// spy on either method still intercepts.
registerWindowSessionPort({
    requestSessionSave: () => windowManager.requestSessionSave(),
    close: (id) => windowManager.close(id),
});
