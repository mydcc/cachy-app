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

vi.mock("./journalRepairPort", () => ({
    journalRepairPort: () => ({
        entries: mockEntries,
        updateTrade: vi.fn(),
    }),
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

describe("BUG-0949 — dataRepairService Closed status & duration-aware interval", () => {
    beforeEach(() => {
        mockEntries.length = 0;
    });

    it("includes status === 'Closed' trades in scanForMissingAtr and scanForMissingMfeMae", () => {
        mockEntries.push(makeClosedEntry({ status: "Closed", atrValue: undefined, mfe: undefined, mae: undefined }));

        expect(dataRepairService.scanForMissingAtr()).toBe(1);
        expect(dataRepairService.scanForMissingMfeMae()).toBe(1);
    });

    it("derives MFE/MAE candle interval from each trade's duration instead of one global timeframe", () => {
        expect(selectMfeMaeInterval("2026-01-01T00:00:00Z", "2026-01-01T00:45:00Z")).toBe("1m");
        expect(selectMfeMaeInterval("2026-01-01T00:00:00Z", "2026-01-01T12:00:00Z")).toBe("5m");
        expect(selectMfeMaeInterval("2026-01-01T00:00:00Z", "2026-01-03T00:00:00Z")).toBe("15m");
        expect(selectMfeMaeInterval("2026-01-01T00:00:00Z", "2026-01-15T00:00:00Z")).toBe("1h");
    });
});
