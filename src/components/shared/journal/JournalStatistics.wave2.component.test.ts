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

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushSync, mount, unmount } from "svelte";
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

describe("BUG-0949 — JournalStatistics null/Infinity display", () => {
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
        expect(values).toEqual(["+200 USDT", "100%", "—", "2", "—", "-0 USDT"]);
        expect(host.textContent).not.toContain("Infinity");
    });
});
