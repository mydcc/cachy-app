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

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { locale as svelteLocale } from "svelte-i18n";
import { Decimal } from "decimal.js";

const mockDeleteTrade = vi.fn();

vi.mock("../../services/app", () => ({
    app: {
        importFromCSV: vi.fn(),
        deleteTrade: (...args: unknown[]) => mockDeleteTrade(...args),
        updateTrade: vi.fn(),
        syncBitunixHistory: vi.fn(),
        exportToCSV: vi.fn(),
        clearJournal: vi.fn(),
    },
}));

import JournalContent from "./JournalContent.svelte";
import { app } from "../../services/app";
import { importReview } from "../../stores/importReview.svelte";
import WindowContainer from "./windows/WindowContainer.svelte";
import { journalState } from "../../stores/journal.svelte";
import { i18nReady, setLocale, updateEffectiveLocale } from "../../locales/i18n";
import { marketState } from "../../stores/market.svelte";
import { windowManager } from "../../lib/windows/WindowManager.svelte";
import type { JournalEntry } from "../../stores/types";

function makeEntry(overrides: Partial<JournalEntry> = {}): JournalEntry {
    return {
        id: "e-wave1",
        date: "2026-01-02T00:00:00.000Z",
        entryDate: "2026-01-02T00:00:00.000Z",
        exitDate: "2026-01-02T06:00:00.000Z",
        symbol: "BTCUSDT",
        tradeType: "long",
        status: "Won",
        accountSize: new Decimal(10000),
        riskPercentage: new Decimal(1),
        leverage: new Decimal(1),
        fees: new Decimal(0),
        entryPrice: new Decimal(100),
        stopLossPrice: new Decimal(90),
        totalRR: new Decimal("1"),
        totalNetProfit: new Decimal("100"),
        riskAmount: new Decimal(100),
        totalFees: new Decimal(0),
        maxPotentialProfit: new Decimal(0),
        notes: "",
        targets: [],
        calculatedTpDetails: [],
        isPaper: false,
        origin: "bot",
        botId: "bot-1",
        ruleId: "bot-1",
        strategyHash: "a".repeat(64),
        exitOrigin: "bot",
        tags: ["breakout"],
        ...overrides,
    };
}

let host: HTMLElement;
let windowHost: HTMLElement;
let component: ReturnType<typeof mount> | null = null;
let windowContainer: ReturnType<typeof mount> | null = null;

function render() {
    localStorage.clear();
    windowContainer = mount(WindowContainer, { target: windowHost });
    component = mount(JournalContent, { target: host });
    flushSync();
}

beforeEach(() => {
    if (typeof globalThis.ResizeObserver === "undefined") {
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        } as unknown as typeof ResizeObserver;
    }
    if (typeof globalThis.IntersectionObserver === "undefined") {
        globalThis.IntersectionObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        } as unknown as typeof IntersectionObserver;
    }
    mockDeleteTrade.mockReset();
    host = document.createElement("div");
    windowHost = document.createElement("div");
    document.body.appendChild(host);
    document.body.appendChild(windowHost);
    journalState.entries = [makeEntry()];
});

afterEach(() => {
    if (component !== null) {
        unmount(component);
        component = null;
    }
    if (windowContainer !== null) {
        unmount(windowContainer);
        windowContainer = null;
    }
    for (const w of [...windowManager.windows]) {
        windowManager.close(w.id);
    }
    host.remove();
    windowHost.remove();
    journalState.entries = [];
    localStorage.clear();
});

afterAll(() => {
    marketState.destroy();
});

