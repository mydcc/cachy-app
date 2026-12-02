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
  Robust Base Class for UI Windows using Svelte 5 Runes
*/

import type { Snippet } from "svelte";
import type { WindowType, WindowOptions, WindowConfig, ContextMenuAction } from "./types";
import { windowRegistry } from "./WindowRegistry.svelte";
import { Z_LAYERS, WINDOW_STACK_Z_SPAN } from "./zLayers";
import { computeSnapGeometry, readShellInsets, isSnapZone } from "./snapping";
import type { SnapZone } from "./snapping";
import { DEFAULT_WINDOW_FONT_SIZE } from "../constants";
import { generateId } from "../../utils/utils";
import { StorageHelper } from "../../utils/storageHelper";
import { readWindowRules } from "./windowRuleSource";
import type { WindowRule } from "../../stores/settings/settingsTypes";
import {
    MAX_RULE_DIMENSION,
    findWindowRule,
    ruleTargetsInstance,
    windowRulePatch,
    type WindowRulePatch,
} from "./windowRules";

/**
 * Fallback header height (px) for aspect-ratio geometry when the real header
 * cannot be measured (this logic layer has no DOM access). Matches the
 * WindowFrame header: 640x404 and 1080x651 channel totals both resolve to
 * exact 16:9 content with a 44px header. Single source of truth — the frame
 * imports this instead of hardcoding its own copy.
 */
export const WINDOW_HEADER_HEIGHT = 44;

/**
 * BUG-0712 — the zoom and type-size bounds the header controls have to show.
 * `zoomIn`/`zoomOut`/`setFontSize` clamp to these, and `WindowFrame` reads the
 * same values to mark the control at its bound unavailable. Keeping the number
 * in the reason and the number in the clamp on one constant is what stops them
 * drifting apart.
 */
export const WINDOW_ZOOM_MIN = 0.5;
export const WINDOW_ZOOM_MAX = 2.0;
export const WINDOW_ZOOM_DEFAULT = 1.0;
const WINDOW_ZOOM_STEP = 0.1;
export const WINDOW_FONT_MIN = 8;
export const WINDOW_FONT_MAX = 32;

/** A custom control rendered in the window header (e.g. a timeframe picker). */
export interface HeaderControl {
    label: string;
    active: boolean;
    action: () => void;
    title?: string;
    icon?: string;
}

/** Data returned by serialize() to recreate a window in a new session. */
export interface WindowSerializedState {
    type: WindowType;
    id: string;
    title: string;
}

/** Geometry a pinned window returns to when explicitly unpinned. */
interface PinRestore {
    x: number;
    y: number;
    width: number;
    height: number;
}


/**
 * Validates a persisted pin-restore rectangle. A zero/negative size would
 * bypass the window's minWidth/minHeight floor, and `Number.isFinite` alone
 * would accept it. The position may be negative; `updatePosition` clamps it
 * to the current viewport at unpin time. Above `MAX_RULE_DIMENSION` a size is
 * a corrupt or hand-edited snapshot, not a layout.
 */
function isPinRestore(value: unknown): value is PinRestore {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return false;
    }
    const candidate = value as Record<string, unknown>;
    return (
        ["x", "y", "width", "height"].every((key) => {
            const number = candidate[key];
            return typeof number === "number" && Number.isFinite(number);
        }) &&
        (candidate.width as number) > 0 &&
        (candidate.height as number) > 0 &&
        (candidate.width as number) <= MAX_RULE_DIMENSION &&
        (candidate.height as number) <= MAX_RULE_DIMENSION
    );
}

/**
 * `doubleClickBehavior` used to admit `'minimize'` before its type narrowed.
 * The value never lived in the window snapshot (`persistedSnapshot` has no
 * such key), so the only way it can still arrive is a hand-written or stale
 * registry config. Normalizing at that boundary keeps the resolver total and
 * makes the outcome deterministic: a legacy value maximizes, it does not
 * silently minimize.
 */
export function normalizeDoubleClickBehavior(value: unknown): 'maximize' | 'pin' {
    return value === 'pin' ? 'pin' : 'maximize';
}

/**
 * WindowBase is the abstract foundation for all windows in the application.
 * It leverages Svelte 5 Runes ($state, $effect) for reactive property management.
 * 
 * Responsibilities:
 * - Geometric state (x, y, width, height)
 * - Window state (maximized, minimized, focused, pinned)
 * - Configuration inheritance from WindowRegistry
 * - State persistence to LocalStorage
 * - Responsive behavior (auto-maximize on mobile)
 * - Core feature logic (zoom, font size, headers)
 */
export abstract class WindowBase {
    /** Unique ID for this instance. Defaults to a random UUID. */
    id: string = generateId();
    /** Categorical type used for registry lookups and component selection. */
    windowType: WindowType = $state("window");

    // Internal title state with reactive getter/setter
    private _title = $state("");
    get title() { return this._title; }
    set title(value) { this._title = value; }

    // --- GEOMETRY (Reactive) ---
    x = $state(0);
    y = $state(0);
    width = $state(640);
    height = $state(480);
    zIndex = $state(100);
    isFocused = $state(false);
    /**
     * Monotonic focus sequence used by the keyboard switcher. It is
     * deliberately independent of `zIndex`: a keep-above window always carries
     * a higher z-index than an ordinary window, so z-index alone can no longer
     * express "most recently focused" (FEAT-0742).
     */
    lastFocusOrder = 0;

