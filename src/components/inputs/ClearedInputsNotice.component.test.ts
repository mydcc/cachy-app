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
 * BUG-1016 — the form says what a change of symbol removed, until the trader
 * has entered it again. Runs against the real store: the text is only right if
 * both agree on what is missing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import en from "../../locales/locales/en.json";
import de from "../../locales/locales/de.json";

vi.mock("../../locales/i18n", async () => {
    const { i18nModule } = await import("../../tests/helpers/i18nMessages");
    const { writable } = await import("svelte/store");
    return { ...i18nModule(), locale: writable("en"), i18nReady: Promise.resolve() };
});

import ClearedInputsNotice from "./ClearedInputsNotice.svelte";
import { tradeState } from "../../stores/trade.svelte";

const copy = en.dashboard.clearedInputs;

let host: HTMLElement;
let component: Record<string, unknown> | null = null;

function region(): HTMLElement {
    const el = host.querySelector<HTMLElement>("[data-testid='cleared-inputs-notice']");
    if (!el) throw new Error("notice region not rendered");
    return el;
}

function text(): string {
    flushSync();
    return region().textContent?.trim() ?? "";
}

beforeEach(() => {
    tradeState.resetInputs(false, false);
    tradeState.symbol = "SOLUSDT";
    tradeState.useAtrSl = false;
    tradeState.stopLossPrice = "61";
    tradeState.targets = [{ price: "63", percent: "100", isLocked: false }];
    host = document.createElement("div");
    document.body.appendChild(host);
    component = mount(ClearedInputsNotice, { target: host }) as never;
    flushSync();
});

afterEach(() => {
    if (component) unmount(component as never);
    component = null;
    host.remove();
    tradeState.resetInputs(false, false);
});

describe("ClearedInputsNotice", () => {
    it("is an empty live region until something was removed", () => {
        expect(region().getAttribute("role")).toBe("status");
        expect(text()).toBe("");

        tradeState.symbol = "sol";
        expect(text()).toBe("");
    });

    it("names what a change of symbol removed", () => {
        tradeState.symbol = "LINKUSDT";

        expect(text()).toContain(copy.targets);
        expect(text()).toContain(copy.stopLoss);
        expect(text()).not.toContain(copy.positionSize);
        expect(text()).not.toContain("{fields}");
    });

    it("drops what has been entered again and does not bring it back", () => {
        tradeState.symbol = "LINKUSDT";
        flushSync();
        tradeState.targets[0].price = "9";

        expect(text()).not.toContain(copy.targets);
        expect(text()).toContain(copy.stopLoss);

        tradeState.targets[0].price = null;
        expect(text()).not.toContain(copy.targets);

        tradeState.stopLossPrice = "7";
        expect(text()).toBe("");
    });

    it("takes one filled target of several as entered again", () => {
        tradeState.targets = [
            { price: "63", percent: "50", isLocked: false },
            { price: "64", percent: "50", isLocked: false },
        ];
        tradeState.symbol = "LINKUSDT";
        flushSync();
        tradeState.targets[1].price = "9";

        expect(text()).not.toContain(copy.targets);
    });

    it("can be dismissed", () => {
        tradeState.symbol = "LINKUSDT";
        flushSync();
        const button = region().querySelector("button");
        if (!button) throw new Error("dismiss button not rendered");
        const description = button.getAttribute("aria-describedby") ?? "";
        expect(document.getElementById(description)?.textContent).toContain(copy.stopLoss);
        button.focus();
        button.click();

        expect(text()).toBe("");
        // Not <body>: the keyboard would start over at the top of the page.
        expect(document.activeElement).toBe(region());
        // happy-dom focuses any element; a browser needs the attribute.
        expect(region().getAttribute("tabindex")).toBe("-1");
    });

    it("has the same texts in German", () => {
        expect(Object.keys(de.dashboard.clearedInputs).sort()).toEqual(Object.keys(copy).sort());
        expect(de.dashboard.clearedInputs.message).toContain("{fields}");
    });
});