describe("FEAT-0949 — Trading Journal Tab I UI/UX Wave 1", () => {
    it("sorts a symbol group without any known R after the one with a known R (BUG-1045)", () => {
        journalState.entries = [
            makeEntry({ id: "unknown", symbol: "ETHUSDT", isManual: false, stopLossPrice: new Decimal(0), riskAmount: new Decimal(0), totalRR: new Decimal(0) }),
            makeEntry({ id: "known", symbol: "BTCUSDT", isManual: false, stopLossPrice: new Decimal(90), riskAmount: new Decimal(10), totalRR: new Decimal("1") }),
        ];
        render();
        // Sort by R/R first: the column is hidden in grouped mode, the sort remains.
        const header = [...host.querySelectorAll("thead th")].find((th) => th.textContent?.trim().startsWith("R/R"));
        expect(header).toBeDefined();
        // Twice, ascending: by its zero alone the unknown group would then come first.
        header!.click();
        flushSync();
        header!.click();
        flushSync();
        host.querySelector<HTMLInputElement>('.pivot-toggle input[role="switch"]')!.click();
        flushSync();
        const order = [...host.querySelectorAll("tbody tr.group-header-row")].map((row) => row.querySelector(".col-symbol")?.textContent?.trim());
        expect(order.at(-1)).toContain("ETHUSDT");
    });

    it("renders zero native <select> elements in Tab I and keeps visible labels on filter dropdowns inside the filter popover", () => {
        render();

        const tableView = host.querySelector('[data-testid="journal-table-view"]');
        expect(tableView).not.toBeNull();
        expect(tableView!.querySelectorAll("select").length).toBe(0);

        // Popovers are collapsed by default so the toolbar stays on a single row
        expect(host.querySelector('[data-testid="filter-popover"]')).toBeNull();

        const filterBtn = host.querySelector<HTMLButtonElement>("#journal-filter-popover-btn");
        expect(filterBtn).not.toBeNull();
        expect(filterBtn!.getAttribute("aria-expanded")).toBe("false");
        filterBtn!.click();
        flushSync();

        expect(filterBtn!.getAttribute("aria-expanded")).toBe("true");
        const popover = host.querySelector('[data-testid="filter-popover"]');
        expect(popover).not.toBeNull();
        expect(popover!.querySelectorAll("select").length).toBe(0);

        for (const id of [
            "journal-filter-symbol",
            "journal-filter-origin",
            "journal-filter-bot",
            "journal-filter-status",
            "journal-filter-tag",
        ]) {
            const trigger = popover!.querySelector(`#${id}`);
            const label = popover!.querySelector(`label[for="${id}"]`);
            expect(trigger).not.toBeNull();
            expect(label).not.toBeNull();
            expect(label!.textContent?.trim().length).toBeGreaterThan(0);
        }

        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        flushSync();
        expect(host.querySelector('[data-testid="filter-popover"]')).toBeNull();
    });

    it("groups date-range inputs with quick presets inside the timeframe popover and highlights the active preset", () => {
        render();

        expect(host.querySelector('[data-testid="date-range-bar"]')).toBeNull();
        const timeframeBtn = host.querySelector<HTMLButtonElement>("#journal-timeframe-popover-btn");
        expect(timeframeBtn).not.toBeNull();
        timeframeBtn!.click();
        flushSync();

        const bar = host.querySelector('[data-testid="date-range-bar"]');
        expect(bar).not.toBeNull();

        const allBtn = bar!.querySelector("#quick-date-all");
        const todayBtn = bar!.querySelector<HTMLButtonElement>("#quick-date-today");
        expect(allBtn?.getAttribute("aria-pressed")).toBe("true");
        expect(todayBtn).not.toBeNull();

        todayBtn!.click();
        flushSync();

        expect(todayBtn!.getAttribute("aria-pressed")).toBe("true");
        expect(allBtn?.getAttribute("aria-pressed")).toBe("false");
    });

    it("defaults columnVisibility to the standard preset rather than all 24 columns", () => {
        render();

        const headers = Array.from(host.querySelectorAll("thead th")).map((th) =>
            th.textContent?.replace(/[▲▼]/g, "").trim(),
        );
        // Standard preset hides ATR/MAE/MFE/Notes by default while keeping PnL/R/R/Status visible
        expect(headers.some((h) => h?.includes("R/R"))).toBe(true);
        expect(host.querySelector("th.col-pnl")).not.toBeNull();
        expect(headers.some((h) => h === "ATR")).toBe(false);
        expect(headers.some((h) => h === "MAE")).toBe(false);
        expect(headers.some((h) => h === "MFE")).toBe(false);
    });

    it("uses an in-app confirmation modal instead of window.confirm() when deleting a trade", () => {
        const confirmSpy = vi.spyOn(window, "confirm");
        render();

        const deleteBtn = host.querySelector<HTMLButtonElement>(
            'td.col-action button[title="Delete"], td.col-action button[aria-label="Delete"]',
        );
        expect(deleteBtn).not.toBeNull();
        deleteBtn!.click();
        flushSync();

        expect(confirmSpy).not.toHaveBeenCalled();
        expect(mockDeleteTrade).not.toHaveBeenCalled();
        expect(windowHost.textContent).not.toContain("[object Object]");
        expect(windowHost.textContent).not.toContain("settings.confirmations.actions");
        expect(windowHost.textContent).toContain("Delete");

        // Cancel closes the modal without deleting
        const cancelBtn = Array.from(windowHost.querySelectorAll("button")).find(
            (btn) => btn.textContent?.trim() === "Cancel",
        );
        expect(cancelBtn).toBeDefined();
        cancelBtn!.click();
        flushSync();
        expect(mockDeleteTrade).not.toHaveBeenCalled();

        // Re-open and confirm
        deleteBtn!.click();
        flushSync();
        const confirmBtn = windowHost.querySelector<HTMLButtonElement>(
            "#confirm-delete-trade-btn",
        );
        expect(confirmBtn).not.toBeNull();
        expect(confirmBtn!.textContent?.trim()).toBe("Delete");
        confirmBtn!.click();
        flushSync();

        expect(mockDeleteTrade).toHaveBeenCalledWith("e-wave1");
        confirmSpy.mockRestore();
    });

    it("names a closed status and an unknown direction in the trader's language (BUG-1048)", async () => {
        await i18nReady;
        try {
            setLocale("de");
            await updateEffectiveLocale(false);
            await vi.waitFor(() => expect(get(svelteLocale)).toBe("de"), { timeout: 3_000 });
            journalState.entries = [makeEntry({ tradeType: "unknown", entryPrice: undefined, status: "Closed" })];
            render();
            const row = host.querySelector("td.col-action")!.closest("tr")!;
            expect(row.textContent).toContain("Geschlossen");
            expect(row.textContent).not.toContain("Closed");
            host.querySelector<HTMLButtonElement>('td.col-action button[aria-label="Löschen"], td.col-action button[title="Löschen"]')!.click();
            flushSync();
            expect(windowHost.querySelector("#confirm-delete-trade-btn")).not.toBeNull();
            expect(windowHost.textContent).toContain("UNBEKANNT");

            // The same trade in its symbol's group, beside the grid's result.
            journalState.entries = [...journalState.entries, makeEntry({ id: "e-grid" })];
            flushSync();
            host.querySelector<HTMLInputElement>('.pivot-toggle input[type="checkbox"]')!.click();
            flushSync();
            host.querySelector('[data-testid="journal-select-group-BTCUSDT.P"]')!.closest("tr")!.querySelector("button")!.click();
            flushSync();
            const nested = [...host.querySelectorAll("tr.nested-trade-row")].find((tr) => tr.textContent?.includes("#e-wave1"))!;
            expect(nested.textContent).toContain("Geschlossen");
            expect(nested.textContent).not.toContain("Closed");
        } finally {
            setLocale("en");
            await updateEffectiveLocale(false);
        }
    });

    it("finds a trade stored without .P under the written name (FEAT-1077)", async () => {
        journalState.entries = [makeEntry(), makeEntry({ id: "e-eth", symbol: "ETHUSDT" })];
        render();
        const search = host.querySelector<HTMLInputElement>(".journal-filters input")!;
        search.value = "btcusdt.p";
        search.dispatchEvent(new Event("input", { bubbles: true }));
        await vi.waitFor(() => {
            flushSync();
            const rows = [...host.querySelectorAll("tbody td.col-symbol")].map((td) => td.textContent!.trim());
            expect(rows).toEqual([expect.stringContaining("BTCUSDT.P")]);
        });
    });

    it("cancels an import whose journal window is already gone (FEAT-1078)", async () => {
        vi.mocked(app.importFromCSV).mockClear();
        render();
        const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
        Object.defineProperty(input, "files", { value: [new File(["a"], "a.csv")] });
        input.dispatchEvent(new Event("change", { bubbles: true }));
        const review = vi.mocked(app.importFromCSV).mock.calls[0][1];

        unmount(component!);
        component = null;
        const answer = await Promise.race([
            review("", {}),
            new Promise((resolve) => setTimeout(resolve, 20, "waiting")),
        ]);
        importReview.finish(null);
        expect(answer).toBeNull();
    });

    it("does not clutter Tab I with a manual Data Maintenance modal button", () => {
        render();
        expect(host.querySelector('[data-testid="maintenance-issue-badge"]')).toBeNull();
        expect(host.querySelector("#journal-maintenance-btn")).toBeNull();
    });
});
