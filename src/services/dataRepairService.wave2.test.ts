// @vitest-environment node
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

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";
import type { JournalEntry } from "../stores/types";

const mockEntries: JournalEntry[] = [];
const mockUpdateEntry = vi.fn();
const mockFetchBitunixKlines = vi.fn();

vi.mock("./journalRepairPort", () => ({
    journalRepairPort: () => ({
        entries: mockEntries,
        updateTrade: vi.fn(),
        updateEntry: mockUpdateEntry,
    }),
}));

vi.mock("./apiService", () => ({
    ApiStatusError: class extends Error {
        status = 500;
    },
    apiService: {
        fetchBitunixKlines: (...args: unknown[]) => mockFetchBitunixKlines(...args),
        fetchBitgetKlines: vi.fn(async () => []),
    },
}));

import { dataRepairService, selectMfeMaeInterval } from "./dataRepairService";

function makeClosedEntry(overrides: Partial<JournalEntry> = {}): JournalEntry {
    return {
        id: "closed-1",
        date: "2026-01-02T00:00:00.000Z",
        entryDate: "2026-01-02T00:00:00.000Z",
        exitDate: "2026-01-02T01:00:00.000Z",
        symbol: "BTCUSDT",
        tradeType: "long",
        status: "Closed",
        accountSize: new Decimal(10000),
        riskPercentage: new Decimal(1),
        leverage: new Decimal(10),
        fees: new Decimal(0),
        entryPrice: new Decimal(50000),
        stopLossPrice: new Decimal(49000),
        totalRR: new Decimal(0),
        totalNetProfit: new Decimal(100),
        riskAmount: new Decimal(100),
        totalFees: new Decimal(0),
        maxPotentialProfit: new Decimal(0),
        notes: "",
        targets: [],
        calculatedTpDetails: [],
        ...overrides,
    };
}

describe("BUG-0950 — dataRepairService Closed status & duration-aware interval", () => {
    beforeEach(() => {
        mockEntries.length = 0;
    });

    it("includes status === 'Closed' trades in scanForMissingAtr and scanForMissingMfeMae", () => {
        mockEntries.push(
            makeClosedEntry({
                status: "Closed",
                timeframe: "15m",
                atrValue: undefined,
                mfe: undefined,
                mae: undefined,
            }),
        );

        expect(dataRepairService.scanForMissingAtr()).toBe(1);
        expect(dataRepairService.scanForMissingMfeMae()).toBe(1);
    });

    it("derives MFE/MAE candle interval from each trade's duration instead of one global timeframe", () => {
        expect(selectMfeMaeInterval("2026-01-01T00:00:00Z", "2026-01-01T00:45:00Z")).toBe("1m");
        expect(selectMfeMaeInterval("2026-01-01T00:00:00Z", "2026-01-01T12:00:00Z")).toBe("5m");
        expect(selectMfeMaeInterval("2026-01-01T00:00:00Z", "2026-01-03T00:00:00Z")).toBe("15m");
        expect(selectMfeMaeInterval("2026-01-01T00:00:00Z", "2026-01-15T00:00:00Z")).toBe("1h");
    });

    it("computes MFE and MAE without inversion for lowercase 'long' vs 'short' trades", async () => {
        mockUpdateEntry.mockClear();
        mockFetchBitunixKlines.mockResolvedValue([
            {
                time: new Date("2026-01-02T00:00:00.000Z").getTime(),
                open: 100,
                high: 115,
                low: 95,
                close: 105,
                volume: 10,
            },
            {
                time: new Date("2026-01-02T00:01:00.000Z").getTime(),
                open: 105,
                high: 112,
                low: 98,
                close: 110,
                volume: 10,
            },
            {
                time: new Date("2026-01-02T00:02:00.000Z").getTime(),
                open: 110,
                high: 111,
                low: 99,
                close: 110,
                volume: 10,
            },
        ]);

        mockEntries.push(
            makeClosedEntry({
                id: "long-1",
                tradeType: "long",
                entryDate: "2026-01-02T00:00:00.000Z",
                exitDate: "2026-01-02T00:02:00.000Z",
                entryPrice: new Decimal(100),
            }),
            makeClosedEntry({
                id: "short-1",
                tradeType: "short",
                entryDate: "2026-01-02T00:00:00.000Z",
                exitDate: "2026-01-02T00:02:00.000Z",
                entryPrice: new Decimal(100),
            }),
        );

        await dataRepairService.repairMfeMae(() => {});

        expect(mockUpdateEntry).toHaveBeenCalledTimes(2);
        const longCall = mockUpdateEntry.mock.calls.find(([e]) => e.id === "long-1")?.[0];
        const shortCall = mockUpdateEntry.mock.calls.find(([e]) => e.id === "short-1")?.[0];

        expect(longCall.mfe.toNumber()).toBe(15); // highest(115) - entry(100)
        expect(longCall.mae.toNumber()).toBe(5);  // entry(100) - lowest(95)
        expect(shortCall.mfe.toNumber()).toBe(5); // entry(100) - lowest(95)
        expect(shortCall.mae.toNumber()).toBe(15); // highest(115) - entry(100)
    });
});
