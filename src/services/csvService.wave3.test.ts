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

import { describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";
import type { JournalEntry } from "../stores/types";

vi.mock("../stores/settings.svelte", () => ({
    settingsState: {
        useUtcDateParsing: true,
    },
}));

vi.mock("../locales/i18n", () => ({
    _: { subscribe: () => () => {} },
    get: () => (key: string) => key,
}));

import { csvService } from "./csvService";

describe("BUG-0951 — CSV export/import round-trip, precision, and error reporting", () => {
    it("preserves # tags, multiline/quoted notes, sub-cent Decimals, and bot/account attribution in round-trip", () => {
        const entry: JournalEntry = {
            id: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
            date: "2026-02-10T10:00:00.000Z",
            entryDate: "2026-02-10T12:00:00.000Z",
            exitDate: "2026-02-10T14:30:00.000Z",
            symbol: "PEPEUSDT",
            tradeType: "long",
            status: "Won",
            accountSize: new Decimal("10000.123456"),
            riskPercentage: new Decimal("1.25"),
            leverage: new Decimal("10"),
            fees: new Decimal("0.06"),
            entryPrice: new Decimal("0.00001234"),
            exitPrice: new Decimal("0.00001567"),
            stopLossPrice: new Decimal("0.00000987"),
            positionSize: new Decimal("1234567.89"),
            atrValue: new Decimal("0.00000123"),
            entryFee: new Decimal("1.111111"),
            exitFee: new Decimal("2.222222"),
            totalFees: new Decimal("3.333333"),
            fundingFee: new Decimal("-0.5"),
            tradingFee: new Decimal("3.333333"),
            totalRR: new Decimal("1.348"),
            totalNetProfit: new Decimal("411.111111"),
            realizedPnl: new Decimal("414.444444"),
            riskAmount: new Decimal("125.5"),
            maxPotentialProfit: new Decimal("500.25"),
            mae: new Decimal("-0.25"),
            mfe: new Decimal("2.1"),
            efficiency: new Decimal("64.2"),
            notes: "Line 1 #breakout\nLine 2, \"quoted\" & 'apostrophe",
            tags: ["#scalp", "momentum#1"],
            targets: [],
            calculatedTpDetails: [],
            isManual: false,
            isPaper: true,
            origin: "bot",
            botId: "bot-alpha",
            strategyHash: "b".repeat(64),
            accountId: "acc-main",
            provider: "bitunix",
        };

        const csvContent = csvService.generateCSVContent([entry]);
        expect(csvContent.startsWith("data:")).toBe(false);

        const parsed = csvService.parseCSVContentDetailed(csvContent, {
            useUtcDateParsing: true,
        });
        expect(parsed.skippedCount).toBe(0);
        expect(parsed.entries).toHaveLength(1);

        const roundTripped = parsed.entries[0];
        expect(roundTripped.entryPrice.toString()).toBe("0.00001234");
        expect(roundTripped.exitPrice?.toString()).toBe("0.00001567");
        expect(roundTripped.stopLossPrice.toString()).toBe("0.00000987");
        expect(roundTripped.positionSize?.toString()).toBe("1234567.89");
        expect(roundTripped.atrValue?.toString()).toBe("0.00000123");
        expect(roundTripped.entryFee?.toString()).toBe("1.111111");
        expect(roundTripped.exitFee?.toString()).toBe("2.222222");
        expect(roundTripped.exitDate).toBe("2026-02-10T14:30:00.000Z");
        expect(roundTripped.entryDate).toBe("2026-02-10T12:00:00.000Z");
        expect(roundTripped.isPaper).toBe(true);
        expect(roundTripped.origin).toBe("bot");
        expect(roundTripped.botId).toBe("bot-alpha");
        expect(roundTripped.strategyHash).toBe("b".repeat(64));
        expect(roundTripped.accountId).toBe("acc-main");
        expect(roundTripped.provider).toBe("bitunix");
        expect(roundTripped.tags).toEqual(["#scalp", "momentum#1"]);
        expect(roundTripped.notes).toBe("Line 1 #breakout\nLine 2, \"quoted\" & 'apostrophe");
    });

    it("allows synced CSV imports without Stop Loss column and reports skipped invalid rows", () => {
        const csvWithoutSl = [
            "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Entry Date",
            "t-1,2026-02-01,10:00:00,BTCUSDT,Long,Won,50000,not-a-date",
            "t-2,invalid-date,10:00:00,ETHUSDT,Short,Lost,3000,",
        ].join("\n");

        const result = csvService.parseCSVContentDetailed(csvWithoutSl, {
            useUtcDateParsing: true,
        });
        expect(result.entries).toHaveLength(1);
        expect(result.entries[0].symbol).toBe("BTCUSDT");
        expect(result.entries[0].entryDate).toBeUndefined();
        expect(result.skippedCount).toBe(1);
    });

    it("strips leading formula-injection apostrophe on import and fails closed on unclosed quotes", () => {
        const csvFormula = [
            "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Notizen",
            "t-f1,2026-02-01,10:00:00,BTCUSDT,Long,Won,50000,'=SUM(1+1)",
        ].join("\n");

        const parsed = csvService.parseCSVContentDetailed(csvFormula, {
            useUtcDateParsing: true,
        });
        expect(parsed.entries).toHaveLength(1);
        expect(parsed.entries[0].notes).toBe("=SUM(1+1)");

        const unclosedCsv = [
            "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Notizen",
            't-u1,2026-02-01,10:00:00,BTCUSDT,Long,Won,50000,"unclosed note',
            "t-u2,2026-02-02,10:00:00,ETHUSDT,Short,Lost,3000,ok",
        ].join("\n");

        expect(() =>
            csvService.parseCSVContentDetailed(unclosedCsv, { useUtcDateParsing: true }),
        ).toThrow(/unclosed quoted field/i);
    });

    it("BUG-1047: keeps the mark of a trade without a result through a round trip", () => {
        const [marked, plain] = csvService.parseCSVContent(
            [
                "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Is Manual,Unresolved Since",
                "1,2026-12-24,10:00:00,BTCUSDT,long,Open,50000,false,2026-12-26T17:00:00.000Z",
                "2,2026-12-24,10:00:00,ETHUSDT,long,Open,3000,false,",
            ].join("\n"),
            { useUtcDateParsing: true },
        );
        expect(marked.unresolvedSince).toBe("2026-12-26T17:00:00.000Z");
        expect(plain.unresolvedSince).toBeUndefined();

        const again = csvService.parseCSVContent(csvService.generateCSVContent([marked, plain]), {
            useUtcDateParsing: true,
        });
        expect(again.map((e) => [e.status, e.unresolvedSince])).toEqual([
            ["Open", "2026-12-26T17:00:00.000Z"],
            ["Open", undefined],
        ]);
    });

    it("BUG-1014: keeps net, fees, funding and the net mark of a synced trade through a round trip", () => {
        const [synced, older] = csvService.parseCSVContent(
            [
                "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Gesamt Netto-Gewinn,Gesamte Gebuehren,Funding Fee,Is Manual,Result Is Net",
                "1,2026-12-26,10:00:00,SOLUSDT,short,Won,60.12,0.0322276,0.03683799,-0.00336559,false,true",
                "2,2026-12-26,10:00:00,SOLUSDT,short,Lost,60.12,-0.001244796,0.04020358,0.00336559,false,",
            ].join("\n"),
            { useUtcDateParsing: true },
        );
        const again = csvService.parseCSVContent(csvService.generateCSVContent([synced, older]), { useUtcDateParsing: true });
        for (const list of [[synced, older], again]) {
            expect(
                list.map((e) => [e.totalNetProfit, e.totalFees, e.fundingFee, e.resultIsNet].map(String)),
            ).toEqual([
                ["0.0322276", "0.03683799", "-0.00336559", "true"],
                ["-0.001244796", "0.04020358", "0.00336559", "undefined"],
            ]);
        }
    });

    it("BUG-1048: keeps an unknown direction and entry price through a round trip", () => {
        const first = csvService.parseCSVContent(
            [
                "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg",
                "1,2026-12-26,10:00:00,SOLUSDT,unknown,Lost,",
                "2,2026-12-26,10:00:00,SOLUSDT,short,Lost,60.12",
            ].join("\n"),
            { useUtcDateParsing: true },
        );
        const again = csvService.parseCSVContent(csvService.generateCSVContent(first), { useUtcDateParsing: true });
        for (const list of [first, again]) {
            expect(list.map((e) => [e.tradeType, String(e.entryPrice)])).toEqual([["unknown", "undefined"], ["short", "60.12"]]);
        }
    });

    it("BUG-1047: keeps what tells a grid's result from its opening, and hides no loss behind it", () => {
        const head = "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Gesamt Netto-Gewinn,Exit Origin,Venue Position ID,Result In Close Row";
        const parse = (rows: string[]) => csvService.parseCSVContent([head, ...rows].join("\n"), { useUtcDateParsing: true });
        const entries = parse([
            "1,2026-12-24,10:00:00,BTCUSDT,long,Closed,50000,0,,POS-1,true",
            "2,2026-12-24,11:00:00,BTCUSDT,long,Lost,50000,-20,bot,POS-1,",
            "3,2026-12-24,12:00:00,BTCUSDT,long,Closed,50000,-20,robot,,true",
            "4,2026-12-24,12:00:00,BTCUSDT,long,Lost,50000,0,,,true",
            "5,2026-12-24,12:00:00,BTCUSDT,long,Closed,50000,,,,true",
            "6,2026-12-24,12:00:00,BTCUSDT,long,Closed,50000,n/a,,,true",
        ]);
        const again = csvService.parseCSVContent(csvService.generateCSVContent(entries), { useUtcDateParsing: true });
        for (const list of [entries, again]) {
            expect(list.map((e) => [e.exitOrigin, e.venuePositionId, e.resultInCloseRow])).toEqual([
                [undefined, "POS-1", true],
                ["bot", "POS-1", undefined],
                [undefined, undefined, undefined],
                [undefined, undefined, undefined],
                [undefined, undefined, undefined],
                [undefined, undefined, undefined],
            ]);
        }
    });

    it("round-trips valid Timeframe values and drops unknown timeframe strings fail-closed", () => {
        const csv = [
            "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Timeframe",
            "t-tf1,2026-02-01,10:00:00,BTCUSDT,Long,Won,50000,4h",
            "t-tf2,2026-02-01,11:00:00,ETHUSDT,Short,Lost,3000,bogus-tf",
        ].join("\n");

        const parsed = csvService.parseCSVContentDetailed(csv, { useUtcDateParsing: true });
        expect(parsed.entries).toHaveLength(2);
        expect(parsed.entries[0].timeframe).toBe("4h");
        expect(parsed.entries[1].timeframe).toBeUndefined();

        const exported = csvService.generateCSVContent(parsed.entries);
        const reimported = csvService.parseCSVContentDetailed(exported, { useUtcDateParsing: true });
        expect(reimported.entries[0].timeframe).toBe("4h");
        expect(reimported.entries[1].timeframe).toBeUndefined();
    });
});