    // --- STATE RUNES ---
    isMaximized = $state(false);
    /**
     * Effective z-index while maximized. `.window-frame.maximized`'s CSS
     * used to force a flat constant via `!important`, which meant
     * `bringToFront()` had no way to reorder two maximized windows (FEAT-0044)
     * -- `zIndex` kept updating but the CSS override ignored it. This field
     * is what WindowFrame actually binds to while maximized; refreshed by
     * refreshMaximizedZIndex() from a counter shared across all windows via
     * the static field below, so relative order is preserved.
     */
    maximizedZIndex = $state<number>(Z_LAYERS.windowMax);
    isMinimized = $state(false);
    isResizable = $state(true);
    isDraggable = $state(true);
    isTransparent = $state(false);
    /** Tiling/Pinning state (active if pinSide != 'none') */
    isPinned = $state(false);
    /**
     * FEAT-0742: keeps this window above ordinary and maximized windows while
     * another window owns focus. The manager assigns the band in
     * bringToFront(); WindowFrame renders `zIndex` (not `maximizedZIndex`)
     * while this flag is set, so the band has one focus sequence.
     */
    isKeepAbove = $state(false);

    /** Storage for dimensions prior to maximization or pinning. */
    private lastX = 0;
    private lastY = 0;
    private lastWidth = 640;
    private lastHeight = 480;
    /** Floating geometry to return to when a pinned window is unpinned. */
    private pinRestore = $state<PinRestore | null>(null);

    // --- CONFIG FLAGS (Usually set via Registry Defaults) ---
    allowZoom = $state(false);
    allowFontSize = $state(false);
    allowMaximize = $state(true);
    allowMinimize = $state(true);
    showMaximizeButton = $state(true);
    showMinimizeButton = $state(true);
    /** If true, the window can stay as a small bar in the docking panel. */
    canMinimizeToPanel = $state(true);
    /** If true, state is persisted to LocalStorage. */
    persistent = $state(true);
    allowMultipleInstances = $state(false);
    centerByDefault = $state(false);
    showHeaderIndicators = $state(false);
    allowFeedDuck = $state(true);
    isResponsive = $state(false);
    /** Opt-in: keep this floating window inside the viewport. */
    clampToViewport = $state(false);
    /**
     * Intended floating size, captured before any viewport clamp. Lets a
     * viewport shrink be undone when it grows back instead of leaving the
     * window permanently smaller.
     */
    private _desiredWidth: number | null = null;
    private _desiredHeight: number | null = null;
    /** Width threshold in pixels for automatic mobile maximization. */
    edgeToEdgeBreakpoint = 768;
    /**
     * BUG-0411 — one-shot content fit. When true, WindowFrame measures the
     * rendered content once synchronously at mount (before first paint)
     * and sizes the window to fit it, then never touches the size again.
     * Opt-in per window; ModalFrameWindow enables it for compact dialogs.
     */
    fitContentOnce = $state(false);

    // --- HARMONIZATION & INTERACTION ---
    showIcon = $state(true);
    hasContextMenu = $state(false);
    /** Max instances of this SPECIFIC window type. (0 = no limit) */
    maxInstances = $state(0);
    autoScaling = $state(false);
    showRightScale = $state(false);

    /** Header Title Click Behavior */
    headerAction: 'toggle-mode' | 'none' = $state('none');
    /** Array of standard button groups to render in header. */
    headerButtons: ('zoom' | 'export' | 'delete' | 'custom' | 'openInNewTab')[] = $state([]);
    /** Tiling/Pinning state (active if pinSide != 'none'). */
    pinSide: SnapZone | 'none' = $state('none');
    doubleClickBehavior: 'maximize' | 'pin' = $state('maximize');
    /** Dynamic custom controls (e.g., Period Selectors in Charts). */
    headerControls = $state<HeaderControl[]>([]);

    // --- VISUAL REFINEMENTS ---
    enableGlassmorphism = $state(true);
    enableBurningBorders = $state(true);
    opacity = $state(1.0);
    /** Close when clicking anywhere else in the app, or on Escape. */
    closeOnBlur = $state(false);
    /** Renders a dimming backdrop behind this window while it's open. */
    showBackdrop = $state(false);
    /** Custom storage key for shared persistence across instances. */
    customStorageKey = $state<string | undefined>(undefined);
    /** Specifically for financial windows (Asset price). */
    symbol = $state("");
    showPriceInTitle = $state(false);
    currentPrice = $state("");
    /** Extra CSS classes for the root .window-frame element (e.g. a
     * caller-specific desktop size preset). Read by WindowContainer and
     * forwarded to every WindowFrame render, not registry-driven since it
     * varies per instance rather than per type. */
    extraClasses = $state("");

    // --- UTILITY/FEATURE STATE ---
    fontSize = $state(DEFAULT_WINDOW_FONT_SIZE);
    zoomLevel = $state(WINDOW_ZOOM_DEFAULT);
    burnIntensity = $state(1.0);
    /** Fixed aspect ratio (width/height) to maintain during resizing. */
    aspectRatio: number | null = $state(null);
    /** Svelte Snippet for custom header content. */
    headerSnippet = $state<Snippet | null>(null);
    minWidth = 200;
    minHeight = 150;

    /** Global counter to stagger new windows. */
    static staggerCount = 0;
    /**
     * Shared across every WindowBase instance so relative focus order among
     * maximized windows survives regardless of which instance last called
     * refreshMaximizedZIndex() -- see maximizedZIndex above. Bounded by
     * WINDOW_STACK_Z_SPAN so the windowMax band cannot grow into the
     * windowKeepAbove band (FEAT-0742). The ordinal wraps after the span; a
     * wrapped window starts at the bottom of the band, the same trade-off the
     * modal band already accepts.
     */
    private static nextMaximizedOffset = 0;
    private static readonly MAX_MAXIMIZED_OFFSET = WINDOW_STACK_Z_SPAN;

    /**
     * Advances this window's ordinal inside the maximized band. Called when a
     * window maximizes and again whenever an already-maximized window is
     * focused, so bringToFront() has an effect on maximized windows too
     * (FEAT-0044). Keep-above windows never use this field: the manager's
     * keep-above band is a single sequence (FEAT-0742).
     */
    refreshMaximizedZIndex() {
        WindowBase.nextMaximizedOffset =
            (WindowBase.nextMaximizedOffset + 1) % WindowBase.MAX_MAXIMIZED_OFFSET;
        this.maximizedZIndex = Z_LAYERS.windowMax + WindowBase.nextMaximizedOffset;
    }

