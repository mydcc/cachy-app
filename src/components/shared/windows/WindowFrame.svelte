<!--
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as published by
  the Free Software Foundation, either version 3 of the License, or
  (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->

<!--
  WindowFrame is the primary UI wrapper for all windows in the Cachy application.
  It provides the chrome (header, controls, borders) and handles user interactions 
  such as dragging, resizing, focusing, and state persistence.

  Key Responsibilities:
  - Rendering the window header with titles, icons, and control buttons.
  - Implementing drag-and-drop movement.
  - Implementing multi-directional resizing.
  - Managing stacked Z-indices via WindowManager.
  - Applying visual effects like Glassmorphism and "Burning Borders".
  - Persisting geometry state to LocalStorage.
-->

<script lang="ts">
    import { type Component, untrack } from "svelte";
    import { _ } from "../../../locales/i18n";
    import {
        getCachedWindowView,
        loadWindowView,
    } from "./windowViewLoaders";

    import { windowManager, SAVE_DEBOUNCE_MS } from "../../../lib/windows/WindowManager.svelte";
    import { DEFAULT_WINDOW_FONT_SIZE } from "../../../lib/constants";
    import { computeFittedHeight } from "../../../lib/windows/fitContentHeight";
    import { isReservedBandWindow } from "../../../lib/windows/windowBands";
    import {
        computeSnapGeometry,
        detectSnapZone,
        isTypingTarget,
        nextSnapZone,
        readShellInsets,
    } from "../../../lib/windows/snapping";
    import { snapToWindows } from "../../../lib/windows/windowSnapping";
    import type {
        SnapDirection,
        SnapGeometry,
        SnapInsets,
        SnapZone,
    } from "../../../lib/windows/snapping";
    import { effectsState } from "../../../stores/effects.svelte";
    import { settingsState } from "../../../stores/settings.svelte";
    import type { WindowBase } from "../../../lib/windows/WindowBase.svelte";
    import {
        WINDOW_FONT_MAX,
        WINDOW_FONT_MIN,
        WINDOW_HEADER_HEIGHT,
        WINDOW_ZOOM_MAX,
        WINDOW_ZOOM_MIN,
    } from "../../../lib/windows/WindowBase.svelte";
    import { burn } from "../../../actions/burn";
    import CachyIcon from "../CachyIcon.svelte";
    import Button from "../Button.svelte";

    interface Props {
        /** The logic instance representing this window. contains state and behavioral rules. */
        window: WindowBase;
        /** Extra CSS classes applied to the root .window-frame element (e.g.
         * a caller-specific desktop size preset). Optional, additive. */
        extraClasses?: string;
    }

    let { window: win, extraClasses = "" }: Props = $props();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let lazyViewComponent = $state<Component<any> | null>(null);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let resolvedComponent = $derived<Component<any> | null>(
        win.component ?? getCachedWindowView(win.windowType) ?? lazyViewComponent,
    );

    $effect(() => {
        lazyViewComponent = null;
        if (win.component || getCachedWindowView(win.windowType)) {
            return;
        }
        let cancelled = false;
        void loadWindowView(win.windowType).then((comp) => {
            if (!cancelled) lazyViewComponent = comp;
        });
        return () => {
            cancelled = true;
        };
    });

    /*
     * BUG-0712 — a control at its bound says so instead of accepting a click
     * that the clamp then throws away. The bound comes from the same constant
     * the setter clamps to, and the reason names it, so the label cannot claim
     * a limit the code does not enforce.
     *
     * `aria-disabled`, not `disabled`: the native attribute would drop the
     * button out of the tab order, which is exactly where the reason is needed.
     */
    /*
     * The percentage is the value the trader sees, so it is also the value the
     * bound is judged on: stepping by 0.1 in binary floating point leaves
     * `0.5000000000000001` at the floor, which is `<= 0.5` false while the
     * header already reads 50 %. Comparing the rounded percent is what keeps
     * the control from showing "50 %" and still offering "–".
     */
    let shownZoomPercent = $derived(Math.round(win.zoomLevel * 100));
    let zoomAtMin = $derived(
        shownZoomPercent <= Math.round(WINDOW_ZOOM_MIN * 100),
    );
    let zoomAtMax = $derived(
        shownZoomPercent >= Math.round(WINDOW_ZOOM_MAX * 100),
    );
    let fontAtMin = $derived(win.fontSize <= WINDOW_FONT_MIN);
    let fontAtMax = $derived(win.fontSize >= WINDOW_FONT_MAX);

    let zoomOutLabel = $derived(
        zoomAtMin
            ? $_("windows.aria.zoomOutLimit", {
                  values: { limit: `${Math.round(WINDOW_ZOOM_MIN * 100)}%` },
              })
            : $_("windows.aria.zoomOut"),
    );
    let zoomInLabel = $derived(
        zoomAtMax
            ? $_("windows.aria.zoomInLimit", {
                  values: { limit: `${Math.round(WINDOW_ZOOM_MAX * 100)}%` },
              })
            : $_("windows.aria.zoomIn"),
    );
    let decreaseFontLabel = $derived(
        fontAtMin
            ? $_("windows.aria.decreaseFontLimit", {
                  values: { limit: `${WINDOW_FONT_MIN}px` },
              })
            : $_("windows.aria.decreaseFont"),
    );
    let increaseFontLabel = $derived(
        fontAtMax
            ? $_("windows.aria.increaseFontLimit", {
                  values: { limit: `${WINDOW_FONT_MAX}px` },
              })
            : $_("windows.aria.increaseFont"),
    );

    /**
     * The factor this window's own type tokens read.
     *
     * Guarded rather than a bare division, because the size is restored from
     * storage without the setter's clamp: an out-of-range or non-numeric value
     * would otherwise make this `NaN` — and `NaN` is *set*, so the tokens'
     * `var(…, 1)` fallback could not rescue them, and every sized element in the
     * window would lose its size. A window that never opted into the control
     * reads 1, so nothing scales in it.
     */
    function textScale(size: number, allowed: boolean): number {
        if (!allowed || !Number.isFinite(size) || size <= 0) return 1;
        return size / DEFAULT_WINDOW_FONT_SIZE;
    }

    // --- LOCAL INTERACTION STATE ---
    let isDragging = $state(false);
    let showSettings = $state(false);
    let isResizing = $state(false);
    let snapPreview = $state<SnapGeometry | null>(null);
    let snapZone = $state<SnapZone | null>(null);

    /**
     * A pinned window detaches only after the pointer has genuinely moved.
     * Without this, a plain click on the header would unpin it: the pointer
     * down starts the drag, and the first move would otherwise be the click.
     */
    const DRAG_DETACH_THRESHOLD_PX = 4;
    /** Hover time before focus-follows-mouse raises a window (FEAT-0740). */
    const FOCUS_FOLLOW_DELAY_MS = 120;
    /** Ignore the double-click that can follow a real drag gesture. */
    const DOUBLE_CLICK_AFTER_DRAG_MS = 400;
    let lastDragMovedAt = 0;

    // One-shot content fit (BUG-0411). Bound below; read once when the fit
    // effect runs. fitApplied suppresses the frame's size transition until
    // the single fit lands, so opening never animates. fittedWin keeps the
    // fit to one attempt per window instance (plain let: assigning it must
    // not re-trigger the effect).
    let headerEl: HTMLElement | null = $state(null);
    let contentInnerEl: HTMLElement | null = $state(null);
    let contentEl: HTMLElement | null = $state(null);
    // Outer frame element for chrome measurement (borders + header).
    let frameEl: HTMLElement | null = $state(null);
    let fitApplied = $state(false);
    let fittedWin: object | null = null;
    // Aspect-snap guard (see effect below): at most one correction per size.
    let snappedKey: string | null = null;

    /**
     * Context Menu Observer
     * Closes the right-click settings menu if the user clicks anywhere outside of it.
     */
    $effect(() => {
        if (!showSettings) return;
        const handler = (e: MouseEvent) => {
            const target = e.target as HTMLElement;
            if (
                !target.closest(".cachy-logo") &&
                !target.closest(".window-settings-popup")
            ) {
                showSettings = false;
            }
        };
        document.addEventListener("mousedown", handler);
        return () => document.removeEventListener("mousedown", handler);
    });

    /**
     * Menu keyboard support: Escape closes, ArrowUp/ArrowDown cycle items.
     * The logo button is a real menu button -- it announces itself via aria
     * attributes instead of being a mystery brand icon, and it must be
     * operable without a pointer.
     */
    function onMenuKeydown(e: KeyboardEvent) {
        if (e.key === "Escape") {
            e.stopPropagation();
            showSettings = false;
            return;
        }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const popup = e.currentTarget as HTMLElement;
        const items = Array.from(
            popup.querySelectorAll<HTMLButtonElement>(".menu-item"),
        );
        if (items.length === 0) return;
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const next =
            e.key === "ArrowDown"
                ? items[(index + 1) % items.length]
                : items[(index - 1 + items.length) % items.length];
        next?.focus();
    }

    /** Keyboard activation of the logo button (it has no onclick today --
     *  Enter/Space were dead ends for keyboard users). */
    function onLogoKeydown(e: KeyboardEvent) {
        if (!win.hasContextMenu) return;
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        e.stopPropagation();
        showSettings = !showSettings;
        windowManager.bringToFront(win.id);
    }

    /**
     * Keyboard parity for snapping. The shortcut belongs to the focused
     * window; `handleFocusIn` raises it when a child is focused, and typing
     * targets keep their native Option/Alt+Arrow behaviour.
     *
     * Alt alone is not enough: on Windows and Linux, Alt+ArrowLeft/Right is
     * the browser's back/forward gesture and is not reliably cancelable from a
     * page, so the app modifier is Alt+Shift. A perpendicular arrow refines a half into a
     * corner; an arrow on a corner collapses it back to the half on that axis
     * (FEAT-0738).
     */
    function handleFrameKeydown(e: KeyboardEvent) {
        if (!e.altKey || !e.shiftKey) return;
        const direction: SnapDirection | null =
            e.key === "ArrowLeft"
                ? "left"
                : e.key === "ArrowRight"
                  ? "right"
                  : e.key === "ArrowUp"
                    ? "up"
                    : e.key === "ArrowDown"
                      ? "down"
                      : null;
        if (!direction) return;
        if (isTypingTarget(e.target)) return;
        if (e.repeat) return;
        e.preventDefault();
        e.stopPropagation();
        snapZone = null;
        snapPreview = null;
        const current = win.isPinned ? win.pinSide : "none";
        win.snapToSide(nextSnapZone(current, direction));
    }

    let focusFollowTimer: ReturnType<typeof setTimeout> | null = null;

    /** Clears a pending hover focus and its one-shot global cancel listener. */
    function cancelFocusFollow() {
        if (focusFollowTimer !== null) {
            clearTimeout(focusFollowTimer);
            focusFollowTimer = null;
        }
        window.removeEventListener("pointerdown", cancelFocusFollow, true);
    }

    /**
     * FEAT-0740: the shared precondition for a hover focus. A modal/dialog
     * window owns focus while open, including the non-blocking dashboard
     * cockpit; the conservative gate keeps the feature from raising a window
     * behind that band.
     */
    function isHoverFocusAllowed(): boolean {
        if (!settingsState.focusFollowsMouse) return false;
        if (win.isFocused || win.isMinimized) return false;
        if (document.querySelector(".window-frame.interacting")) return false;
        if (
            windowManager.windows.some(
                (candidate) =>
                    candidate.windowType === "modal" ||
                    candidate.windowType === "dialog",
            )
        ) {
            return false;
        }
        return true;
    }

    /**
     * FEAT-0740: opt-in focus-follows-mouse. A short hover raises and focuses
     * the window, but only for a mouse, never while the user is dragging or a
     * blocking dialog owns focus. The raise must not sweep closeOnBlur
     * windows: hovering is not a deliberate click elsewhere.
     */
    function handlePointerEnter(event: PointerEvent) {
        if (event.pointerType !== "mouse") return;
        // A button held on pointerenter means a gesture started outside this
        // frame (text selection, chart drag, scrollbar). Raising now would
        // steal focus mid-gesture.
        if (event.buttons !== 0) return;
        if (!isHoverFocusAllowed()) return;

        cancelFocusFollow();
        window.addEventListener("pointerdown", cancelFocusFollow, true);
        focusFollowTimer = setTimeout(() => {
            focusFollowTimer = null;
            window.removeEventListener("pointerdown", cancelFocusFollow, true);

            if (document.visibilityState === "hidden") return;
            if (!isHoverFocusAllowed()) return;

            windowManager.bringToFront(win.id, { sweepCloseOnBlur: false });
            frameEl?.focus({ preventScroll: true });
        }, FOCUS_FOLLOW_DELAY_MS);
    }

    function handlePointerLeave() {
        cancelFocusFollow();
    }

    function handleFocusIn() {
        if (!win.isFocused) windowManager.bringToFront(win.id);
    }

    /**
     * One double-click rule for the outer header and the title/logo area.
     * The inner area passes its event so it can stop propagation; the outer
     * does not need to. A drag that actually moved the window suppresses the
     * follow-up double-click: otherwise a 5 px drift during the first click
     * detaches, and the dblclick then maximizes (or re-pins the assistant).
     */
    function handleHeaderDoubleClick(event?: MouseEvent) {
        event?.stopPropagation();
        if (Date.now() - lastDragMovedAt < DOUBLE_CLICK_AFTER_DRAG_MS) return;
        if (win.isMinimized) {
            win.restore();
            windowManager.bringToFront(win.id);
            return;
        }
        if (win.isPinned) {
            win.togglePin();
            return;
        }
        const action = win.resolveDoubleClickAction();
        if (action === "maximize") win.toggleMaximize();
        else if (action === "pin") win.togglePin();
    }

    // Only the focused window owns the shortcut; focusin above makes tabbing
    // into a header button establish that focus without a pointer.
    $effect(() => {
        if (!win.isFocused) return;
        const handler = (e: KeyboardEvent) => handleFrameKeydown(e);
        window.addEventListener("keydown", handler);
        return () => window.removeEventListener("keydown", handler);
    });

    // Turning the setting off cancels the timer and its one-shot listener
    // immediately, not only when the callback re-checks the setting.
    $effect(() => {
        if (!settingsState.focusFollowsMouse) cancelFocusFollow();
    });

    // A pending hover-focus must not survive the frame; remove both the timer
    // and the one-shot global pointerdown cancel listener.
    $effect(() => () => cancelFocusFollow());

    /**
     * Stacking & Focus Management
     * Ensures the window is brought to the front when clicked.
     */
    function handlePointerDown() {
        cancelFocusFollow();
        windowManager.bringToFront(win.id);
    }

    /**
     * Drag-and-Drop Implementation
     * Uses Pointer Capture to allow movement across the entire screen once initiated
     * from the header bar.
     */
    function updateSnapPreview(
        clientX: number,
        clientY: number,
        insets: SnapInsets,
        viewportWidth: number,
        viewportHeight: number,
    ): SnapZone | null {
        const zone = detectSnapZone(
            clientX,
            clientY,
            viewportWidth,
            viewportHeight,
        );
        if (!zone) {
            snapZone = null;
            snapPreview = null;
            return null;
        }
        snapZone = zone;
        snapPreview = computeSnapGeometry(
            zone,
            viewportWidth,
            viewportHeight,
            insets,
            win.minWidth,
            win.minHeight,
        );
        return zone;
    }

    /**
     * Other floating windows are alignment targets, not tiling targets:
     * minimized, modal and dialog windows stay out, and the dragged window
     * never targets itself. The screen-edge preview has priority and skips
     * this pass entirely, so an active edge zone suppresses both axes.
     */
    function updateWindowSnap(
        rawX: number,
        rawY: number,
        insets: SnapInsets,
        viewportWidth: number,
        viewportHeight: number,
    ): void {
        const targets = windowManager.windows
            .filter(
                (candidate) =>
                    candidate.id !== win.id &&
                    !candidate.isMinimized &&
                    candidate.windowType !== "modal" &&
                    candidate.windowType !== "dialog",
            )
            .map((candidate) => ({
                x: candidate.x,
                y: candidate.y,
                width: candidate.width,
                height: candidate.height,
            }));

        const snapped = snapToWindows(
            rawX,
            rawY,
            win.width,
            win.height,
            targets,
            viewportWidth,
            viewportHeight,
            insets,
        );
        win.updatePosition(snapped.x, snapped.y);
    }

    function startDrag(e: PointerEvent, fromPinned = false) {
        if ((e.target as HTMLElement).closest(".window-controls") || (e.target as HTMLElement).closest(".header-controls")) return;

        isDragging = true;
        const target = e.currentTarget as HTMLElement;
        target.setPointerCapture(e.pointerId);

        const startX = e.clientX - win.x;
        const startY = e.clientY - win.y;
        // Shell geometry is stable for the gesture; reading it on every
        // pointermove would add DOM queries to the common off-edge path.
        const dragInsets = readShellInsets();
        const dragViewportWidth = window.innerWidth;
        const dragViewportHeight = window.innerHeight;
        let pendingPinDetach = fromPinned;

        const onPointerMove = (moveEvent: PointerEvent) => {
            if (!isDragging) return;
            if (pendingPinDetach) {
                const moved = Math.hypot(
                    moveEvent.clientX - e.clientX,
                    moveEvent.clientY - e.clientY,
                );
                if (moved <= DRAG_DETACH_THRESHOLD_PX) {
                    return;
                }
                pendingPinDetach = false;
                win.detachPin();
            }
            const rawX = moveEvent.clientX - startX;
            const rawY = moveEvent.clientY - startY;
            const zone = updateSnapPreview(
                moveEvent.clientX,
                moveEvent.clientY,
                dragInsets,
                dragViewportWidth,
                dragViewportHeight,
            );
            if (zone) {
                win.updatePosition(rawX, rawY);
            } else {
                updateWindowSnap(
                    rawX,
                    rawY,
                    dragInsets,
                    dragViewportWidth,
                    dragViewportHeight,
                );
            }
            lastDragMovedAt = Date.now();
        };

        const endDrag = (endEvent: PointerEvent, commit: boolean) => {
            isDragging = false;
            if (target.hasPointerCapture?.(endEvent.pointerId)) {
                target.releasePointerCapture(endEvent.pointerId);
            }
            target.removeEventListener("pointermove", onPointerMove);
            target.removeEventListener("pointerup", onPointerUp);
            target.removeEventListener("pointercancel", onPointerCancel);

            if (commit && snapZone) {
                win.snapToSide(snapZone);
            }
            snapZone = null;
            snapPreview = null;
            flushSaveState();
        };
        const onPointerUp = (endEvent: PointerEvent) => endDrag(endEvent, true);
        const onPointerCancel = (endEvent: PointerEvent) =>
            endDrag(endEvent, false);

        target.addEventListener("pointermove", onPointerMove);
        target.addEventListener("pointerup", onPointerUp);
        // The browser can cancel pointer capture mid-gesture (a system
        // gesture, a long-press menu) without ever firing pointerup. Without
        // this, isDragging and the listeners above never clear, and the
        // window keeps following stray pointer input. A cancel never snaps.
        target.addEventListener("pointercancel", onPointerCancel);
    }

    /**
     * Measures the window chrome separating the outer frame from the content
     * box (header + 1px borders, and any scrollbar). Returns null before
     * mount. Used to size aspect-locked windows by their CONTENT box so an
     * embedded 16:9 canvas (e.g. Unity) fills it without letterbox bars.
     */
    function measureChrome(): { vertical: number; horizontal: number } | null {
        const frame = frameEl;
        const content = contentEl;
        if (!frame || !content) return null;
        return {
            vertical: frame.offsetHeight - content.clientHeight,
            horizontal: frame.offsetWidth - content.clientWidth,
        };
    }

    /**
     * Multi-directional Resizing Implementation
     * Handles 8 coordinates (N, S, E, W, NW, NE, SW, SE) and supports
     * fixed aspect ratios defined in the window configuration.
     * @param direction Codename for the resize handle (e.g. 'se' for South-East)
     */
    function startResize(e: PointerEvent, direction: string) {
        e.stopPropagation();
        isResizing = true;

        const target = e.currentTarget as HTMLElement;
        target.setPointerCapture(e.pointerId);

        const startWidth = win.width;
        const startHeight = win.height;
        const startX = win.x;
        const startY = win.y;
        const startPointerX = e.clientX;
        const startPointerY = e.clientY;

        // Measured window chrome (borders + header) so aspect-ratio geometry
        // targets the CONTENT box exactly instead of assuming a constant.
        // frame.offsetWidth - content.clientWidth covers both 1px borders
        // (and any scrollbar); the vertical difference covers header+borders.
        // Shared WINDOW_HEADER_HEIGHT constant as fallback before mount.
        const chrome = measureChrome();
        const chromeV = chrome?.vertical ?? WINDOW_HEADER_HEIGHT;
        const chromeH = chrome?.horizontal ?? 0;

        const onPointerMove = (moveEvent: PointerEvent) => {
            if (!isResizing) return;
            const dx = moveEvent.clientX - startPointerX;
            const dy = moveEvent.clientY - startPointerY;

            let newX = startX;
            let newY = startY;
            let newWidth = startWidth;
            let newHeight = startHeight;

            // 1. Calculate base changes based on handle direction
            if (direction.includes("e")) {
                newWidth = startWidth + dx;
            } else if (direction.includes("w")) {
                newWidth = startWidth - dx;
                if (newWidth > win.minWidth) {
                    newX = startX + dx;
                } else {
                    newX = startX + (startWidth - win.minWidth);
                }
            }

            if (direction.includes("s")) {
                newHeight = startHeight + dy;
            } else if (direction.includes("n")) {
                newHeight = startHeight - dy;
                if (newHeight > win.minHeight) {
                    newY = startY + dy;
                } else {
                    newY = startY + (startHeight - win.minHeight);
                }
            }

            // 2. Aspect Ratio Enforcement on the CONTENT box (if applicable)
            if (win.aspectRatio) {
                const ratio = win.aspectRatio;
                if (direction === "e" || direction === "w") {
                    newHeight = (newWidth - chromeH) / ratio + chromeV;
                } else if (direction === "s" || direction === "n") {
                    const contentHeight = newHeight - chromeV;
                    newWidth = contentHeight * ratio + chromeH;
                } else {
                    // Corner resizing defaults to width-dependency
                    newHeight = (newWidth - chromeH) / ratio + chromeV;
                }

                // Adjust anchor points when resizing from top/left handles
                if (direction.includes("n")) {
                    newY = startY + (startHeight - newHeight);
                }
                if (direction.includes("w")) {
                    newX = startX + (startWidth - newWidth);
                }
            }

            // 3. Min-size clamping
            if (newWidth < win.minWidth) {
                newWidth = win.minWidth;
                if (win.aspectRatio)
                    newHeight = (newWidth - chromeH) / win.aspectRatio + chromeV;
                if (direction.includes("w"))
                    newX = startX + (startWidth - newWidth);
            }

            // 4. Update the logic instance
            win.updatePosition(newX, newY);
            win.updateSize(newWidth, newHeight, chromeV, chromeH);
        };

        const endResize = (endEvent: PointerEvent) => {
            isResizing = false;
            if (target.hasPointerCapture?.(endEvent.pointerId)) {
                target.releasePointerCapture(endEvent.pointerId);
            }
            target.removeEventListener("pointermove", onPointerMove);
            target.removeEventListener("pointerup", endResize);
            target.removeEventListener("pointercancel", endResize);
            flushSaveState();
        };

        target.addEventListener("pointermove", onPointerMove);
        target.addEventListener("pointerup", endResize);
        // See the matching comment in startDrag(): a cancelled pointer
        // capture must still clear isResizing and the listeners, or a
        // resize handle keeps reacting to input after the gesture ended.
        target.addEventListener("pointercancel", endResize);
    }

    /**
     * Persistent State Auto-Save
     *
     * Debounced: win.x/win.y/win.width/win.height change on every single
     * pointermove during a drag or resize, and writing to localStorage on
     * each one is a real cost, most visible as jank during a touch drag
     * (BUG-0042). flushSaveState() below is called when a drag/resize
     * gesture ends, so the debounce here never delays the *final* geometry
     * — only the intermediate writes during the gesture are skipped.
     */
    let saveStateTimer: ReturnType<typeof setTimeout> | null = null;

    function flushSaveState() {
        if (saveStateTimer) {
            clearTimeout(saveStateTimer);
            saveStateTimer = null;
        }
        if (win.persistent) {
            win.saveState();
        }
    }

    $effect(() => {
        if (!win.persistent) return;
        // Reads the same fields saveState() itself reads, so this effect
        // re-runs exactly when a save would be needed, without hand-copying
        // the field list here.
        void win.persistedSnapshot;

        const timer = setTimeout(() => {
            saveStateTimer = null;
            win.saveState();
        }, SAVE_DEBOUNCE_MS);
        saveStateTimer = timer;

        return () => clearTimeout(timer);
    });

    /**
     * BUG-0411 — one-shot content fit for fitContentOnce windows (compact
     * ModalFrame dialogs). Measures the inner content box synchronously at
     * mount and sizes the window before first paint, so opening never
     * animates. Exactly one async correction follows: webfonts landing
     * after mount change line wraps (up to ~30px observed), so after
     * document.fonts.ready the fit runs a second and last time — skipped
     * when nothing moved. No observer, no tracking, no animation; the
     * transition stays off until both fits are done. Cleanup only guards
     * the late fit against a window closed in between.
     */
    $effect(() => {
        if (!win.fitContentOnce) return;
        if (!resolvedComponent) return;
        if (fittedWin === win) return;
        const header = headerEl;
        const inner = contentInnerEl;
        const scroller = contentEl;
        if (!header || !inner || !scroller) return;
        fittedWin = win;

        // Decoupled measurement (see comment at the call site below).
        const measure = () =>
            untrack(() => {
                if (win.isMinimized || win.isMaximized) return null;
                scroller.style.height = "auto";
                scroller.style.flex = "none";
                inner.style.height = "auto";
                const fitted = computeFittedHeight({
                    contentHeight: inner.scrollHeight,
                    headerHeight: header.offsetHeight,
                    viewportHeight: window.innerHeight,
                    minHeight: win.minHeight,
                });
                scroller.style.height = "";
                scroller.style.flex = "";
                inner.style.height = "";
                return fitted;
            });

        const apply = (guarded: boolean) => {
            const fitted = measure();
            if (fitted === null) return;
            // Untracked: this write must not re-trigger the effect.
            untrack(() => {
                if (guarded && Math.abs(fitted - win.height) <= 1) return;
                // Same measured chrome as the resize/snap paths so a
                // hypothetical aspect-locked fit window stays consistent.
                const chrome = measureChrome();
                win.updateSize(
                    win.width,
                    fitted,
                    chrome?.vertical ?? (header.offsetHeight || WINDOW_HEADER_HEIGHT),
                    chrome?.horizontal ?? 0,
                );
            });
        };

        apply(false);

        // The transition stays off until the late fit is done, so even a
        // real correction never animates — it lands as one instant set.
        let cancelled = false;
        if (typeof document !== "undefined" && document.fonts) {
            document.fonts.ready.then(() => {
                if (cancelled) return;
                apply(true);
                fitApplied = true;
            });
        } else {
            fitApplied = true;
        }
        return () => {
            cancelled = true;
        };
    });

    /**
     * Aspect-content snap. After layout, verifies the content box of an
     * aspect-locked window against the locked ratio and corrects sub-pixel
     * leftovers (borders, rounding, fallback chrome at open) with a single
     * adjustment. Runs at most once per size (snappedKey), so it cannot
     * oscillate: if the residual survives the correction, it stops anyway.
     * Skipped while resizing/dragging and for maximized/minimized/pinned
     * windows. This is what removes the ~1px Unity letterbox bars that a
     * hardcoded ratio can never hit for every size.
     */
    $effect(() => {
        const ratio = win.aspectRatio;
        if (!ratio || win.isMaximized || win.isMinimized || win.isPinned) return;
        if (isResizing || isDragging) return;
        void win.width;
        void win.height;
        const content = contentEl;
        if (!content) return;
        // Keyed by window id: a reused frame still snaps a new window once.
        const key = `${win.id}:${win.width}x${win.height}`;
        if (snappedKey === key) return;
        untrack(() => {
            const contentW = content.clientWidth;
            const contentH = content.clientHeight;
            if (contentW <= 0 || contentH <= 0) return;
            snappedKey = key;
            if (Math.abs(contentH - contentW / ratio) < 1) return;
            const chrome = measureChrome();
            win.updateSize(
                win.width,
                win.height,
                chrome?.vertical ?? WINDOW_HEADER_HEIGHT,
                chrome?.horizontal ?? 0,
            );
        });
    });

    // --- INTERACTION UTILITIES ---
    let pointerDownPos = { x: 0, y: 0 };
    let pointerDownTime = 0;

    /** Tracks initial data for click vs drag discrimination. */
    function handleTitlePointerDown(e: PointerEvent) {
        pointerDownPos = { x: e.clientX, y: e.clientY };
        pointerDownTime = Date.now();
    }

    /** Evaluation of semantic "click" on the header. */
    function handleTitlePointerUp(e: PointerEvent) {
        const dx = Math.abs(e.clientX - pointerDownPos.x);
        const dy = Math.abs(e.clientY - pointerDownPos.y);
        const dt = Date.now() - pointerDownTime;

        // If moved less than 5px and released within 300ms, consider it a deliberate click.
        if (dx < 5 && dy < 5 && dt < 300) {
            // Same predicate as the semantics on the title: a window without a
            // title action must not answer the click either (BUG-0717).
            if (win.titleIsActionable) {
                win.onHeaderTitleClick();
            }
        }
    }

    /** Handles right-click behavior for both minimized and floating states. */
    function handleContextMenu(e: MouseEvent) {
        if (!win.isMinimized) {
            e.preventDefault();
            return;
        }

        if (win.hasContextMenu) {
            e.preventDefault();
            e.stopPropagation();
            showSettings = !showSettings;
            windowManager.bringToFront(win.id);
        }
    }

    let isBurningActive = $derived.by(() => {
        if (!settingsState.enableBurningBorders) return false;
        if (!win.enableBurningBorders) return false;

        switch (win.windowType) {
            case "chart":
                return settingsState.burnCharts;
            case "modal":
            case "dialog":
            case "symbolpicker":
                return settingsState.burnModals;
            case "channel":
            case "iframe":
                return settingsState.burnChannels;
            case "journal":
                return settingsState.burnJournal;
            default:
                return false;
        }
    });
</script>

{#if snapPreview}
    <div
        class="snap-preview"
        aria-hidden="true"
        style:left={`${snapPreview.x}px`}
        style:top={`${snapPreview.y}px`}
        style:width={`${snapPreview.width}px`}
        style:height={`${snapPreview.height}px`}
        style:z-index={win.zIndex - 1}
    ></div>
{/if}

<!-- A keep-above, modal, dialog or symbolpicker window always uses the
     manager's zIndex. Only an ordinary maximized window uses maximizedZIndex;
     mixing the two sequences inside the keep-above band would make focus order
     disagree with the rendered order. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    bind:this={frameEl}
    class={extraClasses}
    aria-keyshortcuts="Alt+Shift+ArrowLeft Alt+Shift+ArrowRight Alt+Shift+ArrowUp Alt+Shift+ArrowDown"
    data-window-id={win.id}
    tabindex="-1"
    onfocusin={handleFocusIn}
    onpointerenter={handlePointerEnter}
    onpointerleave={handlePointerLeave}
    class:window-frame={true}
    class:glass-panel={true}
    class:focused={win.isFocused}
    class:dragging={isDragging}
    class:resizing={isResizing}
    class:interacting={isDragging || isResizing}
    class:transparent={win.isTransparent}
    class:glass-morphism={win.enableGlassmorphism && settingsState.enableGlassmorphism}
    class:maximized={win.isMaximized}
    class:minimized={win.isMinimized}
    class:pinned-left={win.isPinned && win.pinSide === "left"}
    class:pinned-right={win.isPinned && win.pinSide === "right"}
    class:pinned-top={win.isPinned && win.pinSide === "top"}
    class:pinned-bottom={win.isPinned && win.pinSide === "bottom"}
    class:pinned-top-left={win.isPinned && win.pinSide === "top-left"}
    class:pinned-top-right={win.isPinned && win.pinSide === "top-right"}
    class:pinned-bottom-left={win.isPinned && win.pinSide === "bottom-left"}
    class:pinned-bottom-right={win.isPinned && win.pinSide === "bottom-right"}
    style:left={win.isMinimized
        ? "auto"
        : win.isMaximized
          ? "0"
          : `${win.x}px`}
    style:top={win.isMinimized
        ? "auto"
        : win.isMaximized
          ? "0"
          : `${win.y}px`}
    style:width={win.isMinimized
        ? "210px"
        : win.isMaximized
          ? "100vw"
          : `${win.width}px`}
    style:height={win.isMinimized
        ? "34px"
        : win.isMaximized
          ? "100vh"
          : `${win.height}px`}
    style:z-index={win.isMaximized &&
    !win.isKeepAbove &&
    !isReservedBandWindow(win.windowType)
        ? win.maximizedZIndex
        : win.zIndex}
    style:opacity={win.opacity}
    style:transition={win.fitContentOnce && !fitApplied ? "none" : undefined}
    onpointerdown={handlePointerDown}
    oncontextmenu={handleContextMenu}
    use:burn={isBurningActive
        ? {
              id: win.id,
              layer: win.showBackdrop || win.windowType === "modal" || win.windowType === "dialog" || win.windowType === "symbolpicker"
                  ? "modals"
                  : win.isMinimized
                    ? "tiles"
                    : "windows",
              symbol: win.symbol,
              intensity: (win.isFocused ? 1.5 : 0.6) * win.burnIntensity,
              // Push Geometry only when open (avoid layout overhead during animation).
              // When minimized, fallback to measurement (undefined) to follow dock tile.
              x: win.isMinimized ? undefined : win.x,
              y: win.isMinimized ? undefined : win.y,
              width: win.isMinimized ? undefined : win.width,
              height: win.isMinimized ? undefined : win.height,
          }
        : undefined}
>
    <div
        class="window-header"
        bind:this={headerEl}
        onpointerdown={(e) => {
            if (win.isMinimized) {
                e.stopPropagation();
                windowManager.bringToFront(win.id);
                // Single click activation handled by handleTitlePointerUp on the title
                // For clicking the rest of the bar, we could add it here if needed.
                return;
            }
            if (win.isDraggable && !win.isMaximized) {
                startDrag(e, win.isPinned);
            }
        }}
        ondblclick={() => handleHeaderDoubleClick()}
    >
        <div
            class="header-content"
            ondblclick={handleHeaderDoubleClick}
        >
            {#if win.showIcon && !win.isMinimized}
                <div
                    class="cachy-logo"
                    onpointerdown={(e) => {
                        if (!win.hasContextMenu) return;
                        e.preventDefault();
                        e.stopPropagation();
                        showSettings = !showSettings;
                        windowManager.bringToFront(win.id);
                    }}
                    oncontextmenu={(e) => {
                        if (!win.hasContextMenu) return;
                        e.preventDefault();
                        e.stopPropagation();
                        showSettings = !showSettings;
                        windowManager.bringToFront(win.id);
                    }}
                    onkeydown={onLogoKeydown}
                    role="button"
                    tabindex="0"
                    aria-haspopup="menu"
                    aria-expanded={showSettings}
                    title={$_("common.windowMenu")}
                    aria-label={$_("common.windowMenu")}
                >
                    <CachyIcon width="20" height="20" active={win.isFocused} />
                </div>
            {/if}

            <!-- BUG-0717 — the title is a button only when the window answers a
                 title click. Two wrappers over one snippet rather than dynamic
                 ARIA: a plain div needs no role, and the actionable one can be
                 a real, statically analyzable `role="button"` with a tab stop. -->
            {#snippet titleContent()}
                {#if win.showPriceInTitle && win.currentPrice}
                    <span class="title-price">{win.currentPrice}</span>
                    <span class="title-separator"> • </span>
                {/if}

                <span class="window-title">{win.title}</span>
            {/snippet}

            {#if win.titleIsActionable}
                <div
                    class="title-wrapper clickable"
                    onpointerdown={handleTitlePointerDown}
                    onpointerup={handleTitlePointerUp}
                    role="button"
                    tabindex="0"
                    onkeydown={(e) =>
                        e.key === "Enter" && win.onHeaderTitleClick()}
                >
                    {@render titleContent()}
                </div>
            {:else}
                <div
                    class="title-wrapper"
                    onpointerdown={handleTitlePointerDown}
                    onpointerup={handleTitlePointerUp}
                >
                    {@render titleContent()}
                </div>
            {/if}

            {#if win.headerControls.length > 0 && !win.isMinimized}
                <div 
                    class="header-controls"
                    onclick={(e) => e.stopPropagation()}
                    ondblclick={(e) => e.stopPropagation()}
                    onkeydown={(e) => {
                        // Escape belongs to the app (closing the topmost
                        // dismissible window / overlay); everything else stays
                        // inside the control group.
                        if (e.key !== "Escape") e.stopPropagation();
                    }}
                    role="presentation"
                >
                    {#each win.headerControls as ctrl}
                        <!-- FEAT-0613 escape: per-window header control with an
                             active/selected state; the primitive has none -->
                        <button
                            class="header-ctrl-btn"
                            class:active={ctrl.active}
                            onclick={(e) => {
                                e.stopPropagation();
                                // Keyboard activation produces no pointerdown
                                // at the frame root, so a Tab/Enter press in a
                                // background window must raise it here too.
                                if (!win.isFocused) {
                                    windowManager.bringToFront(win.id);
                                }
                                ctrl.action();
                            }}
                            ondblclick={(e) => e.stopPropagation()}
                            title={ctrl.title || ctrl.label}
                        >
                            {#if ctrl.icon}
                                <span class="ctrl-icon">{ctrl.icon}</span>
                            {/if}
                            {#if ctrl.label}
                                <span class="ctrl-label">{ctrl.label}</span>
                            {/if}
                        </button>
                    {/each}
                </div>
            {/if}

            <!-- Spacer element that bubbles up dblclick to parent for maximization -->
            <div class="header-spacer"></div>

            {#if win.showHeaderIndicators && win.headerSnippet}
                <div class="header-indicators">
                    {@render win.headerSnippet()}
                </div>
            {/if}
        </div>

        <div class="window-controls" class:hidden={win.isMinimized}>
            {#if win.allowZoom}
                <div class="control-group">
                    <Button
                        variant="ghost-muted" size="xs"
                        onClick={() => win.zoomOut()}
                        ondblclick={(e) => e.stopPropagation()}
                        title={zoomOutLabel}
                        ariaLabel={zoomOutLabel}
                        ariaDisabled={zoomAtMin}>－</Button>
                    <span class="zoom-text"
                        >{shownZoomPercent}%</span
                    >
                    <Button
                        variant="ghost-muted" size="xs"
                        onClick={() => win.zoomIn()}
                        ondblclick={(e) => e.stopPropagation()}
                        title={zoomInLabel}
                        ariaLabel={zoomInLabel}
                        ariaDisabled={zoomAtMax}>＋</Button>
                </div>
            {/if}

            {#if win.headerButtons.includes("export")}
                <Button
                    variant="ghost-muted" size="xs"
                    onClick={() => win.onHeaderExport()}
                    ondblclick={(e) => e.stopPropagation()}
                    title={$_("common.export")} ariaLabel={$_("common.export")}
                >
                    <svg
                        xmlns="http://www.w3.org/2000/svg"
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        ><path
                            d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v4"
                        /><polyline points="7 10 12 15 17 10" /><line
                            x1="12"
                            y1="15"
                            x2="12"
                            y2="3"
                        /></svg
                    >
                </Button>
            {/if}

            {#if win.headerButtons.includes("delete")}
                <Button
                    variant="ghost-muted" size="xs"
                    onClick={() => win.onHeaderDelete()}
                    ondblclick={(e) => e.stopPropagation()}
                    title={$_("common.delete")} ariaLabel={$_("common.delete")}
                >
                    <svg
                        xmlns="http://www.w3.org/2000/svg"
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        ><polyline points="3 6 5 6 21 6" /><path
                            d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"
                        /></svg
                    >
                </Button>
            {/if}

            {#if win.headerButtons.includes("openInNewTab")}
                <Button
                    variant="ghost-muted" size="xs"
                    onClick={() => win.onHeaderOpenInNewTab()}
                    ondblclick={(e) => e.stopPropagation()}
                    title={$_("dashboard.openInNewTab")} ariaLabel={$_("dashboard.openInNewTab")}
                >
                    <svg
                        xmlns="http://www.w3.org/2000/svg"
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                    ><path
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"
                    /></svg>
                </Button>
            {/if}

            {#if win.allowFontSize}
                <div class="control-group">
                    <Button
                        variant="ghost-muted" size="xs"
                        onClick={() => win.setFontSize(win.fontSize - 1)}
                        ondblclick={(e) => e.stopPropagation()}
                        title={decreaseFontLabel}
                        ariaLabel={decreaseFontLabel}
                        ariaDisabled={fontAtMin}>A-</Button>
                    <Button
                        variant="ghost-muted" size="xs"
                        onClick={() => win.setFontSize(win.fontSize + 1)}
                        ondblclick={(e) => e.stopPropagation()}
                        title={increaseFontLabel}
                        ariaLabel={increaseFontLabel}
                        ariaDisabled={fontAtMax}>A+</Button>
                </div>
            {/if}

            {#if win.allowFeedDuck && settingsState.showDuck}
                <div class="control-group">
                    <Button
                        variant="ghost-muted" size="xs"
                        onClick={(e) => {
                            e.stopPropagation();
                            effectsState.triggerDuckEvent({ type: "feed", amount: 10 });
                        }}
                        ondblclick={(e) => e.stopPropagation()}
                        title={$_("common.feedDuck")}
                        ariaLabel={$_("common.feedDuck")}>🍞</Button>
                </div>
            {/if}

            {#if !win.isMinimized && (win.isPinned || win.pinSide !== "none")}
                <div class="control-group">
                    <Button
                        variant="ghost-muted" size="xs"
                        onClick={(e) => {
                            // The control stays mounted across the toggle, so a
                            // double-click hits the same button; only the first
                            // click may toggle the pin.
                            if (e.detail > 1) return;
                            win.togglePin();
                        }}
                        ondblclick={(e) => e.stopPropagation()}
                        title={win.isPinned
                            ? $_("windows.aria.unpin")
                            : $_("windows.aria.pin")}
                        ariaLabel={win.isPinned
                            ? $_("windows.aria.unpin")
                            : $_("windows.aria.pin")}
                    >{win.isPinned ? "📌" : "📍"}</Button>
                </div>
            {/if}

            {#if !win.isMinimized && !win.closeOnBlur && !isReservedBandWindow(win.windowType)}
                <div class="control-group">
                    <Button
                        variant="ghost-muted" size="xs"
                        ariaPressed={win.isKeepAbove}
                        onClick={() => {
                            win.toggleKeepAbove();
                            // The pointerdown that led to this click already
                            // raised the window in its old band; re-stack it
                            // so the new flag takes effect immediately.
                            windowManager.bringToFront(win.id);
                        }}
                        ondblclick={(e) => e.stopPropagation()}
                        title={win.isKeepAbove
                            ? $_("windows.aria.keepAboveOff")
                            : $_("windows.aria.keepAbove")}
                        ariaLabel={$_("windows.aria.keepAbove")}
                    >
                        <svg
                            xmlns="http://www.w3.org/2000/svg"
                            width="14"
                            height="14"
                            viewBox="0 0 24 24"
                            fill={win.isKeepAbove ? "currentColor" : "none"}
                            stroke="currentColor"
                            stroke-width="2"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            aria-hidden="true"
                        >
                            <path d="M4 4h16" />
                            <path d="M12 20V8" />
                            <path d="m6 14 6-6 6 6" />
                        </svg>
                    </Button>
                </div>
            {/if}

            {#if win.showMinimizeButton || win.showMaximizeButton}
                <div class="divider"></div>
                <div class="control-group system-controls">
                    {#if win.showMinimizeButton}
                        <Button
                            variant="ghost-muted" size="xs"
                            onClick={() => win.minimize()}
                            ondblclick={(e) => e.stopPropagation()}
                            title={$_("common.minimize")} ariaLabel={$_("common.minimize")}
                        >
                            <span class="icon-min"></span>
                        </Button>
                    {/if}
                    {#if win.showMaximizeButton}
                        <Button
                            variant="ghost-muted" size="xs"
                            onClick={() => win.toggleMaximize()}
                            ondblclick={(e) => e.stopPropagation()}
                            title={win.isMaximized ? $_("common.restore") : $_("common.maximize")} ariaLabel={win.isMaximized ? $_("common.restore") : $_("common.maximize")}
                        >
                            <span
                                class={win.isMaximized
                                    ? "icon-restore"
                                    : "icon-max"}
                                style:transform={win.isMaximized
                                    ? "scale(0.9) translate(-1px, -1px)"
                                    : "none"}
                            ></span>
                        </Button>
                    {/if}
                </div>
            {/if}

            <Button
                variant="ghost-muted" size="xs"
                title={$_("common.close")}
                ariaLabel={$_("common.close")}
                onClick={() => windowManager.close(win.id)}
                ondblclick={(e) => e.stopPropagation()}>✕</Button>
        </div>

        {#if showSettings && win.hasContextMenu}
            <div
                class="window-settings-popup context-menu"
                style:display="block"
                role="menu"
                tabindex="-1"
                onkeydown={onMenuKeydown}
            >
                {#each win.getContextMenuActions() as action}
                    <!-- FEAT-0613 escape: role="menuitem" inside the context
                         menu; menu keyboard semantics, not a button role -->
                    <button
                        class="menu-item"
                        class:danger={action.danger}
                        role="menuitem"
                        onpointerdown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            showSettings = false;
                            action.action();
                        }}
                    >
                        {#if action.icon}<span aria-hidden="true">{action.icon}</span>{/if}
                        <span>{action.label}</span>
                    </button>
                {/each}
            </div>
        {/if}
    </div>

    <div
        class="window-content"
        class:channel-no-scroll={win.windowType === "channel"}
        style:font-size="{win.fontSize}px"
        style:--text-scale={textScale(win.fontSize, win.allowFontSize)}
        bind:this={contentEl}
    >
        <div
            class="content-wrapper"
            bind:this={contentInnerEl}
            style:transform="scale({win.zoomLevel})"
            style:transform-origin="top left"
            style:width="{100 / win.zoomLevel}%"
            style:height="{100 / win.zoomLevel}%"
        >
            {#if resolvedComponent}
                {@const ActiveView = resolvedComponent}
                <ActiveView window={win} {...win.componentProps} />
            {/if}
        </div>
    </div>

    {#if win.isResizable && !win.isMaximized && !win.isMinimized && !win.isPinned}
        <div
            class="resize-grip n"
            onpointerdown={(e) => startResize(e, "n")}
        ></div>
        <div
            class="resize-grip s"
            onpointerdown={(e) => startResize(e, "s")}
        ></div>
        <div
            class="resize-grip e"
            onpointerdown={(e) => startResize(e, "e")}
        ></div>
        <div
            class="resize-grip w"
            onpointerdown={(e) => startResize(e, "w")}
        ></div>
        <div
            class="resize-grip nw"
            onpointerdown={(e) => startResize(e, "nw")}
        ></div>
        <div
            class="resize-grip ne"
            onpointerdown={(e) => startResize(e, "ne")}
        ></div>
        <div
            class="resize-grip sw"
            onpointerdown={(e) => startResize(e, "sw")}
        ></div>
        <div
            class="resize-grip se"
            onpointerdown={(e) => startResize(e, "se")}
        ></div>
    {/if}
</div>

<style>
    .window-frame {
        position: absolute;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        pointer-events: auto;
        border-radius: var(--radius-xl);
        background: var(--bg-secondary);
        box-shadow: 0 4px 20px color-mix(in srgb, var(--shade) 20%, transparent);
        border: 1px solid var(--border-color);
        transition:
            box-shadow 0.2s ease,
            opacity 0.2s ease,
            width 0.2s ease,
            height 0.2s ease,
            left 0.2s ease,
            top 0.2s ease,
            border-radius 0.2s ease;
    }
    .window-frame.interacting {
        transition: none !important;
    }
    .window-frame.maximized {
        /* z-index is NOT set here -- it used to be a flat !important
           constant, which meant bringToFront() could never reorder two
           maximized windows (FEAT-0044). The template binds
           style:z-index to win.maximizedZIndex instead, which stays
           correctly ordered by recency via refreshMaximizedZIndex(). */
        position: fixed;
        left: 0 !important;
        top: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        border-radius: 0;
        border: none;
        box-shadow: none;
    }
    .window-frame.minimized {
        position: relative !important;
        left: auto !important;
        top: auto !important;
        width: 210px !important;
        height: 34px !important;
        display: flex;
        z-index: auto !important;
        border-radius: var(--radius-lg);
        background: var(--bg-secondary);
        box-shadow: 0 4px 12px color-mix(in srgb, var(--shade) 40%, transparent);
        cursor: pointer;
    }
    .window-frame.minimized:hover {
        background: color-mix(in srgb, var(--bg-secondary), var(--on-shade) 5%);
        border-color: var(--accent-ink);
    }
    .window-frame.minimized .window-header {
        border-bottom: none;
        /* px on purpose: the chip is 34px high and must not scale. */
        padding: 4px 10px;
        height: 100%;
        opacity: 1;
    }
    .window-frame.minimized .window-content {
        display: none;
    }
    .window-controls.hidden {
        display: none;
    }
    .snap-preview {
        position: fixed;
        pointer-events: none;
        box-sizing: border-box;
        background: color-mix(in srgb, var(--accent-color) 18%, transparent);
        border: 2px dashed var(--accent-ink);
        border-radius: var(--radius-lg);
    }
    .window-frame:focus-visible {
        outline: 2px solid var(--focus-ring-color);
        outline-offset: -2px;
    }
    .window-frame.pinned-left:not(.maximized):not(.minimized) {
        border-radius: 0 var(--radius-xl) var(--radius-xl) 0;
        border-left: none;
    }
    .window-frame.pinned-right:not(.maximized):not(.minimized) {
        border-radius: var(--radius-xl) 0 0 var(--radius-xl);
        border-right: none;
    }
    .window-frame.pinned-top:not(.maximized):not(.minimized) {
        border-radius: 0 0 var(--radius-xl) var(--radius-xl);
        border-top: none;
    }
    .window-frame.pinned-bottom:not(.maximized):not(.minimized) {
        border-radius: var(--radius-xl) var(--radius-xl) 0 0;
        border-bottom: none;
    }
    .window-frame.pinned-top-left:not(.maximized):not(.minimized) {
        border-radius: 0 0 var(--radius-xl) 0;
        border-top: none;
        border-left: none;
    }
    .window-frame.pinned-top-right:not(.maximized):not(.minimized) {
        border-radius: 0 0 0 var(--radius-xl);
        border-top: none;
        border-right: none;
    }
    .window-frame.pinned-bottom-left:not(.maximized):not(.minimized) {
        border-radius: 0 var(--radius-xl) 0 0;
        border-bottom: none;
        border-left: none;
    }
    .window-frame.pinned-bottom-right:not(.maximized):not(.minimized) {
        border-radius: var(--radius-xl) 0 0 0;
        border-bottom: none;
        border-right: none;
    }
    .window-frame.focused {
        box-shadow: 0 8px 32px color-mix(in srgb, var(--shade) 30%, transparent);
    }
    .window-frame.dragging {
        opacity: 0.9;
        cursor: grabbing;
    }
    .window-frame.transparent {
        background: transparent !important;
        backdrop-filter: none !important;
        border: none !important;
        box-shadow: none !important;
    }
    .window-frame.glass-morphism {
        background: color-mix(
            in srgb,
            var(--bg-secondary),
            transparent 30%
        );
        backdrop-filter: blur(12px) saturate(180%);
    }
    .window-header {
        position: relative;
        z-index: 50; /* Ensure global context for dropdowns */
        padding: var(--space-2) var(--space-3);
        background: transparent;
        cursor: grab;
        display: flex;
        justify-content: space-between;
        align-items: center;
        user-select: none;
        border-bottom: 1px solid var(--border-color);
        /* No opacity on the header: it holds text and icon buttons. */
        /* Without this, touch devices interpret the first drag movement as a
           page scroll/pan gesture, which competes with the pointer-based drag
           below and makes the window jump instead of following the finger. */
        touch-action: none;
    }
    .header-content {
        display: flex;
        align-items: center;
        overflow: hidden;
        flex: 1; /* Take up remaining space so header-indicators is pushed to right */
    }
    .title-wrapper {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        overflow: hidden;
    }
    .header-controls {
        display: flex;
        align-items: center;
        gap: var(--space-1);
        margin-left: var(--space-3);
        flex: 0 0 auto;
    }
    .window-title {
        font-weight: var(--font-semibold);
        font-size: 0.85rem;
        color: var(--text-primary);
        white-space: nowrap;
        text-overflow: ellipsis;
        overflow: hidden;
    }
    .title-price {
        font-family: var(--font-mono, monospace);
        font-weight: var(--font-semibold);
        color: var(--text-primary);
        font-size: 0.85rem;
        white-space: nowrap;
        display: flex;
        align-items: center;
    }

    .title-separator {
        margin: 0 var(--space-1);
        font-weight: 900;
        color: var(--text-secondary);
        font-size: 1.2rem;
        line-height: 0;
        display: flex;
        align-items: center;
    }
    @keyframes price-fade {
        from {
            opacity: 0;
            transform: translateY(-2px);
        }
        to {
            opacity: 1;
            transform: translateY(0);
        }
    }
    .header-indicators {
        margin-left: auto;
        margin-right: var(--space-3);
        display: flex;
        align-items: center;
        gap: var(--space-3);
        overflow: hidden;
    }
    .title-wrapper.clickable {
        cursor: pointer;
        padding: 2px 6px;
        border-radius: var(--radius-sm);
        transition: background 0.2s;
    }
    .title-wrapper.clickable:hover {
        background: color-mix(in srgb, var(--text-primary), transparent 90%);
    }
    .window-content {
        flex: 1;
        overflow-y: auto;
        overflow-x: hidden;
        position: relative;

        /*
         * The window's own type scale: the six sizes re-composed with this
         * window's factor.
         *
         * Declared here rather than at the root because a custom property's
         * `var()` is substituted on the element that declares it — a factor set
         * on this element can never reach a token already resolved above it.
         * Declaring them here means both Tailwind's utilities
         * (`font-size: var(--text-sm)`) and the hand-written `var(--text-sm)`
         * sites inside the window resolve against the window's own factor, while
         * everything outside keeps the root's.
         */
        --text-2xs: calc(var(--type-2xs) * var(--text-scale, 1));
        --text-xs: calc(var(--type-xs) * var(--text-scale, 1));
        --text-sm: calc(var(--type-sm) * var(--text-scale, 1));
        --text-base: calc(var(--type-base) * var(--text-scale, 1));
        --text-lg: calc(var(--type-lg) * var(--text-scale, 1));
        --text-xl: calc(var(--type-xl) * var(--text-scale, 1));
        --text-2xl: calc(var(--type-2xl) * var(--text-scale, 1));
    }
    /* Channel windows embed a fixed-ratio canvas (Unity): never show
       scrollbars that would steal width and break the ratio fit. */
    .window-content.channel-no-scroll {
        overflow: hidden;
    }
    .header-spacer {
        flex: 1;
        height: 100%;
        min-width: 20px;
    }
    .header-controls {
        display: flex;
        gap: var(--space-1);
        margin-left: var(--space-3);
        align-items: center;
        flex: 0 0 auto;
    }
    .header-ctrl-btn {
        background: color-mix(in srgb, var(--text-primary), transparent 95%);
        border: 1px solid var(--border-color);
        color: var(--text-secondary);
        font-size: var(--text-10px);
        font-weight: var(--font-bold);
        padding: var(--space-1) var(--space-2); /* Increased padding */
        border-radius: var(--radius-md); /* Smoother corners */
        cursor: pointer;
        transition: all 0.2s;
        display: flex;
        align-items: center;
        gap: var(--space-1);
        line-height: 1;
    }
    .header-ctrl-btn:hover {
        background: color-mix(in srgb, var(--text-primary), transparent 90%);
        color: var(--text-primary);
        transform: translateY(-1px);
    }
    /* Higher specificity for active button to ensure VIP theme colors are applied */
    .window-frame .header-ctrl-btn.active {
        background: var(--btn-accent-bg) !important;
        color: var(--btn-accent-text) !important;
        border-color: var(--btn-accent-bg);
        box-shadow: 0 0 10px color-mix(in srgb, var(--accent-color) 30%, transparent);
        font-weight: var(--font-bold);
        opacity: 1;
    }
    .ctrl-icon {
        font-size: 1.1em;
    }

    .window-controls {
        display: flex;
        gap: var(--space-1);
        align-items: center;
    }
    .icon-min {
        width: 10px;
        height: 1.5px;
        background: currentColor;
        display: inline-block;
        transform: translateY(3px);
    }
    .icon-max,
    .icon-restore {
        width: 10px;
        height: 10px;
        border: 1.5px solid currentColor;
        display: inline-block;
    }
    .icon-max {
        border: 2px solid currentColor;
    }
    .icon-restore {
        width: 8px;
        height: 8px;
        position: relative;
    }
    .icon-restore::after {
        content: "";
        position: absolute;
        top: -3px;
        right: -3px;
        width: 8px;
        height: 8px;
        border: 1.5px solid currentColor;
        border-bottom: none;
        border-left: none;
    }
    .content-wrapper {
        position: absolute;
        top: 0;
        left: 0;
    }
    .cachy-logo {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: var(--space-1) var(--space-2); /* Larger hit area */
        margin-right: var(--space-1);
        min-width: 32px;
        min-height: 28px;
        transition: transform 0.2s;
        position: relative;
        cursor: pointer;
    }
    .cachy-logo:hover {
        transform: scale(1.1);
        filter: drop-shadow(0 0 5px var(--accent-color));
        background: color-mix(in srgb, var(--text-primary), transparent 95%);
        border-radius: var(--radius-sm);
    }
    .control-group {
        display: flex;
        align-items: center;
        background: var(--bg-secondary);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-md);
        padding: 2px;
        margin-right: var(--space-1);
        gap: 2px;
    }
    .zoom-text {
        font-size: var(--type-2xs);
        min-width: 35px;
        text-align: center;
        color: var(--text-secondary);
    }
    .divider {
        width: 1px;
        height: 16px;
        background: var(--border-color);
        margin: 0 var(--space-1);
    }
    .window-settings-popup {
        position: absolute;
        top: calc(100% + 8px);
        left: 8px;
        background: color-mix(in srgb, var(--bg-primary), transparent 5%);
        border: 1px solid var(--border-color);
        border-radius: 10px;
        padding: 6px;
        z-index: 1000;
        min-width: 180px;
        box-shadow: 0 15px 50px color-mix(in srgb, var(--shade) 70%, transparent);
        backdrop-filter: blur(25px) saturate(180%);
        display: flex;
        flex-direction: column;
        gap: 2px;
        animation: menu-fade-in 0.2s cubic-bezier(0.16, 1, 0.3, 1);
    }

    @keyframes menu-fade-in {
        from {
            opacity: 0;
            transform: translateY(-5px) scale(0.98);
        }
        to {
            opacity: 1;
            transform: translateY(0) scale(1);
        }
    }

    .menu-item {
        width: 100%;
        background: transparent;
        border: none;
        color: var(--text-secondary);
        padding: var(--space-2) var(--space-3);
        text-align: left;
        font-size: 0.85rem;
        border-radius: var(--radius-md);
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 10px;
        transition: all 0.1s ease;
        white-space: nowrap;
    }

    .menu-item:hover {
        background: var(--btn-accent-bg);
        color: var(--btn-accent-text);
    }

    .menu-item.danger:hover {
        background: var(--btn-danger-bg);
        color: var(--btn-danger-text);
    }

    /* Resize handles */
    .resize-grip {
        position: absolute;
        z-index: 100;
        /* Same reasoning as .window-header: without this, touch devices treat
           the first movement as a scroll gesture instead of a resize. */
        touch-action: none;
    }
    .resize-grip.n,
    .resize-grip.s {
        height: 20px;
        left: 20px;
        right: 20px;
        cursor: ns-resize;
    }
    .resize-grip.e,
    .resize-grip.w {
        width: 20px;
        top: 20px;
        bottom: 20px;
        cursor: ew-resize;
    }
    .resize-grip.n {
        top: -10px;
    }
    .resize-grip.s {
        bottom: -10px;
    }
    .resize-grip.e {
        right: -10px;
    }
    .resize-grip.w {
        left: -10px;
    }
    .resize-grip.nw,
    .resize-grip.ne,
    .resize-grip.sw,
    .resize-grip.se {
        width: 30px;
        height: 30px;
    }
    .resize-grip.nw {
        top: -15px;
        left: -15px;
        cursor: nwse-resize;
    }
    .resize-grip.ne {
        top: -15px;
        right: -15px;
        cursor: nesw-resize;
    }
    .resize-grip.sw {
        bottom: -15px;
        left: -15px;
        cursor: nesw-resize;
    }
    .resize-grip.se {
        bottom: -15px;
        right: -15px;
        cursor: nwse-resize;
    }
</style>
