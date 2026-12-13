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

import { tick } from "svelte";
import { SETTINGS_INDEX, type SettingsIndexEntry } from "./settingsIndex";

/** Set on the revealed setting; the settings window styles it. */
export const HIGHLIGHT_ATTR = "data-setting-highlight";
export const HIGHLIGHT_MS = 2000;

export interface RevealDeps {
    entries?: readonly SettingsIndexEntry[];
    /** Opens the entry's tab and sub-tab. Injected so this stays store-free. */
    select: (entry: SettingsIndexEntry) => void;
    /** Reports a result that could not be shown. */
    warn: (message: string, detail: Record<string, unknown>) => void;
}

let clearTimer: ReturnType<typeof setTimeout> | undefined;
let highlighted: HTMLElement | undefined;

function clearHighlight(): void {
    if (clearTimer !== undefined) clearTimeout(clearTimer);
    clearTimer = undefined;
    highlighted?.removeAttribute(HIGHLIGHT_ATTR);
    highlighted = undefined;
}

/**
 * Nearest ancestor that scrolls vertically. Null when the page itself scrolls.
 * Used only to notice a setting taller than the box it is shown in.
 */
function scrollContainer(el: HTMLElement): HTMLElement | null {
    for (let node = el.parentElement; node; node = node.parentElement) {
        const { overflowY } = getComputedStyle(node);
        const scrolls = overflowY === "auto" || overflowY === "scroll";
        if (scrolls && node.scrollHeight > node.clientHeight) return node;
    }
    return null;
}

/**
 * Take the trader to a setting: open its tab, scroll to it, highlight it.
 *
 * Focus goes to the setting's container and never to its control, so pressing
 * Enter on a search result cannot flip a toggle (risk limits, confirmations).
 * Returns false, and says why, when the setting is unknown or not on the page;
 * a search result that silently goes nowhere would look like a working search.
 */
export async function revealSetting(
    id: string,
    { entries = SETTINGS_INDEX, select, warn }: RevealDeps,
): Promise<boolean> {
    const entry = entries.find((e) => e.id === id);
    if (!entry) {
        warn("settings search: unknown setting id", { id });
        return false;
    }

    select(entry);
    await tick();

    const el = document.querySelector<HTMLElement>(
        `[data-setting-id="${CSS.escape(id)}"]`,
    );
    if (!el) {
        warn("settings search: setting is indexed but not on the page", { id, tab: entry.tab, subTab: entry.subTab });
        return false;
    }

    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    // A block taller than its scrollport cannot be shown whole. Centering it
    // would leave its heading — the words the trader searched — above the
    // viewport, so it is aligned to the top instead.
    const scroller = scrollContainer(el);
    const tallerThanScrollport = scroller !== null && el.offsetHeight > scroller.clientHeight;
    el.scrollIntoView({
        block: tallerThanScrollport ? "start" : "center",
        behavior: reduceMotion ? "auto" : "smooth",
    });
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
    el.focus({ preventScroll: true });

    clearHighlight();
    el.setAttribute(HIGHLIGHT_ATTR, "");
    highlighted = el;
    clearTimer = setTimeout(clearHighlight, HIGHLIGHT_MS);
    return true;
}