    /** Tracks if the current maximization was forced by responsive rules. */
    private _wasResponsiveMaximized = false;
    /**
     * True once the user has restored a window the responsive rule had
     * auto-maximized, while the viewport is still below the breakpoint.
     * Suppresses re-maximizing on the next viewport resize (BUG-0043) --
     * without this, updateResponsiveState() has no way to tell "still
     * small, user opted out" apart from "still small, never decided" and
     * re-maximizes on every resize event a mobile browser fires (keyboard
     * open/close, address bar collapse). Cleared the moment the viewport
     * crosses back above the breakpoint, so a fresh small session (e.g.
     * after rotating back to portrait) applies the responsive rule again.
     */
    private _responsiveOverridden = false;

    /**
     * Initializes the window instance.
     * Order of operations:
     * 1. Set type & title.
     * 2. Inherit defaults from WindowRegistry.
     * 3. Apply options.
     * 4. Restore state from LocalStorage (if persistent).
     * 5. Calculate final position (staggering vs cursor-vicinity).
     * 6. Setup responsive listeners.
     */
    constructor(options: WindowOptions = {}) {
        this.title = options.title || "";
        this.windowType = options.windowType || "window";
        this.symbol = options.symbol || "";
        // FEAT-0769 — captured before `restoreState()`, which lets a snapshot
        // rewrite `symbol`. A scoped rule is matched against the identity the
        // window was opened as, not against restored data.
        this.ruleMatchSymbol = this.symbol;

        // Apply Registry Defaults first
        const config = windowRegistry.getConfig(this.windowType);
        this.applyConfig(config);

        if (options.x !== undefined) this.x = options.x;
        if (options.y !== undefined) this.y = options.y;
        if (options.width !== undefined) this.width = options.width;
        if (options.height !== undefined) this.height = options.height;

        // Id stability logic
        if (options.id) {
            this.id = options.id;
        } else if (!this.allowMultipleInstances) {
            // Force fixed ID for singleton types
            this.id = this.windowType;
        }

        if (options.storageKey) this.customStorageKey = options.storageKey;
        if (options.allowZoom !== undefined) this.allowZoom = options.allowZoom;
        if (options.opacity !== undefined) this.opacity = options.opacity;
        this.closeOnBlur = options.closeOnBlur ?? this.closeOnBlur;

        if (options.visuals) {
            if (options.visuals.glass !== undefined) this.enableGlassmorphism = options.visuals.glass;
            if (options.visuals.burn !== undefined) this.enableBurningBorders = options.visuals.burn;
            if (options.visuals.opacity !== undefined) this.opacity = options.visuals.opacity;
        }

        // --- RESTORE FROM PERSISTENCE ---
        this.restoreState();

        // Ensure isMinimized flag is respected immediately after registration.
        if (this.isMinimized && !this.allowMinimize) {
            this.isMinimized = false; // Safety check
        }

        if (typeof window !== 'undefined' && this.hasRestoredPosition) {
            this.updatePosition(this.x, this.y);
        }

        // Position Logic: Only apply staggering/cursor-vicinity if NO valid saved state exists.
        if (typeof window !== 'undefined' && !this.hasRestoredPosition) {
            if (options.x !== undefined && options.y !== undefined) {
                // If opened via mouse click, position near cursor.
                // Clamping avoids windows spawning partially outside viewport.
                this.x = Math.max(10, Math.min(window.innerWidth - this.width - 10, options.x - 20));
                this.y = Math.max(10, Math.min(window.innerHeight - this.height - 10, options.y - 20));
            } else if (options.x === undefined && options.y === undefined) {
                const configLayout = windowRegistry.getConfig(this.windowType).layout;
                if (configLayout.x !== undefined && configLayout.y !== undefined) {
                    const stagger = (WindowBase.staggerCount % 10) * 30;
                    this.x = configLayout.x + stagger;
                    this.y = configLayout.y + stagger;
                    WindowBase.staggerCount++;
                } else if (this.centerByDefault) {
                    this.x = (window.innerWidth - this.width) / 2;
                    this.y = (window.innerHeight - this.height) / 2;
                } else {
                    // Standard staggering for new windows
                    const stagger = (WindowBase.staggerCount % 10) * 40;
                    this.x = (window.innerWidth - this.width) / 2 + stagger;
                    this.y = (window.innerHeight - this.height) / 2 + stagger;
                    WindowBase.staggerCount++;
                }
            }

            // Every spawn path above writes x/y directly -- run them through
            // the same viewport clamp as drags so a freshly opened window can
            // never start with more than 62% of its body off-screen.
            this.updatePosition(this.x, this.y);
        }

        // FEAT-0743: the rule's position lands after placement, so a rule that
        // sets only one axis keeps the placed value on the other one.
        this.applyRulePosition();

        // Setup Responsive maximization for mobile
        this.updateResponsiveState();

        // Re-clamp a restored/saved geometry to the current viewport, so an
        // opted-in window never opens wider or taller than the screen.
        if (this.clampToViewport) {
            this.updateSize(this.width, this.height);
            // The size may have shrunk; re-clamp the position so a freshly
            // centered window is not left offset off-screen.
            this.updatePosition(this.x, this.y);
        }
    }

    /**
     * Clean up any per-instance resources. Viewport resize handling is not
     * per-instance (see WindowManager's single listener, BUG-0043), so this
     * is currently a no-op; kept for subclasses that call super.destroy()
     * and for future per-instance cleanup.
     */
    destroy() { }

