// @vitest-environment jsdom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { Decimal } from "decimal.js";

const mockRepairTradesAtr = vi.hoisted(() =>
    vi.fn(async () => ({ processed: 0, failed: 0, repaired: 0 })),
);

vi.mock("../../../services/app", () => ({
    app: {
        importFromCSV: vi.fn(),
        deleteTrade: vi.fn(),
        updateTrade: vi.fn(),
        syncBitunixHistory: vi.fn(),
        exportToCSV: vi.fn(),
        clearJournal: vi.fn(),
    },
}));

vi.mock("../../../services/dataRepairService", async (importOriginal) => {
    const original =
        await importOriginal<typeof import("../../../services/dataRepairService")>();
    return {
        ...original,
        dataRepairService: {
            ...original.dataRepairService,
            repairTradesAtr: mockRepairTradesAtr,
            scanForInvalidSymbols: vi.fn(() => 0),
            scanForMissingAtr: vi.fn(() => 0),
            scanForMissingMfeMae: vi.fn(() => 0),
        },
    };
});

import JournalContent from "../JournalContent.svelte";
import { journalState } from "../../../stores/journal.svelte";
import { marketState } from "../../../stores/market.svelte";
import { tradeState } from "../../../stores/trade.svelte";
import { uiState } from "../../../stores/ui.svelte";
import type { JournalEntry } from "../../../stores/types";

function makeEntry(overrides: Partial<JournalEntry> = {}): JournalEntry {
    return {
        id: "t-default",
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
        ...overrides,
    };
}

let host: HTMLElement;
let component: ReturnType<typeof mount> | null = null;

function render(entries: JournalEntry[]) {
    localStorage.clear();
    journalState.entries = entries;
    component = mount(JournalContent, { target: host });
    flushSync();
}

function toggleCheckbox(selector: string) {
    const cb = host.querySelector<HTMLInputElement>(selector);
    expect(cb).not.toBeNull();
    cb!.click();
    flushSync();
    return cb!;
}

function chooseBulkTimeframe(tf: string) {
    const trigger = host.querySelector<HTMLButtonElement>(
        '[data-testid="journal-bulk-timeframe-select"]',
    );
    expect(trigger).not.toBeNull();
    trigger!.click();
    flushSync();

    const opt = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]')).find(
        (el) => el.textContent?.trim() === tf,
    );
    expect(opt).toBeDefined();
    opt!.click();
    flushSync();
}

async function flushAsync() {
    for (let i = 0; i < 6; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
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
    mockRepairTradesAtr.mockReset();
    mockRepairTradesAtr.mockResolvedValue({ processed: 0, failed: 0, repaired: 0 });
    vi.spyOn(uiState, "showToast").mockImplementation(() => {});
    tradeState.journalSearchQuery = "";
    tradeState.journalFilterStatus = "all";
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component !== null) {
        unmount(component);
        component = null;
    }
    host.remove();
    journalState.entries = [];
    tradeState.journalSearchQuery = "";
    tradeState.journalFilterStatus = "all";
    vi.restoreAllMocks();
    localStorage.clear();
});

afterAll(() => {
    marketState.destroy();
});

