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
import type { RepairFailureReason } from "../../../services/dataRepairService";

const mockRepairTradesAtr = vi.hoisted(() =>
    vi.fn<
        (
            tradeIds: ReadonlyArray<string | number>,
            onProgress?: (current: number, total: number, message: string) => void,
        ) => Promise<{
            processed: number;
            failed: number;
            repaired: number;
            lastFailureReason?: RepairFailureReason | "invalid-date-range" | "stale";
        }>
    >(async () => ({ processed: 0, failed: 0, repaired: 0 })),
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

function getApplyButton(): HTMLButtonElement {
    const btn = Array.from(
        host.querySelectorAll<HTMLButtonElement>(
            '[data-testid="journal-bulk-timeframe-bar"] button[type="button"]',
        ),
    ).find(
        (b) =>
            !b.getAttribute("data-testid") &&
            !b.getAttribute("aria-label") &&
            !b.textContent?.includes("Select all"),
    );
    expect(btn).toBeDefined();
    return btn!;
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
    it("requires explicit timeframe selection (ADR-0034), blocks drawer on checkbox click, and uses zero native selects", () => {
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

        // Fail-closed: no timeframe preselected, Apply is disabled until user chooses
        const applyBtn = getApplyButton();
        expect(applyBtn.disabled).toBe(true);
        expect(applyBtn.textContent).toContain("Choose timeframe");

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

        const applyBtn = getApplyButton();
        expect(applyBtn.disabled).toBe(false);
        expect(applyBtn.textContent).toContain("Apply 4h (1)");
        applyBtn.click();
        await flushAsync();

        const updatedLegacy = journalState.entries.find((e) => e.id === "legacy-1")!;
        const keptLabeled = journalState.entries.find((e) => e.id === "labeled-2")!;
        expect(updatedLegacy.timeframe).toBe("4h");
        expect(updatedLegacy.atrValue).toBeUndefined();
        expect(keptLabeled.timeframe).toBe("15m");
        expect(keptLabeled.atrValue?.toString()).toBe("42");

        expect(mockRepairTradesAtr).toHaveBeenCalledTimes(1);
        expect(mockRepairTradesAtr).toHaveBeenCalledWith(
            ["legacy-1"],
            expect.any(Function),
        );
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

        const applyBtn = getApplyButton();
        expect(applyBtn.textContent).toContain("Apply 4h (1)");
        applyBtn.click();
        await flushAsync();

        const changed = journalState.entries.find((e) => e.id === "t-15m")!;
        const untouchedSameTf = journalState.entries.find((e) => e.id === "t-4h")!;
        expect(changed.timeframe).toBe("4h");
        expect(changed.atrValue).toBeUndefined();
        expect(untouchedSameTf.timeframe).toBe("4h");
        expect(untouchedSameTf.atrValue?.toString()).toBe("99");

        expect(mockRepairTradesAtr).toHaveBeenCalledTimes(1);
        expect(mockRepairTradesAtr).toHaveBeenCalledWith(
            ["t-15m"],
            expect.any(Function),
        );
    });

    it("preserves existing ATR on open or paper rows and skips network ATR fetches for them", async () => {
        render([
            makeEntry({
                id: "open-real-1",
                status: "Open",
                isPaper: false,
                atrValue: new Decimal(77),
            }),
            makeEntry({
                id: "paper-2",
                status: "Won",
                isPaper: true,
                atrValue: new Decimal(88),
            }),
        ]);

        // Select open trade first (active mode is live)
        toggleCheckbox('[data-testid="journal-select-row-open-real-1"]');
        expect(host.querySelector('[data-testid="bulk-label-only-hint"]')).not.toBeNull();

        chooseBulkTimeframe("1h");
        const applyBtn = getApplyButton();
        applyBtn.click();
        await flushAsync();

        const openTrade = journalState.entries.find((e) => e.id === "open-real-1")!;
        expect(openTrade.timeframe).toBe("1h");
        // Review #1: open trade must NOT have its existing ATR wiped
        expect(openTrade.atrValue?.toString()).toBe("77");
        expect(mockRepairTradesAtr).not.toHaveBeenCalled();

        // Also test paper trade preservation directly via the Paper mode toggle
        const paperBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
            (b) => b.textContent?.includes("Paper"),
        );
        expect(paperBtn).toBeDefined();
        paperBtn!.click();
        flushSync();
        toggleCheckbox('[data-testid="journal-select-row-paper-2"]');
        chooseBulkTimeframe("4h");
        getApplyButton().click();
        await flushAsync();

        const paperTrade = journalState.entries.find((e) => e.id === "paper-2")!;
        expect(paperTrade.timeframe).toBe("4h");
        expect(paperTrade.atrValue?.toString()).toBe("88");
        expect(mockRepairTradesAtr).not.toHaveBeenCalled();

        // Also test that switching tradeMode clears active selection
        const allBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
            (b) => b.textContent?.trim() === "All",
        );
        expect(allBtn).toBeDefined();
        toggleCheckbox('[data-testid="journal-select-row-paper-2"]');
        expect(host.querySelector('[data-testid="journal-bulk-timeframe-bar"]')).not.toBeNull();
        allBtn!.click();
        flushSync();
        expect(host.querySelector('[data-testid="journal-bulk-timeframe-bar"]')).toBeNull();
    });

    it("allows retrying ATR for selected trades that already have the target timeframe but still lack ATR", async () => {
        mockRepairTradesAtr.mockResolvedValue({ processed: 1, failed: 0, repaired: 1 });
        render([
            makeEntry({
                id: "retry-1",
                timeframe: "1h",
                atrValue: undefined,
                status: "Won",
                isPaper: false,
            }),
        ]);

        toggleCheckbox('[data-testid="journal-select-row-retry-1"]');
        chooseBulkTimeframe("1h");

        const applyBtn = getApplyButton();
        expect(applyBtn.disabled).toBe(false);
        expect(applyBtn.textContent).toContain("Calculate 1h ATR (1)");

        const patchSpy = vi.spyOn(journalState, "patchEntries");
        applyBtn.click();
        await flushAsync();

        expect(patchSpy).not.toHaveBeenCalled();
        expect(mockRepairTradesAtr).toHaveBeenCalledWith(
            ["retry-1"],
            expect.any(Function),
        );
        expect(uiState.showToast).toHaveBeenCalledWith(
            "Calculated 1h ATR for 1 trades.",
            "success",
        );
    });

    it("surfaces accurate failure diagnostics on partial failure and resets loading state on rejection", async () => {
        mockRepairTradesAtr.mockResolvedValueOnce({
            processed: 2,
            failed: 1,
            repaired: 1,
            lastFailureReason: "api-error",
        });

        render([
            makeEntry({ id: "fail-1", timeframe: undefined }),
            makeEntry({ id: "fail-2", timeframe: undefined }),
        ]);

        toggleCheckbox('[data-testid="journal-select-all-visible"]');
        chooseBulkTimeframe("1h");
        getApplyButton().click();
        await flushAsync();

        expect(uiState.showToast).toHaveBeenCalledWith(
            "Assigned 1h to 2 trades — 1 ATR calculated, 1 failed (Exchange API error).",
            "warning",
        );

        // Now simulate a thrown exception during repairTradesAtr
        vi.mocked(uiState.showToast).mockClear();
        mockRepairTradesAtr.mockRejectedValueOnce(new Error("network down"));

        toggleCheckbox('[data-testid="journal-select-row-fail-1"]');
        chooseBulkTimeframe("1h");
        getApplyButton().click();
        await flushAsync();

        expect(host.querySelector('[data-testid="journal-bulk-repair-status"]')).toBeNull();
        expect(uiState.showToast).toHaveBeenCalledWith(
            "0 ATR calculated, 1 failed.",
            "warning",
        );
    });

    it("clears selection on filter/status changes and prunes deleted rows without a filter change", () => {
        render([
            makeEntry({ id: "btc-1", symbol: "BTCUSDT", status: "Won" }),
            makeEntry({ id: "eth-2", symbol: "ETHUSDT", status: "Lost" }),
        ]);

        toggleCheckbox('[data-testid="journal-select-all-visible"]');
        expect(host.querySelector('[data-testid="journal-bulk-timeframe-bar"]')).not.toBeNull();

        // Status filter change clears selection
        tradeState.journalFilterStatus = "Lost";
        flushSync();
        expect(host.querySelector('[data-testid="journal-bulk-timeframe-bar"]')).toBeNull();

        // Search change clears selection
        tradeState.journalFilterStatus = "all";
        flushSync();
        toggleCheckbox('[data-testid="journal-select-row-eth-2"]');
        expect(host.querySelector('[data-testid="journal-bulk-timeframe-bar"]')).not.toBeNull();
        tradeState.journalSearchQuery = "ETH";
        flushSync();
        expect(host.querySelector('[data-testid="journal-bulk-timeframe-bar"]')).toBeNull();

        // Prune on entry removal without changing filters
        tradeState.journalSearchQuery = "";
        flushSync();
        toggleCheckbox('[data-testid="journal-select-all-visible"]');
        expect(host.querySelector('[data-testid="bulk-selected-count"]')?.textContent).toContain("2");
        journalState.entries = [journalState.entries[1]];
        flushSync();
        expect(host.querySelector('[data-testid="bulk-selected-count"]')?.textContent).toContain("1");
    });

    it("keeps header select-all scoped to expanded visible rows in groupBySymbol mode (Option 2a)", () => {
        render([
            makeEntry({ id: "g-btc-1", symbol: "BTCUSDT" }),
            makeEntry({ id: "g-btc-2", symbol: "BTCUSDT" }),
            makeEntry({ id: "g-eth-1", symbol: "ETHUSDT" }),
        ]);

        const pivotCheckbox = host.querySelector<HTMLInputElement>(
            '.pivot-toggle input[type="checkbox"]',
        );
        expect(pivotCheckbox).not.toBeNull();
        pivotCheckbox!.click();
        flushSync();

        // When all groups are collapsed, header select-all stays disabled and selects nothing
        const headerSelectAll = host.querySelector<HTMLInputElement>(
            '[data-testid="journal-select-all-visible"]',
        )!;
        expect(headerSelectAll.disabled).toBe(true);
        expect(host.querySelector('[data-testid="journal-bulk-timeframe-bar"]')).toBeNull();

        // Explicit group checkbox still toggles all children of that group cleanly
        const btcGroupCb = toggleCheckbox('[data-testid="journal-select-group-BTCUSDT.P"]');
        expect(btcGroupCb.checked).toBe(true);
        expect(host.querySelector('[data-testid="bulk-selected-count"]')?.textContent).toContain("2");

        // Expand BTCUSDT only; uncheck one child -> indeterminate; header select-all targets only expanded visible rows (BTCUSDT's 2 rows)
        const btcRow = btcGroupCb.closest("tr");
        expect(btcRow).not.toBeNull();
        btcRow!.querySelector<HTMLButtonElement>("button")!.click();
        flushSync();

        expect(headerSelectAll.disabled).toBe(false);
        toggleCheckbox('[data-testid="journal-select-row-g-btc-1"]');
        expect(btcGroupCb.checked).toBe(false);
        expect(btcGroupCb.indeterminate).toBe(true);
        expect(host.querySelector('[data-testid="bulk-selected-count"]')?.textContent).toContain("1");

        // Header select-all selects both expanded BTCUSDT rows without touching collapsed ETHUSDT
        toggleCheckbox('[data-testid="journal-select-all-visible"]');
        expect(host.querySelector('[data-testid="bulk-selected-count"]')?.textContent).toContain("2");
    });
});