    /**
     * Evaluation of mobile/responsive limits. Called by WindowManager's
     * single window resize listener for every open window (not a
     * per-instance listener -- see BUG-0043) and once from the constructor.
     */
    updateResponsiveState() {
        if (!this.isResponsive || typeof window === 'undefined') return;

        const isSmall = window.innerWidth < this.edgeToEdgeBreakpoint;

        if (!isSmall) {
            // Leaving the small-viewport regime always clears an override --
            // the next time the viewport shrinks, the rule starts fresh.
            this._responsiveOverridden = false;
            if (this.isMaximized && this._wasResponsiveMaximized) {
                this.restore();
            }
            return;
        }

        if (!this.isMaximized && !this._responsiveOverridden) {
            this.maximize();
            this._wasResponsiveMaximized = true;
        }
    }

    /**
     * Re-applies responsive rules and re-clamps geometry to the current
     * viewport. Called by WindowManager for every open window on 'resize'
     * (BUG-0043) -- a single shared listener instead of one per window, and
     * it also fixes non-responsive windows that used to never get
     * re-clamped when the viewport shrank.
     */
    public handleViewportResize() {
        this.updateResponsiveState();
        // Re-clamp an opted-in window to the viewport -- both on shrink and,
        // via the desired size, back up on growth.
        if (this.clampToViewport) {
            this.applyViewportClamp();
        }
        // No-ops while maximized (updatePosition's own early return), and
        // otherwise brings a window that's now partly or fully off-screen
        // back into view without requiring a manual drag.
        this.updatePosition(this.x, this.y);
    }

    private hasRestoredPosition = false;
    /**
     * FEAT-0769 — the symbol the window was constructed with, frozen before a
     * snapshot can rewrite `symbol`. Instance-scoped rules match this, so a
     * stale or hand-edited snapshot cannot select a different rule.
     */
    private ruleMatchSymbol = "";
    /**
     * FEAT-0743 — the rule patch this window opened with. The size and the
     * maximized flag land in `applyWindowRule()`; the position is applied only
     * after the constructor's placement block, so a rule that sets just X does
     * not pin the window to the top edge.
     */
    private pendingRulePatch: WindowRulePatch | null = null;
    /**
     * True when an enabled rule matched this window on open. Subclasses that
     * reposition themselves after `super()` (AlertPanelWindow dockRight) use it
     * to stand down for this open.
     */
    protected hasAppliedWindowRule = false;

    private get storageKey() {
        return `cachy_win_${this.customStorageKey || this.id}`;
    }

    /**
     * Plain snapshot of exactly the fields saveState() persists. Reading
     * this from a reactive context (e.g. an $effect) tracks the same
     * dependencies saveState() itself would, so a caller that wants to
     * react to "anything saveState() would write changed" never has to
     * hand-duplicate the field list and risk it drifting out of sync.
     * WindowFrame.svelte's debounced auto-save effect relies on this.
     */
    public get persistedSnapshot() {
        return {
            x: this.x,
            y: this.y,
            width: this.width,
            height: this.height,
            isMaximized: this.isMaximized,
            isMinimized: this.isMinimized,
            isPinned: this.isPinned,
            // A shared storage key (news_article) is one snapshot for many
            // instances. Persisting a per-window flag there would lift every
            // later article the moment one article had it on, so shared-key
            // windows keep the flag for the session only.
            isKeepAbove: this.customStorageKey ? false : this.isKeepAbove,
            pinSide: this.pinSide,
            pinRestore: this.pinRestore,
            opacity: this.opacity,
            fontSize: this.fontSize,
            zoomLevel: this.zoomLevel,
            showPriceInTitle: this.showPriceInTitle,
            symbol: this.symbol
        };
    }

    /**
     * Best-effort persist of the reactive state.
     *
     * BUG-0786: a full quota — or a blocked-storage `SecurityError` — must not
     * throw into the global handler on every gesture-end save. `safeSave`
     * evicts cached entries and retries once for a quota hit; anything else is
     * logged here. The layout then simply does not survive a reload.
     */
    public saveState() {
        if (!this.persistent) return;
        try {
            // The `localStorage` property access itself throws when storage is
            // blocked, so it belongs inside the try.
            if (typeof localStorage === 'undefined') return;
            const ok = StorageHelper.safeSave(
                this.storageKey,
                JSON.stringify(this.persistedSnapshot),
            );
            if (!ok) {
                console.warn(
                    `[WindowBase] Layout for ${this.storageKey} could not be persisted; it will not survive a reload.`,
                );
            }
        } catch (e) {
            console.warn(
                `[WindowBase] Layout for ${this.storageKey} could not be persisted.`,
                e,
            );
        }
    }

    /** Rehydrate state from storage if available, then apply a matching rule. */
    private restoreState() {
        this.restoreSnapshot();
        this.applyWindowRule();
    }

    /** Rehydrate state from storage if available. */
    private restoreSnapshot() {
        if (typeof localStorage === 'undefined' || !this.persistent) return;
        try {
            const saved = localStorage.getItem(this.storageKey);
            if (saved) {
                const state = JSON.parse(saved);
                this.x = state.x ?? this.x;
                this.y = state.y ?? this.y;
                this.width = state.width ?? this.width;
                this.height = state.height ?? this.height;
                this.isMaximized = state.isMaximized ?? false;
                this.isMinimized = state.isMinimized ?? false;
                this.isPinned = state.isPinned ?? false;
                // Only a literal boolean restores the flag; a legacy snapshot
                // has no field, and a hand-edited string or number must not
                // lift a window above the others.
                this.isKeepAbove = state.isKeepAbove === true;
                const pinSide = state.pinSide;
                if (pinSide === "none") {
                    this.pinSide = "none";
                } else if (isSnapZone(pinSide)) {
                    this.pinSide = pinSide;
                }
                this.pinRestore = isPinRestore(state.pinRestore)
                    ? state.pinRestore
                    : null;
                this.opacity = state.opacity ?? this.opacity;
                // Through the setter: it owns the clamp, so a hand-edited or
                // legacy size cannot reach the window's type scale unbounded —
                // and a window that did not opt into the control keeps the
                // default rather than restoring a size it cannot step.
                if (typeof state.fontSize === "number") this.setFontSize(state.fontSize);
                this.zoomLevel = state.zoomLevel ?? this.zoomLevel;
                this.showPriceInTitle = state.showPriceInTitle ?? this.showPriceInTitle;
                this.symbol = state.symbol ?? this.symbol;
                if (state.x !== undefined || state.y !== undefined) {
                    this.hasRestoredPosition = true;
                }
            }
        } catch (e) {
            console.error("Failed to restore window state:", e);
        }
    }

