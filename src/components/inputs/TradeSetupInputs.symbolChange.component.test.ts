// @vitest-environment happy-dom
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
 * BUG-1016 — the price fields buffer their text and ignore the store while they
 * have the focus. A favourite chosen by hotkey changes the symbol without a
 * blur, so the old text stayed and the next keystroke wrote it back.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";

vi.mock("../../services/app", () => ({
    app: {
        fetchAllAnalysisData: vi.fn(async () => undefined),
        updateSymbolSuggestions: vi.fn(),
    },
}));
vi.mock("../../services/fundingRateService.svelte", () => ({
    fundingRateService: { historyState: {}, fetchHistory: vi.fn(async () => undefined) },
}));
vi.mock("../../services/trackingService", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../services/trackingService")>()),
    trackCustomEvent: vi.fn(),
}));
vi.mock("../../lib/windows/WindowManager.svelte", () => ({ windowManager: { open: vi.fn() } }));
vi.mock("../../lib/windows/implementations/SymbolPickerWindow.svelte", () => ({
    SymbolPickerWindow: class {},
}));
vi.mock("../../locales/i18n", async () => {
    const { i18nModule } = await import("../../tests/helpers/i18nMessages");
    const { writable } = await import("svelte/store");
    return { ...i18nModule(), locale: writable("en"), i18nReady: Promise.resolve() };
});

import Bound from "./__fixtures__/TradeSetupInputsBound.svelte";
import { tradeState } from "../../stores/trade.svelte";

let host: HTMLElement;
let component: Record<string, unknown> | null = null;

function field(id: string): HTMLInputElement {
    const el = host.querySelector<HTMLInputElement>(`#${id}`);
    if (!el) throw new Error(`#${id} not rendered`);
    return el;
}

function focus(id: string): HTMLInputElement {
    const el = field(id);
    el.focus();
    flushSync();
    expect(document.activeElement).toBe(el);
    return el;
}

/** What a keystroke or a spin button does: extend whatever the field shows. */
function append(el: HTMLInputElement, text: string) {
    el.value += text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}

beforeEach(() => {
    tradeState.resetInputs(false, false);
    tradeState.symbol = "SOLUSDT";
    tradeState.entryPrice = "62.5";
    tradeState.stopLossPrice = "61";
    tradeState.atrValue = "0.5";
    tradeState.atrMode = "manual";
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component) unmount(component as never);
    component = null;
    host.remove();
    tradeState.resetInputs(false, false);
});

const FIELDS = [
    ["entry-price-input", "entryPrice", false],
    ["stop-loss-price-input", "stopLossPrice", false],
    ["atr-value-input", "atrValue", true],
] as const;

describe("BUG-1016 — a focused price field and a change of symbol", () => {
    it.each(FIELDS)("#%s gives up the old text", (id, key, useAtrSl) => {
        tradeState.useAtrSl = useAtrSl;
        component = mount(Bound, { target: host }) as never;
        flushSync();
        const el = focus(id);
        expect(el.value).toBe(tradeState[key]);

        tradeState.symbol = "BTCUSDT";
        flushSync();

        expect(document.activeElement).toBe(el);
        expect(el.value).toBe("");
        append(el, "9");
        expect(tradeState[key]).toBe("9");
    });

    it.each(FIELDS)("#%s keeps half-typed text for the same symbol", (id, key, useAtrSl) => {
        tradeState.useAtrSl = useAtrSl;
        component = mount(Bound, { target: host }) as never;
        flushSync();
        const el = focus(id);
        const before = tradeState[key];
        el.value = "";
        append(el, "7.");
        const typed = el.value;

        tradeState.symbol = "sol/usdt";
        flushSync();
        expect(el.value).toBe(typed);
        tradeState.symbol = "";
        flushSync();
        tradeState.symbol = "SOLUSDT";
        flushSync();

        expect(el.value).toBe(typed);
        expect(tradeState[key]).toBe(before);
    });
});