describe("FEAT-0958 — Bulk timeframe assignment for legacy journal trades", () => {
    it("selects rows without opening the detail drawer, sets indeterminate state, and uses zero native selects", () => {
        render([
            makeEntry({ id: "legacy-1", symbol: "BTCUSDT" }),
            makeEntry({ id: "legacy-2", symbol: "ETHUSDT" }),
        ]);

        expect(host.querySelector('[data-testid="journal-bulk-timeframe-bar"]')).toBeNull();

        toggleCheckbox('[data-testid="journal-select-row-legacy-1"]');

        // Drawer must NOT open on checkbox click
        expect(host.querySelector(".trade-detail-drawer")).toBeNull();

        const bar = host.querySelector('[data-testid="journal-bulk-timeframe-bar"]');
        expect(bar).not.toBeNull();
        expect(bar!.querySelectorAll("select").length).toBe(0);

        const selectAll = host.querySelector<HTMLInputElement>(
            '[data-testid="journal-select-all-visible"]',
        )!;
        expect(selectAll.indeterminate).toBe(true);
        expect(selectAll.checked).toBe(false);

        toggleCheckbox('[data-testid="journal-select-all-visible"]');
        expect(selectAll.checked).toBe(true);
        expect(selectAll.indeterminate).toBe(false);
    });

    it("protects already-labeled trades by default and repairs only missing legacy trades", async () => {
        mockRepairTradesAtr.mockResolvedValue({ processed: 1, failed: 0, repaired: 1 });
        render([
            makeEntry({ id: "legacy-1", timeframe: undefined, atrValue: undefined }),
            makeEntry({
                id: "labeled-2",
                timeframe: "15m",
                atrValue: new Decimal(42),
            }),
        ]);

        toggleCheckbox('[data-testid="journal-select-all-visible"]');
        chooseBulkTimeframe("4h");

        // By default, overwrite checkbox is unchecked and existing trade stays protected
        const applyBtn = Array.from(
            host.querySelectorAll<HTMLButtonElement>(
                '[data-testid="journal-bulk-timeframe-bar"] button',
            ),
        ).find((b) => b.textContent?.includes("(1)"));
        expect(applyBtn).toBeDefined();
        applyBtn!.click();
        await flushAsync();

        const updatedLegacy = journalState.entries.find((e) => e.id === "legacy-1")!;
        const keptLabeled = journalState.entries.find((e) => e.id === "labeled-2")!;
        expect(updatedLegacy.timeframe).toBe("4h");
        expect(updatedLegacy.atrValue).toBeUndefined();
        expect(keptLabeled.timeframe).toBe("15m");
        expect(keptLabeled.atrValue?.toString()).toBe("42");

        expect(mockRepairTradesAtr).toHaveBeenCalledTimes(1);
        expect(mockRepairTradesAtr).toHaveBeenCalledWith(["legacy-1"]);
    });

    it("requires explicit opt-in to overwrite existing timeframes and skips identical timeframe no-ops", async () => {
        mockRepairTradesAtr.mockResolvedValue({ processed: 1, failed: 0, repaired: 1 });
        render([
            makeEntry({ id: "t-15m", timeframe: "15m", atrValue: new Decimal(50) }),
            makeEntry({ id: "t-4h", timeframe: "4h", atrValue: new Decimal(99) }),
        ]);

        toggleCheckbox('[data-testid="journal-select-all-visible"]');
        chooseBulkTimeframe("4h");

        toggleCheckbox('[data-testid="journal-bulk-overwrite-checkbox"]');

        const applyBtn = Array.from(
            host.querySelectorAll<HTMLButtonElement>(
                '[data-testid="journal-bulk-timeframe-bar"] button',
            ),
        ).find((b) => b.textContent?.includes("(1)"));
        expect(applyBtn).toBeDefined();
        applyBtn!.click();
        await flushAsync();

        const changed = journalState.entries.find((e) => e.id === "t-15m")!;
        const untouchedSameTf = journalState.entries.find((e) => e.id === "t-4h")!;
        expect(changed.timeframe).toBe("4h");
        expect(changed.atrValue).toBeUndefined();
        // Same-timeframe entry must NOT have its valid ATR wiped
        expect(untouchedSameTf.timeframe).toBe("4h");
        expect(untouchedSameTf.atrValue?.toString()).toBe("99");

        expect(mockRepairTradesAtr).toHaveBeenCalledTimes(1);
        expect(mockRepairTradesAtr).toHaveBeenCalledWith(["t-15m"]);
    });

    it("clears selection when filters or search change so hidden trades cannot be mutated", () => {
        render([
            makeEntry({ id: "btc-1", symbol: "BTCUSDT" }),
            makeEntry({ id: "eth-2", symbol: "ETHUSDT" }),
        ]);

        toggleCheckbox('[data-testid="journal-select-all-visible"]');
        expect(host.querySelector('[data-testid="journal-bulk-timeframe-bar"]')).not.toBeNull();

        tradeState.journalSearchQuery = "ETH";
        flushSync();

        expect(host.querySelector('[data-testid="journal-bulk-timeframe-bar"]')).toBeNull();
        expect(
            host.querySelector<HTMLInputElement>('[data-testid="journal-select-row-eth-2"]')?.checked,
        ).toBe(false);
    });

    it("handles groupBySymbol checkboxes by toggling all child trades in Option 1", () => {
        render([
            makeEntry({ id: "g-btc-1", symbol: "BTCUSDT" }),
            makeEntry({ id: "g-btc-2", symbol: "BTCUSDT" }),
            makeEntry({ id: "g-eth-1", symbol: "ETHUSDT" }),
        ]);

        // Toggle Group by Symbol in the trailing toolbar
        const pivotCheckbox = host.querySelector<HTMLInputElement>(
            '.pivot-toggle input[type="checkbox"]',
        );
        expect(pivotCheckbox).not.toBeNull();
        pivotCheckbox!.click();
        flushSync();

        const btcGroupCb = toggleCheckbox('[data-testid="journal-select-group-BTCUSDT"]');
        expect(btcGroupCb.checked).toBe(true);
        expect(btcGroupCb.indeterminate).toBe(false);
        expect(host.querySelector('[data-testid="bulk-selected-count"]')?.textContent).toContain("2");

        // Expand BTCUSDT group and uncheck one child -> group becomes indeterminate
        const btcRow = btcGroupCb.closest("tr");
        expect(btcRow).not.toBeNull();
        const expandBtn = btcRow!.querySelector<HTMLButtonElement>("button");
        expect(expandBtn).not.toBeNull();
        expandBtn!.click();
        flushSync();

        toggleCheckbox('[data-testid="journal-select-row-g-btc-1"]');
        expect(btcGroupCb.checked).toBe(false);
        expect(btcGroupCb.indeterminate).toBe(true);
        expect(host.querySelector('[data-testid="bulk-selected-count"]')?.textContent).toContain("1");
    });

    it("does not trigger ATR network fetches for paper or open trades", async () => {
        render([
            makeEntry({ id: "open-real-1", status: "Open", isPaper: false }),
        ]);

        toggleCheckbox('[data-testid="journal-select-row-open-real-1"]');
        expect(host.querySelector('[data-testid="bulk-label-only-hint"]')).not.toBeNull();

        chooseBulkTimeframe("1h");
        const applyBtn = Array.from(
            host.querySelectorAll<HTMLButtonElement>(
                '[data-testid="journal-bulk-timeframe-bar"] button',
            ),
        ).find((b) => b.textContent?.includes("(1)"));
        applyBtn!.click();
        await flushAsync();

        expect(journalState.entries[0].timeframe).toBe("1h");
        expect(mockRepairTradesAtr).not.toHaveBeenCalled();
    });
});