    /**
     * FEAT-0743 — the size half of a rule patch, shared by the open path and
     * "Apply now" (FEAT-0770).
     *
     * A rule is entered, not measured, so it is clamped to the viewport on
     * both axes. For an aspect-locked type the clamp has to bound the *width*
     * by the height budget: `updateSize` derives the height from the width and
     * discards the value passed in, so clamping the height alone would let a
     * chart grow past the bottom of the screen.
     */
    private applyRuleSize(patch: WindowRulePatch) {
        if (patch.width === undefined && patch.height === undefined) return;

        const width = patch.width ?? this.width;
        const height = patch.height ?? this.height;
        if (typeof window === "undefined") {
            this.updateSize(width, height);
            return;
        }

        let boundedWidth = Math.min(width, window.innerWidth);
        if (this.aspectRatio) {
            const budget = Math.max(1, window.innerHeight - WINDOW_HEADER_HEIGHT);
            boundedWidth = Math.min(boundedWidth, budget * this.aspectRatio);
        }
        this.updateSize(boundedWidth, Math.min(height, window.innerHeight));
    }

    /**
     * FEAT-0743 — applies the enabled rule for this window type once, on
     * construction: after the registry defaults and the per-window snapshot.
     * It never runs on a live window, so editing or disabling a rule affects
     * the next open only and never fights a drag.
     *
     * FEAT-0769 — the match is instance-aware: a rule scoped to this window's
     * symbol wins over the type-wide one. The symbol is the one the window was
     * opened with (`ruleMatchSymbol`), captured before `restoreState()` runs,
     * so a snapshot cannot steer the match.
     *
     * Size and the maximized flag land here; the position is deferred to
     * `applyRulePosition()` (after the constructor's placement block). Every
     * value still goes through `updateSize`/`updatePosition`, the same clamp
     * path as a drag.
     */
    private applyWindowRule() {
        const rule = findWindowRule(readWindowRules(), this.windowType, {
            symbol: this.ruleMatchSymbol,
        });
        if (!rule) return;
        this.hasAppliedWindowRule = true;
        const patch = windowRulePatch(rule, this.closeOnBlur);
        this.pendingRulePatch = patch;

        if (patch.isMaximized === true && this.allowMaximize) {
            this.maximize();
            // The constructor's placement branch must not overwrite the rule
            // with stagger/cursor geometry.
            this.hasRestoredPosition = true;
            if (patch.isKeepAbove !== undefined) this.isKeepAbove = patch.isKeepAbove;
            return;
        }

        const hasGeometry =
            patch.x !== undefined ||
            patch.y !== undefined ||
            patch.width !== undefined ||
            patch.height !== undefined;
        // Explicit "not maximized", or any geometry, means the user wants a
        // floating window; geometry must not be dropped just because the
        // snapshot happened to be maximized.
        const wantsFloating = patch.isMaximized === false || hasGeometry;

        if (wantsFloating && this.isMaximized) {
            // A window closed while maximized persists the maximized rect
            // (0,0,viewport), not a floating rectangle. Drop it so the rule
            // (or the normal placement below) decides, instead of opening a
            // screen-sized "floating" window and persisting that as its
            // geometry on the next save.
            this.isMaximized = false;
            const layout = windowRegistry.getConfig(this.windowType).layout;
            if (patch.width === undefined) this.width = layout.width ?? this.width;
            if (patch.height === undefined) this.height = layout.height ?? this.height;
            this.hasRestoredPosition = false;
        }

        this.applyRuleSize(patch);

        if (patch.isKeepAbove !== undefined) {
            this.isKeepAbove = patch.isKeepAbove;
        }
    }

    /**
     * FEAT-0743 — applies the rule's stored position once the constructor has
     * placed the window. Only the axes the rule set are overwritten, so an
     * X-only rule keeps the centred/staggered Y instead of pinning it to 0.
     */
    private applyRulePosition() {
        const patch = this.pendingRulePatch;
        if (!patch || this.isMaximized) return;
        if (patch.x === undefined && patch.y === undefined) return;
        this.updatePosition(patch.x ?? this.x, patch.y ?? this.y);
    }

