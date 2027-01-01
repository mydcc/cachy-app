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

import { describe, it, expect } from "vitest";
import { csvService } from "./csvService";
import { Decimal } from "decimal.js";
import type { JournalEntry } from "../stores/types";

describe("csvService", () => {
  it("keeps the current stop through export and import, and keeps an unknown one unknown (BUG-1045)", () => {
    const entry = (id: string, currentStopPrice?: Decimal) =>
      ({
        id,
        date: "2023-01-01T12:00:00.000Z",
        symbol: "BTCUSDT",
        tradeType: "long",
        status: "Won",
        stopLossPrice: new Decimal(49000),
        currentStopPrice,
        notes: "",
        targets: [],
        tags: [],
        calculatedTpDetails: [],
      }) as unknown as JournalEntry;

    const read = csvService.parseCSVContent(
      csvService.generateCSVContent([entry("1", new Decimal("49700.5")), entry("2")]),
    );

    expect(read.map((e) => e.currentStopPrice?.toString())).toEqual(["49700.5", undefined]);
    expect(read.map((e) => String(e.stopLossPrice))).toEqual(["49000", "49000"]);
  });

  it("should generate CSV string correctly", () => {
    const mockJournal: JournalEntry[] = [
      {
        id: 12345,
        date: "2023-01-01T12:00:00.000Z",
        symbol: "BTCUSDT",
        tradeType: "long",
        status: "Won",
        accountSize: new Decimal(1000),
        riskPercentage: new Decimal(1),
        leverage: new Decimal(10),
        fees: new Decimal(0.1),
        entryPrice: new Decimal(50000),
        stopLossPrice: new Decimal(49000),
        totalRR: new Decimal(2),
        totalNetProfit: new Decimal(100),
        riskAmount: new Decimal(10),
        totalFees: new Decimal(5),
        maxPotentialProfit: new Decimal(200),
        notes: 'Test "Notes"',
        tags: ["tag1", "tag2"],
        targets: [
          {
            price: new Decimal(51000),
            percent: new Decimal(50),
            isLocked: false,
          },
          {
            price: new Decimal(52000),
            percent: new Decimal(50),
            isLocked: false,
          },
        ],
        calculatedTpDetails: [],
      } as unknown as JournalEntry,
    ];

    const csv = csvService.generateCSVContent(mockJournal);
    expect(csv).toContain("BTCUSDT");
    expect(csv).toContain("long");
    expect(csv).toContain('"Test ""Notes"""'); // Escaped quotes
    expect(csv).toContain('"tag1;tag2"');
    expect(csv).toContain("51000.0000"); // TP1 Price
  });

  it("should escape CSV injection characters", () => {
    const mockJournal: JournalEntry[] = [
      {
        id: 1,
        date: "2023-01-01T10:00:00Z", // Required valid date for ISO conversion
        symbol: "=cmd|' /C calc'!A0", // Malicious payload
        notes: "+Sum(1+1)",
      } as unknown as JournalEntry,
    ];
    const csv = csvService.generateCSVContent(mockJournal);
    expect(csv).toContain("'=cmd|' /C calc'!A0");
    expect(csv).toContain("'+Sum(1+1)");
  });

  it("should parse CSV content correctly", () => {
    const csvContent = `ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Stop Loss,Notizen,Tags,TP1 Preis,TP1 %
12345,01.01.2023,12:00:00,BTCUSDT,Long,Won,50000,49000,"Test ""Notes""","tag1;tag2",51000,50`;

    const entries = csvService.parseCSVContent(csvContent);
    expect(entries.length).toBe(1);
    const entry = entries[0];
    expect(entry.symbol).toBe("BTCUSDT");
    expect(entry.tradeType).toBe("long"); // Lowercased
    expect(entry.entryPrice.toNumber()).toBe(50000);
    expect(entry.notes).toBe('Test "Notes"');
    expect(entry.tags).toEqual(["tag1", "tag2"]);
    expect(entry.targets.length).toBeGreaterThan(0);
    expect(entry.targets[0].price.toNumber()).toBe(51000);
  });
});

// BUG-1044 — a fee that was not read must not come back as a fee of zero.
describe("csvService funding fee round trip", () => {
  it.each([
    ["no figure", undefined, undefined],
    ["a fee of zero", new Decimal(0), "0"],
    ["a small fee", new Decimal("0.0034"), "0.0034"],
  ])("keeps %s", (_case, fundingFee, expected) => {
    const entry = {
      id: 1,
      date: "2023-01-01T12:00:00.000Z",
      symbol: "BTCUSDT",
      tradeType: "long",
      status: "Won",
      entryPrice: new Decimal(50000),
      stopLossPrice: new Decimal(49000),
      targets: [],
      calculatedTpDetails: [],
      fundingFee,
    } as unknown as JournalEntry;

    const [parsed] = csvService.parseCSVContent(csvService.generateCSVContent([entry]));

    expect(parsed.fundingFee?.toString()).toBe(expected);
  });
});
