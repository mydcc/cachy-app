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

import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: false }));
vi.mock("../services/logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../stores/ui.svelte", () => ({
    uiState: { showError: vi.fn(), showToast: vi.fn() },
}));

import { JournalManager } from "../stores/journal.svelte";
import { journalStorageService } from "../services/journalStorageService";
import { sortJournalRows } from "../lib/journalSort";
import type { JournalEntry } from "../stores/types";

const ENTRY_COUNT = 5000;

function makeBenchmarkEntries(count: number): JournalEntry[] {
    const symbols = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"];
    const statuses: Array<JournalEntry["status"]> = ["Won", "Lost", "Closed"];
    const baseMs = Date.UTC(2026, 0, 1);
    const out: JournalEntry[] = new Array(count);

    for (let i = 0; i < count; i++) {
        const ts = new Date(baseMs + i * 60_000).toISOString();
        const isWin = i % 3 !== 1;
        out[i] = {
            id: `bench-${i}`,
            date: ts,
            entryDate: ts,
            exitDate: ts,
            symbol: symbols[i % symbols.length],
            tradeType: i % 2 === 0 ? "long" : "short",
            status: statuses[i % statuses.length],
            accountSize: new Decimal(10000),
            riskPercentage: new Decimal(1),
            leverage: new Decimal(5),
            fees: new Decimal("0.05"),
            entryPrice: new Decimal(50000 + (i % 500)),
            stopLossPrice: new Decimal(49500),
            totalRR: new Decimal(isWin ? "1.8" : "-1"),
            totalNetProfit: new Decimal(isWin ? "180" : "-100"),
            riskAmount: new Decimal(100),
            totalFees: new Decimal("4.5"),
            maxPotentialProfit: new Decimal(220),
            notes: `Benchmark trade #${i}`,
            targets: [],
            calculatedTpDetails: [],
            isPaper: i % 10 === 0,
            timeframe: "1h",
            tags: i % 4 === 0 ? ["breakout"] : ["trend"],
        };
    }

    return out;
}

describe("FEAT-0959 — Journal 5,000+ entry scale benchmarks", () => {
    beforeEach(async () => {
        localStorage.clear();
        await journalStorageService.clearAll({ confirmed: true });
    });

    it("persists, reloads, filters, sorts, and incrementally updates 5,000 entries within budget", async () => {
        const fixture = makeBenchmarkEntries(ENTRY_COUNT);

        // 1. Persist 5,000 entries to IndexedDB and measure hydration load time
        const writer = new JournalManager();
        await writer.ready;
        const setOk = writer.set(fixture);
        expect(setOk).toBe(true);
        await writer.flush();
        writer.destroy();

        const loader = new JournalManager();
        const loadStart = performance.now();
        await loader.ready;
        const loadMs = performance.now() - loadStart;

        expect(loader.hydrationState).toBe("ready");
        expect(loader.entries).toHaveLength(ENTRY_COUNT);
        // Budget with generous CI shared-runner headroom
        expect(loadMs).toBeLessThan(5000);

        // 2. Filter + sort 5,000 entries (Tab I pipeline)
        const filterStart = performance.now();
        const filtered = loader.entries.filter(
            (e) =>
                e.symbol === "BTCUSDT" &&
                e.status === "Won" &&
                e.notes.includes("Benchmark"),
        );
        const sorted = sortJournalRows(filtered, "date", "desc");
        const filterMs = performance.now() - filterStart;

        expect(sorted.length).toBeGreaterThan(300);
        expect(filterMs).toBeLessThan(200);

        // 3. Incremental O(1) lookup + shallow reference replacement ($state.raw)
        const patchStart = performance.now();
        const updated = loader.patchEntries([
            { id: "bench-4999", partial: { notes: "updated-in-bench" } },
            { id: "bench-2500", partial: { notes: "updated-in-bench" } },
        ]);
        const patchMs = performance.now() - patchStart;

        expect(updated).toBe(2);
        expect(loader.entries[4999].notes).toBe("updated-in-bench");
        expect(patchMs).toBeLessThan(50);

        console.log(
            `📊 5,000-entry journal benchmark: load=${loadMs.toFixed(1)}ms, filter+sort=${filterMs.toFixed(1)}ms, patch=${patchMs.toFixed(1)}ms`,
        );

        await loader.flush();
        loader.destroy();
    }, 15000);
});