    /**
     * FEAT-0770 — applies `rule` to this live window ("Apply now").
     *
     * Deliberately the same machinery as the open path: every value goes
     * through `updateSize`/`updatePosition` and therefore the viewport clamps,
     * and a "maximized" rule reuses `maximize()` instead of assigning flags
     * directly. A minimized window is restored when the rule changes its
     * geometry, and a maximized one is brought back to floating first — a
     * rule's rectangle must not be applied to a window that cannot show it.
     *
     * Unlike the open path this runs on an existing window, so the snapshot is
     * written immediately: otherwise a reload would drop the applied geometry
     * while the rule keeps applying on the next open.
     *
     * Returns `false` when the rule does not apply at all (another window type,
     * or "maximized" on a type that cannot maximize).
     */
    public applyRuleNow(rule: WindowRule): boolean {
        // Same predicate the editor's button uses: a disabled rule does
        // nothing, and a scoped rule only ever touches its own instance. The
        // editor already checks this, but a second caller must not be able to
        // bypass it.
        if (
            !rule.enabled ||
            !ruleTargetsInstance(rule, this.windowType, this.symbol)
        ) {
            return false;
        }

        const patch = windowRulePatch(rule, this.closeOnBlur);
        const hasGeometry =
            patch.x !== undefined ||
            patch.y !== undefined ||
            patch.width !== undefined ||
            patch.height !== undefined;

        // An empty patch — a freshly added rule, or one whose only action the
        // target type cannot express — must not write a snapshot of state it
        // did not change.
        if (
            patch.isMaximized === undefined &&
            !hasGeometry &&
            patch.isKeepAbove === undefined
        ) {
            return true;
        }

        if (patch.isMaximized === true) {
            if (!this.allowMaximize) return false;
            if (this.isMinimized) this.restore();
            if (!this.isMaximized) this.maximize();
            if (patch.isKeepAbove !== undefined) {
                this.isKeepAbove = patch.isKeepAbove;
            }
            this.saveState();
            return true;
        }

        // Only a rule that asks for floating geometry (or explicitly declines
        // maximize) may pull a window out of its minimized/maximized state.
        // The restore path is what a user would use, and it keeps the stored
        // `last*` rectangle consistent with the header controls.
        //
        // A minimized window only comes back when the rule changes its
        // geometry (an invisible window cannot show it) or when it is also
        // maximized and has to be un-maximized first. A rule that merely says
        // "not maximized" leaves a window that is not maximized alone.
        if (patch.isMaximized === false || hasGeometry) {
            if (this.isMinimized && (hasGeometry || this.isMaximized)) {
                this.restore();
            }
            if (this.isMaximized) this.restore();
        }

        // A pinned window would otherwise keep showing the pin affordance
        // while sitting on the rule's rectangle, and the next unpin would
        // silently restore the pre-pin geometry over it.
        if (hasGeometry) this.detachPin();

        this.applyRuleSize(patch);
        // Any geometry change re-clamps the anchor, not only an explicit
        // x/y: growing a window that sits near an edge would otherwise leave
        // far less than the 38 % updatePosition guarantees on screen.
        if (hasGeometry) {
            this.updatePosition(patch.x ?? this.x, patch.y ?? this.y);
        }
        if (patch.isKeepAbove !== undefined) {
            this.isKeepAbove = patch.isKeepAbove;
        }

        this.saveState();
        return true;
    }

    /** Returns data necessary to recreate this window in a new session. */
    public serialize(): WindowSerializedState {
        return {
            type: this.windowType,
            id: this.id,
            title: this.title
        };
    }

    /** Mapping of registry config to internal state. */
    private applyConfig(config: WindowConfig) {
        const f = config.flags;
        this.isResizable = f.isResizable ?? true;
        this.isDraggable = f.isDraggable ?? true;
        this.isTransparent = f.isTransparent ?? false;
        this.enableGlassmorphism = f.enableGlassmorphism ?? true;
        this.enableBurningBorders = f.enableBurningBorders ?? true;
        this.allowZoom = f.allowZoom ?? false;
        this.allowFontSize = f.allowFontSize ?? false;
        this.allowMaximize = f.allowMaximize ?? true;
        this.allowMinimize = f.allowMinimize ?? true;
        this.showMaximizeButton = f.showMaximizeButton ?? this.allowMaximize;
        this.showMinimizeButton = f.showMinimizeButton ?? this.allowMinimize;
        this.canMinimizeToPanel = f.canMinimizeToPanel ?? true;
        this.persistent = f.persistent ?? true;
        this.allowMultipleInstances = f.allowMultipleInstances ?? false;
        this.centerByDefault = f.centerByDefault ?? false;
        this.showHeaderIndicators = f.showHeaderIndicators ?? false;
        this.allowFeedDuck = f.allowFeedDuck ?? true;
        this.isResponsive = f.isResponsive ?? false;
        this.edgeToEdgeBreakpoint = f.edgeToEdgeBreakpoint ?? 768;
        this.clampToViewport = f.clampToViewport ?? false;

        this.showIcon = f.showIcon ?? true;
        this.hasContextMenu = f.hasContextMenu ?? false;
        this.maxInstances = f.maxInstances ?? 0;
        this.closeOnBlur = f.closeOnBlur ?? this.closeOnBlur;
        this.autoScaling = f.autoScaling ?? false;
        this.showRightScale = f.showRightScale ?? false;
        this.showBackdrop = f.showBackdrop ?? false;

        this.headerAction = f.headerAction ?? 'none';
        this.headerButtons = f.headerButtons ?? [];
        this.pinSide = f.pinSide ?? 'none';
        this.doubleClickBehavior = normalizeDoubleClickBehavior(f.doubleClickBehavior);

        const l = config.layout;
        if (l.x !== undefined) this.x = l.x;
        if (l.y !== undefined) this.y = l.y;
        this.width = l.width ?? 640;
        this.height = l.height ?? 480;
        this.minWidth = l.minWidth ?? 200;
        this.minHeight = l.minHeight ?? 150;
        this.aspectRatio = l.aspectRatio ?? null;
        if (this.aspectRatio) {
            this.updateSize(this.width, this.height);
        }

        if (config.opacity !== undefined) this.opacity = config.opacity;
        if (config.defaultTitle && !this.title) this.title = config.defaultTitle;
    }

    /**
     * The Svelte component used as this window's content.
     *
     * Two shapes are valid:
     * - return a concrete component, when the view lives in the same layer as
     *   the window class;
     * - return `null`, when the view lives in `src/components/` and is
     *   resolved by `WindowFrame.svelte` through
     *   `src/components/shared/windows/windowViewLoaders.ts` (keyed by
     *   `windowType`). This keeps `.svelte` views out of `src/lib/` without an
     *   uphill `lib -> components` import. A class that chooses this shape
     *   MUST have a loader registered for every `windowType` it can carry,
     *   otherwise its window renders an empty frame.
     *
     * Left as `any`: ~15 window implementations each return a different
     * concrete component with its own specific (often required, non-optional)
     * prop signature, so Svelte's `Component<Props>` type is not
     * variant-compatible across all of them without widening every
     * implementation's props to match — a much larger, unrelated change than
     * this lint pass.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    abstract get component(): any;

    /** Hook for subclasses to pass additional props to the internal component. */
    get componentProps(): Record<string, unknown> {
        return {};
    }

