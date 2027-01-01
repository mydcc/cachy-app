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

/*
 * FEAT-0998 slice 2 — the profit and the R/R in the TP row header are written
 * in the app's language. A German trader reads `1.235` and `2,50`; reading
 * `1,235` as one and a bit would be off by a factor of 1000.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { Decimal } from "decimal.js";
import { app } from "../../services/app";
import type { Writable } from "svelte/store";

const settingsStateMock = vi.hoisted(() => ({ showTooltips: true }));
vi.mock("../../stores/settings.svelte", () => ({ settingsState: settingsStateMock }));

const tradeStateMock = vi.hoisted(() => ({ targets: [] as unknown[], update: vi.fn() }));
vi.mock("../../stores/trade.svelte", () => ({ tradeState: tradeStateMock }));

vi.mock("../../services/app", () => ({ app: { adjustTpPercentages: vi.fn() } }));
vi.mock("../../services/trackingService", () => ({ trackCustomEvent: vi.fn() }));
vi.mock("../../actions/tracking", () => ({ trackClick: () => ({ destroy() {} }) }));
vi.mock("../../actions/inputEnhancements", () => ({
    enhancedInput: () => ({ destroy() {} }),
}));

const holder = vi.hoisted(() => ({ locale: null as unknown as Writable<string> }));

vi.mock("../../locales/i18n", async () => {
    const { readable: r, writable: w } = await import("svelte/store");
    holder.locale = w("en");
    return {
        _: r((key: string) => key),
        locale: holder.locale,
        setLocale: vi.fn(),
    };
});

import TakeProfitRow from "./TakeProfitRow.svelte";

let host: HTMLElement;
let component: Record<string, unknown> | null = null;

function render(netProfit: string, riskRewardRatio: string) {
    component = mount(TakeProfitRow, {
        target: host,
        props: {
            index: 0,
            price: "70000",
            percent: "30",
            isLocked: false,
            tpDetail: {
                netProfit: new Decimal(netProfit),
                riskRewardRatio: new Decimal(riskRewardRatio),
            } as never,
        },
    }) as unknown as Record<string, unknown>;
    flushSync();
}

function header(): string {
    return (host.textContent ?? "").replace(/\s+/g, " ");
}

beforeEach(() => {
    holder.locale.set("en");
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component) unmount(component);
    component = null;
    host.remove();
});

describe("TakeProfitRow figures", () => {
    it("writes a large profit and the R/R with English separators", () => {
        render("1234.5", "2.5");

        expect(header()).toContain("+$1,235");
        expect(header()).toContain("R/R: 2.50");
    });

    it("writes English-format numbers in the German UI", () => {
        holder.locale.set("de");
        render("1234.5", "2.5");

        expect(header()).toContain("+$1,235");
        expect(header()).toContain("R/R: 2.50");
    });

    it("does not stack a plus on a negative profit", () => {
        holder.locale.set("de");
        render("-12.345", "1");

        expect(header()).toContain("$-12.35");
        expect(header()).not.toContain("+$");
    });

    it("keeps four places for a profit below 0.1 and two below 1000", () => {
        holder.locale.set("de");
        render("0.05", "1");
        expect(header()).toContain("+$0.0500");
        unmount(component as Record<string, unknown>);
        component = null;

        render("12.345", "1");
        expect(header()).toContain("+$12.35");
    });
});

describe("BUG-1028 — an unreadable share changes no other row", () => {
    it("keeps the text and redistributes nothing", () => {
        tradeStateMock.targets = [{ price: "70000", percent: "30", isLocked: false }];
        render("1", "1");
        const input = Array.from(host.querySelectorAll("input")).find((i) => i.value === "30")!;
        vi.mocked(app.adjustTpPercentages).mockClear();

        input.value = "3..0";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();

        expect(app.adjustTpPercentages).not.toHaveBeenCalled();
        expect(input.value).toBe("3..0");
        // Stored as nothing: further down, "3..0" would be read as 30.
        const write = tradeStateMock.update.mock.lastCall![0] as (s: object) => {
            targets: Array<{ percent: unknown }>;
        };
        expect(write({ targets: tradeStateMock.targets }).targets[0].percent).toBeNull();
    });
});

describe("BUG-1028 — an unreadable target price", () => {
    it("stores nothing and keeps the text", () => {
        tradeStateMock.targets = [{ price: "70000", percent: "30", isLocked: false }];
        render("1", "1");
        const input = host.querySelector<HTMLInputElement>("#tp-price-0")!;
        tradeStateMock.update.mockClear();

        input.value = "1.000,5";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();

        const write = tradeStateMock.update.mock.lastCall![0] as (s: object) => {
            targets: Array<{ price: unknown }>;
        };
        expect(write({ targets: tradeStateMock.targets }).targets[0].price).toBeNull();
        expect(input.value).toBe("1.000,5");
    });
});
