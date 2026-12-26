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
import { Decimal } from "decimal.js";

vi.mock("../../services/app", () => ({
    app: {
        importFromCSV: vi.fn(),
        deleteTrade: vi.fn(),
        updateTrade: vi.fn(),
        syncBitunixHistory: vi.fn(),
        exportToCSV: vi.fn(),
        clearJournal: vi.fn(),
    },
}));

vi.mock("./charts/LineChart.svelte", async () => ({
    default: (await import("../../tests/helpers/ChartDataSpy.svelte")).default,
}));
vi.mock("./charts/BarChart.svelte", async () => ({
    default: (await import("../../tests/helpers/ChartDataSpy.svelte")).default,
}));
vi.mock("./charts/DoughnutChart.svelte", async () => ({
    default: (await import("../../tests/helpers/ChartDataSpy.svelte")).default,
}));

import JournalContent from "./JournalContent.svelte";
import { calculator } from "../../lib/calculator";
import { journalState } from "../../stores/journal.svelte";
import type { WindowBase } from "../../lib/windows/WindowBase.svelte";
import type { JournalEntry } from "../../stores/types";

function makeTrade(id: string, symbol = "BTCUSDT", pnl = "100"): JournalEntry {
    return {
        id,
        date: "2026-12-01T10:00:00.000Z",
        entryDate: "2026-12-01T10:00:00.000Z",
        exitDate: "2026-12-01T12:00:00.000Z",
        symbol,
        tradeType: "long",
        status: new Decimal(pnl).isNegative() ? "Lost" : "Won",
        accountSize: new Decimal(10000),
        riskPercentage: new Decimal(1),
        leverage: new Decimal(5),
        fees: new Decimal(1),
        entryPrice: new Decimal(95000),
        stopLossPrice: new Decimal(94000),
        totalRR: new Decimal("2"),
        totalNetProfit: new Decimal(pnl),
        riskAmount: new Decimal(50),
        totalFees: new Decimal(2),
        maxPotentialProfit: new Decimal(200),
        notes: "",
        targets: [],
        calculatedTpDetails: [],
        isPaper: false,
    } as JournalEntry;
}

describe("FEAT-0965 — tab-local analytics derivations in JournalContent", () => {
    let host: HTMLDivElement;
    let mounted: ReturnType<typeof mount> | null = null;

    beforeEach(async () => {
        host = document.createElement("div");
        document.body.appendChild(host);
        await journalState.ready;
        journalState.entries = [makeTrade("t-1", "BTCUSDT", "120")];
    });

    afterEach(() => {
        if (mounted) {
            unmount(mounted);
            mounted = null;
        }
        host.remove();
        vi.restoreAllMocks();
    });

    it("does not run Overview KPI derivations while Tab I (Table) is active even with a window prop, and computes them on switch", () => {
        const perfSpy = vi.spyOn(calculator, "calculatePerformanceStats");
        const journalSpy = vi.spyOn(calculator, "calculateJournalStats");
        const winStub = { headerSnippet: null } as unknown as WindowBase;

        mounted = mount(JournalContent, { target: host, props: { window: winStub } });
        flushSync();

        expect(perfSpy).not.toHaveBeenCalled();
        expect(journalSpy).not.toHaveBeenCalled();
        expect(winStub.headerSnippet).toBeNull();

        // Background journal mutations on Tab I must not trigger Overview KPIs
        journalState.entries = [
            ...journalState.entries,
            makeTrade("t-2", "ETHUSDT", "80"),
        ];
        flushSync();

        expect(perfSpy).not.toHaveBeenCalled();
        expect(journalSpy).not.toHaveBeenCalled();
        expect(winStub.headerSnippet).toBeNull();

        // Switching to Overview immediately computes up-to-date KPIs and attaches headerStats
        const overviewTabBtn = host.querySelectorAll<HTMLButtonElement>(
            ".main-tab-nav .tab-btn",
        )[1];
        expect(overviewTabBtn).toBeDefined();
        overviewTabBtn.click();
        flushSync();

        expect(perfSpy).toHaveBeenCalledTimes(1);
        expect(journalSpy).toHaveBeenCalledTimes(1);
        expect(perfSpy.mock.calls[0][0]).toHaveLength(2);
        expect(winStub.headerSnippet).not.toBeNull();
    });

    it("gates symbol grouping to active Table tab with groupBySymbol enabled", () => {
        const symbolSpy = vi.spyOn(calculator, "calculateSymbolPerformance");
        journalState.entries = [
            makeTrade("g-1", "BTCUSDT", "100"),
            makeTrade("g-2", "BTCUSDT", "50"),
            makeTrade("g-3", "SOLUSDT", "-20"),
        ];

        mounted = mount(JournalContent, { target: host, props: {} });
        flushSync();

        expect(symbolSpy).not.toHaveBeenCalled();

        const groupToggle = host.querySelector<HTMLInputElement>(
            '.pivot-toggle input[role="switch"]',
        );
        expect(groupToggle).not.toBeNull();
        groupToggle!.click();
        flushSync();

        expect(symbolSpy).toHaveBeenCalledTimes(1);
        expect(symbolSpy.mock.calls[0][0]).toHaveLength(3);
        expect(host.textContent).toContain("BTCUSDT");
        expect(host.textContent).toContain("SOLUSDT");
        expect(host.textContent).toContain("150");

        const overviewTabBtn = host.querySelectorAll<HTMLButtonElement>(
            ".main-tab-nav .tab-btn",
        )[1];
        expect(overviewTabBtn).toBeDefined();
        overviewTabBtn.click();
        flushSync();

        const countBeforeMutation = symbolSpy.mock.calls.length;
        journalState.entries = [...journalState.entries, makeTrade("g-4", "ETHUSDT", "40")];
        flushSync();
        expect(symbolSpy.mock.calls.length).toBe(countBeforeMutation);
    });

    it("keeps a trade whose result is missing in sight, without counting it (BUG-1047)", () => {
        const missing = (id: string, symbol: string) => ({
            ...makeTrade(id, symbol, "7"),
            status: "Open" as const,
            totalFees: new Decimal("77.77"),
            unresolvedSince: "2026-12-26T17:00:00.000Z",
        });
        journalState.entries = [makeTrade("m-1", "BTCUSDT", "100"), missing("m-2", "BTCUSDT"), missing("m-3", "SOLUSDT")];
        mounted = mount(JournalContent, { target: host, props: {} });
        flushSync();
        host.querySelector<HTMLInputElement>('.pivot-toggle input[role="switch"]')!.click();
        flushSync();

        const groups = [...host.querySelectorAll(".group-header-row")].map((row) => row.textContent ?? "");
        expect(groups).toHaveLength(2);
        expect(groups.find((text) => text.includes("SOLUSDT"))).toMatch(/\b0 /);
        expect(groups.join()).not.toContain("77.77");
    });
});