    /** Marks the window as focused. Visuals are handled by WindowFrame. */
    focus() {
        this.isFocused = true;
    }

    /**
     * Updates window coordinates with viewport confinement.
     * Prevents window from being moved entirely off-screen.
     */
    updatePosition(x: number, y: number) {
        if (this.isMaximized) return;

        if (typeof window !== 'undefined') {
            const screenWidth = window.innerWidth;
            // Ensure at least 38% of the window stays within the horizontal viewport
            const minVisible = this.width * 0.38;
            const minX = -(this.width - minVisible);
            const maxX = screenWidth - minVisible;

            this.x = Math.max(minX, Math.min(maxX, x));

            // Vertical constraint: Header must always stay accessible (y >= 0)
            const screenHeight = window.innerHeight;
            const minVisibleY = this.height * 0.38;
            const maxY = screenHeight - minVisibleY;

            this.y = Math.max(0, Math.min(maxY, y));
        } else {
            this.x = x;
            this.y = y;
        }
    }

    /** Updates window dimensions with support for fixed aspect ratios. */
    updateSize(
        width: number,
        height: number,
        headerHeight: number = WINDOW_HEADER_HEIGHT,
        chromeWidth: number = 0,
    ) {
        if (this.isMaximized) return;

        let newWidth = Math.max(width, this.minWidth);
        let newHeight = Math.max(height, this.minHeight);

        if (this.aspectRatio) {
            // Aspect ratio applies to the CONTENT box: the outer width minus
            // horizontal chrome (borders), plus vertical chrome (header +
            // borders). Callers with DOM access (WindowFrame) pass measured
            // values; the fallbacks above apply everywhere else.
            newHeight = Math.round(
                (newWidth - chromeWidth) / this.aspectRatio + headerHeight,
            );
        }

        // Keep the intended size, then clamp for display. Storing the
        // unclamped value is what lets a viewport shrink be undone when it
        // grows back.
        this._desiredWidth = Math.round(newWidth);
        this._desiredHeight = Math.round(newHeight);
        this.applyViewportClamp();
    }

    /**
     * Caps an opted-in window to the viewport, using the desired (unclamped)
     * size so the window grows back when the viewport does. No-op for windows
     * that did not opt in, and while maximized.
     */
    private applyViewportClamp() {
        if (this.isMaximized) return;

        let newWidth = this._desiredWidth ?? this.width;
        let newHeight = this._desiredHeight ?? this.height;

        if (this.clampToViewport && typeof window !== 'undefined') {
            newWidth = Math.min(newWidth, window.innerWidth);
            newHeight = Math.min(newHeight, window.innerHeight);
        }

        this.width = Math.round(newWidth);
        this.height = Math.round(newHeight);
    }

    toggleMaximize() {
        if (!this.allowMaximize) return;

        if (this.isMaximized) {
            this.restore();
        } else {
            this.maximize();
        }
        this.saveState();
    }

    /** Full maximization (fills viewport). Stores floating state first. */
    maximize() {
        if (typeof window === 'undefined') return;
        this.lastX = this.x;
        this.lastY = this.y;
        this.lastWidth = this.width;
        this.lastHeight = this.height;

        this.x = 0;
        this.y = 0;
        this.width = window.innerWidth;
        this.height = window.innerHeight;
        this.isMaximized = true;
        this.refreshMaximizedZIndex();
    }

    /**
     * Restores the window from minimized or maximized state.
     * If minimized, it simply returns to its previous floating/maximized state.
     */
    restore() {
        if (this.isMinimized) {
            this.isMinimized = false;
            this.saveState();
            return;
        }
        if (this.isMaximized) {
            const wasResponsiveMaximized = this._wasResponsiveMaximized;
            this.x = this.lastX;
            this.y = this.lastY;
            this.width = this.lastWidth;
            this.height = this.lastHeight;
            this.isMaximized = false;
            this._wasResponsiveMaximized = false;

            // lastX/lastY were snapshotted before maximization and can be
            // stale if the viewport changed while the window was maximized
            // (e.g. user maximized, shrank the browser, then restores via
            // double-click). Re-clamp through updatePosition so the restored
            // geometry keeps at least 38% of the window inside the viewport.
            this.updatePosition(this.x, this.y);

            // Opted-in windows are capped to the viewport here too, so a
            // window restored on a smaller screen does not come back larger
            // than it. applyViewportClamp uses the desired size, so growing
            // the viewport again still restores it.
            if (this.clampToViewport) {
                this.applyViewportClamp();
                this.updatePosition(this.x, this.y);
            }

            // The responsive rule maximized this window and the viewport is
            // still small -- this restore is deliberately undoing that, so
            // suppress re-maximizing until the viewport actually grows past
            // the breakpoint. See BUG-0043.
            if (
                wasResponsiveMaximized &&
                this.isResponsive &&
                typeof window !== 'undefined' &&
                window.innerWidth < this.edgeToEdgeBreakpoint
            ) {
                this._responsiveOverridden = true;
            }

            this.saveState();
        }
    }

    /** Minimizes window to the docking bar. Content visibility is handled via CSS. */
    minimize() {
        if (!this.allowMinimize) return;
        this.isMinimized = true;
        this.isFocused = false;
        this.saveState();
    }

    /**
     * Pin the window to a half or a quarter of the usable viewport
     * (FEAT-0616, extended by FEAT-0738). The shell's sidebars, titlebar and
     * dock are measured at snap time so the window never sits under them.
     */
    snapToSide(zone: SnapZone) {
        if (typeof window === 'undefined' || this.isMinimized) return;

        // A snap from a maximized window records the pre-maximize floating
        // rectangle as the unpin target, not the full-viewport geometry.
        if (this.isMaximized) this.restore();

        if (!this.isPinned) {
            this.pinRestore = {
                x: this.x,
                y: this.y,
                width: this.width,
                height: this.height,
            };
        }

        const geometry = computeSnapGeometry(
            zone,
            window.innerWidth,
            window.innerHeight,
            readShellInsets(),
            this.minWidth,
            this.minHeight,
        );
        this.pinSide = zone;
        this.isPinned = true;
        this.isMaximized = false;
        this.x = geometry.x;
        this.y = geometry.y;
        this.width = geometry.width;
        this.height = geometry.height;
        this.saveState();
    }

