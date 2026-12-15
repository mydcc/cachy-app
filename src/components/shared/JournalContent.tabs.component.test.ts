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

/**
 * FEAT-0895 — the bot track record is its own journal tab.
 *
 * The cards used to sit between the filter bar and the trade rows, so every
 * deleted bot pushed the table further down. These tests mount the real
 * composition root and assert the two facts that keep it from creeping back:
 * the Trade Journal tab carries no cards, and a card click still leads to the
 * rows it describes.
 *
 * `services/app` is mocked because none of its calls are part of the tab
 * contract; the journal store is real, so the records come through the same
 * seam the app runs.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

import JournalContent from "./JournalContent.svelte";
import { journalState } from "../../stores/journal.svelte";
import { marketState } from "../../stores/market.svelte";
import type { JournalEntry } from "../../stores/types";

const BOT_ID = "bot-1";
const STRATEGY_HASH = "a".repeat(64);

function botEntry(): JournalEntry {
    return {
        id: "e-1",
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
        botId: BOT_ID,
        ruleId: BOT_ID,
        strategyHash: STRATEGY_HASH,
        exitOrigin: "bot",
    };
}

let host: HTMLElement;
let component: ReturnType<typeof mount> | null = null;

function render() {
    component = mount(JournalContent, { target: host });
    flushSync();
}

/** Fails loudly on a missing selector instead of turning it into a no-op. */
function requireEl<T extends Element>(selector: string): T {
    const element = host.querySelector(selector);
    if (element === null) {
        throw new Error(`expected ${selector} in the mounted journal`);
    }
    return element as T;
}

beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    journalState.entries = [botEntry()];
});

afterEach(() => {
    if (component !== null) {
        unmount(component);
        component = null;
    }
    host.remove();
    journalState.entries = [];
});

afterAll(() => {
    // Importing the market store starts its batching intervals.
    marketState.destroy();
});

describe("FEAT-0895 — journal main tabs", () => {
    it("keeps the bot cards out of the trade journal tab", () => {
        render();

        expect(host.querySelector('[data-testid="journal-table-view"]')).not.toBeNull();
        expect(host.querySelector('[data-testid="journal-bot-cards"]')).toBeNull();
    });

    it("shows the cards in a fourth tab after Deep Dive", () => {
        render();

        const tabs = host.querySelectorAll(".tab-btn");
        const botsTab = requireEl<HTMLElement>('[data-testid="journal-main-tab-bots"]');
        expect(tabs[tabs.length - 1]).toBe(botsTab);

        botsTab.click();
        flushSync();

        expect(host.querySelector('[data-testid="journal-bot-cards"]')).not.toBeNull();
        expect(host.querySelector('[data-testid="journal-table-view"]')).toBeNull();
    });

    it("narrows the journal to the picked bot and returns to the trade table", () => {
        render();

        requireEl<HTMLElement>('[data-testid="journal-main-tab-bots"]').click();
        flushSync();
        requireEl<HTMLElement>(`[data-testid="bot-card-${BOT_ID}"] button`).click();
        flushSync();

        expect(host.querySelector('[data-testid="journal-table-view"]')).not.toBeNull();
        expect(host.querySelector('[data-testid="journal-bot-cards"]')).toBeNull();

        requireEl<HTMLElement>("#journal-filter-popover-btn").click();
        flushSync();

        expect(
            requireEl<HTMLElement>('[data-testid="origin-filter"]').getAttribute(
                "data-value",
            ),
        ).toBe("bots");
        expect(
            requireEl<HTMLElement>('[data-testid="bot-filter"]').getAttribute(
                "data-value",
            ),
        ).toBe(BOT_ID);
    });

    it("clears the bot filter without leaving the bot tab", () => {
        render();

        requireEl<HTMLElement>('[data-testid="journal-main-tab-bots"]').click();
        flushSync();
        requireEl<HTMLElement>(`[data-testid="bot-card-${BOT_ID}"] button`).click();
        flushSync();
        requireEl<HTMLElement>('[data-testid="journal-main-tab-bots"]').click();
        flushSync();

        requireEl<HTMLElement>("#bot-filter-clear").click();
        flushSync();

        expect(host.querySelector('[data-testid="journal-bot-cards"]')).not.toBeNull();
        expect(host.querySelector('[data-testid="journal-table-view"]')).toBeNull();
    });
});
