// @vitest-environment jsdom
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
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { locale as svelteLocale } from "svelte-i18n";
import { i18nReady, setLocale, updateEffectiveLocale } from "../../../locales/i18n";
import JournalStatistics from "./JournalStatistics.svelte";

let host: HTMLElement;
let component: ReturnType<typeof mount> | null = null;

beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component !== null) {
        unmount(component);
        component = null;
    }
    host.remove();
});

describe("FEAT-0998 — JournalStatistics writes figures in the app's language", () => {
    function renderFull() {
        component = mount(JournalStatistics, {
            target: host,
            props: {
                isPro: true,
                performanceData: {
                    totalTrades: 4,
                    totalPnl: 1234.5,
                    winRate: 59.5,
                    profitFactor: 1.25,
                    maxDrawdown: 2000.75,
                },
                qualityData: { avgR: 0.5 },
            },
        });
        flushSync();
        return host.textContent ?? "";
    }

    function renderCustom(
        performanceData: {
            totalTrades: number;
            totalPnl: number | null;
            winRate: number | null;
            profitFactor: number | null;
            maxDrawdown: number | null;
        },
        avgR: number | null,
        minimal = false,
    ) {
        component = mount(JournalStatistics, {
            target: host,
            props: { isPro: true, minimal, performanceData, qualityData: { avgR } },
        });
        flushSync();
        return host.textContent ?? "";
    }

    it("groups and separates the English figures", () => {
        const text = renderFull();

        expect(text).toContain("+1,234.50 USDT");
        expect(text).toContain("59.5%");
        expect(text).toContain("1.25");
        expect(text).toContain("0.50R");
        expect(text).toContain("-2,000.75 USDT");
    });

    it("writes the German decimal comma and thousands point", async () => {
        await i18nReady;
        setLocale("de");
        await updateEffectiveLocale(false);
        await vi.waitFor(() => expect(get(svelteLocale)).toBe("de"), { timeout: 3_000 });
        try {
            const text = renderFull();

            expect(text).toContain("+1.234,50 USDT");
            expect(text).toContain("59,5%");
            expect(text).toContain("1,25");
            expect(text).toContain("0,50R");
            expect(text).toContain("-2.000,75 USDT");
            expect(text).not.toContain("1234.50");
        } finally {
            setLocale("en");
            await updateEffectiveLocale(false);
        }
    });

    it("rounds an exact .xx5 tie half-up (Decimal), unlike toFixed", () => {
        const text = renderCustom(
            { totalTrades: 4, totalPnl: 1.005, winRate: 50, profitFactor: 1, maxDrawdown: 10 },
            0,
        );

        expect(text).toContain("+1.01 USDT");
        expect(text).toContain("-10.00 USDT");
    });

    it("shows no sign or negative tone for figures that round to zero", () => {
        const text = renderCustom(
            { totalTrades: 4, totalPnl: -0.004, winRate: 50, profitFactor: 1, maxDrawdown: 0.004 },
            0,
        );

        expect(text).toContain("0.00 USDT");
        expect(text).not.toContain("-0.00");
        expect(host.querySelector(".stat-value.negative")).toBeNull();
    });

    it("writes the minimal tiles in the app's language too", () => {
        const text = renderCustom(
            {
                totalTrades: 4,
                totalPnl: 1234.5,
                winRate: 59.5,
                profitFactor: 1.25,
                maxDrawdown: 2000.75,
            },
            0.5,
            true,
        );

        expect(text).toContain("+1,235 USDT");
        expect(text).toContain("60%");
        expect(text).toContain("1.3");
        expect(text).toContain("0.5R");
        expect(text).toContain("-2,001 USDT");
    });
});

describe("BUG-0950 — JournalStatistics null/Infinity display", () => {
    it("renders — instead of 0 / 0.0R / Infinity when metrics lack a valid basis or there are 0 trades", () => {
        component = mount(JournalStatistics, {
            target: host,
            props: {
                isPro: true,
                minimal: true,
                performanceData: {
                    totalTrades: 0,
                    totalPnl: null,
                    winRate: null,
                    profitFactor: null,
                    maxDrawdown: null,
                },
                qualityData: {
                    avgR: null,
                },
            },
        });
        flushSync();

        const values = Array.from(host.querySelectorAll(".mini-value")).map((el) =>
            el.textContent?.trim(),
        );
        expect(values).toEqual(["—", "—", "—", "0", "—", "—"]);
        expect(host.textContent).not.toContain("0.0R");
        expect(host.textContent).not.toContain("Infinity");
    });

    it("renders — for Infinity profitFactor and null avgR even when trades exist", () => {
        component = mount(JournalStatistics, {
            target: host,
            props: {
                isPro: true,
                minimal: true,
                performanceData: {
                    totalTrades: 2,
                    totalPnl: 200,
                    winRate: 100,
                    profitFactor: Infinity,
                    maxDrawdown: 0,
                },
                qualityData: {
                    avgR: null,
                },
            },
        });
        flushSync();

        const values = Array.from(host.querySelectorAll(".mini-value")).map((el) =>
            el.textContent?.trim(),
        );
        expect(values).toEqual(["+200 USDT", "100%", "—", "2", "—", "—"]);
        expect(host.textContent).not.toContain("Infinity");
    });
});