    /**
     * FEAT-0742: flips the keep-above intent and persists it with the window's
     * existing snapshot. The caller that wants the window to move bands must
     * ask WindowManager to re-stack it; this class cannot reach the singleton
     * without a module cycle.
     */
    toggleKeepAbove() {
        this.isKeepAbove = !this.isKeepAbove;
        this.saveState();
    }

    /** Pinning logic (experimental tiling). */
    togglePin() {
        // A restored legacy snapshot can say isPinned without a known side;
        // it still needs the unpin path, otherwise the header control is inert.
        if (!this.isPinned && this.pinSide === 'none') return;

        if (this.isPinned) {
            this.isPinned = false;
            this.isMaximized = false;
            if (this.pinRestore) {
                this.x = this.pinRestore.x;
                this.y = this.pinRestore.y;
                this.width = this.pinRestore.width;
                this.height = this.pinRestore.height;
                // The rectangle was persisted; the viewport may have changed
                // since. Run it through the same size/position floors as
                // restore(), so a smaller screen cannot leave it off-screen
                // and a hand-edited snapshot cannot bypass minWidth/minHeight.
                this.updateSize(this.width, this.height);
                this.updatePosition(this.x, this.y);
                if (this.clampToViewport) {
                    this.applyViewportClamp();
                    this.updatePosition(this.x, this.y);
                }
                this.pinRestore = null;
            }
            this.saveState();
            return;
        }

        if (this.pinSide !== 'none') {
            this.snapToSide(this.pinSide);
            return;
        }

        this.isPinned = true;
        this.isMaximized = false;
        this.saveState();
    }

    /**
     * Releases a pinned window for a drag without jumping back to the
     * pre-snap rectangle. The window keeps the tiled geometry it was grabbed
     * at; `togglePin()` remains the explicit "undo the snap" path that
     * restores the floating rectangle. `pinSide` is kept so a later pin
     * (the header control, double-click on the assistant) can return to the
     * last side. A re-snap after this detach records the dragged rectangle as
     * the new restore target; the old pre-detach rectangle is intentionally
     * discarded because the user moved the window.
     */
    detachPin() {
        if (!this.isPinned) return;
        this.isPinned = false;
        this.pinRestore = null;
        this.saveState();
    }

    /**
     * Resolves what a header double-click should do while the window is not
     * minimized (minimizing/restoring a minimized window is a separate,
     * unconditional action the caller handles directly). Factored out of
     * WindowFrame.svelte, which previously duplicated this exact three-way
     * check in two separate double-click handlers.
     *
     * Total over the declared type: `applyConfig` normalizes a legacy
     * `'minimize'` before it can reach this method, so there is no cast here.
     */
    resolveDoubleClickAction(): 'maximize' | 'pin' | null {
        if (this.doubleClickBehavior === 'maximize' && this.allowMaximize) return 'maximize';
        if (this.doubleClickBehavior === 'pin') return 'pin';
        return null;
    }

    /**
     * BUG-0717 — whether the window title actually has an action.
     *
     * `headerAction === "toggle-mode"` alone is a promise the base class cannot
     * keep: the default handler is empty, so a registry entry can mark a title
     * actionable on a window that never overrode it. Comparing against the base
     * prototype makes the override, not the flag, the deciding fact — the frame
     * then never announces a button that answers nothing.
     */
    get titleIsActionable(): boolean {
        return (
            this.headerAction === "toggle-mode" &&
            this.onHeaderTitleClick !== WindowBase.prototype.onHeaderTitleClick
        );
    }

    // --- INTERACTION HOOKS (TO BE OVERRIDDEN BY SUBCLASSES) ---
    /** Triggered when the title text is clicked (if headerAction is 'toggle-mode'). */
    onHeaderTitleClick() { }
    /** Triggered by the export button in the header. */
    onHeaderExport() { }
    /** Triggered by the delete/trash button in the header. */
    onHeaderDelete() { }
    /** Triggered by the custom action button in the header. */
    onHeaderCustomAction() { }
    /** Triggered by the open in new tab button in the header. */
    onHeaderOpenInNewTab() { }

    /**
     * Returns a list of actions for the right-click settings menu.
     * Subclasses should call super.getContextMenuActions() and merge their own.
     */
    public getContextMenuActions(): ContextMenuAction[] {
        const actions: ContextMenuAction[] = [];

        // Base "Smash" (Close) action.
        actions.push({
            label: "Smash",
            icon: "🔨",
            danger: true,
            action: () => {
                // Actual closing is triggered by WindowFrame calling WindowManager.close
            }
        });

        return actions;
    }

    /** Requests the content to perform an auto-scaling operation (e.g. Fit to screen). */
    autoScale() { }

    // --- CORE FEATURE METHODS ---
    /** Increases content zoom by one step. Max 200%. */
    zoomIn() { if (this.allowZoom) this.zoomLevel = Math.min(this.zoomLevel + WINDOW_ZOOM_STEP, WINDOW_ZOOM_MAX); }
    /** Decreases content zoom by one step. Min 50%. */
    zoomOut() { if (this.allowZoom) this.zoomLevel = Math.max(this.zoomLevel - WINDOW_ZOOM_STEP, WINDOW_ZOOM_MIN); }
    resetZoom() { if (this.allowZoom) this.zoomLevel = WINDOW_ZOOM_DEFAULT; }

    /** Sets font size in pixels (Range: 8 - 32). */
    setFontSize(size: number) { if (this.allowFontSize) this.fontSize = Math.min(Math.max(size, WINDOW_FONT_MIN), WINDOW_FONT_MAX); }
}
