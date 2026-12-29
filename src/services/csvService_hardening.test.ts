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

import { describe, it, expect, vi } from 'vitest';
import { csvService } from './csvService';

// Mock Svelte Store and i18n
vi.mock('../stores/settings.svelte', () => ({
  settingsState: {
    useUtcDateParsing: false
  }
}));

vi.mock('../locales/i18n', () => ({
  _: {
    subscribe: () => {}
  },
  get: () => (key: string) => key
}));

describe('CSV Service Hardening', () => {
    it('should handle large IDs correctly by generating a safe internal ID and preserving the large ID in tradeId', () => {
        const largeId = "1234567890123456789"; // 19 digits
        const csvContent = `ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Stop Loss
${largeId},2023-01-01,12:00,BTCUSDT,Long,CLOSED,50000,49000`;

        const result = csvService.parseCSVContent(csvContent, {
            useUtcDateParsing: true,
        });
        const trade = result[0];

        // Internal ID is derived from the row, so a re-import finds it again (BUG-1076)
        expect(typeof trade.id).toBe('string');
        expect(trade.id).toMatch(/^csv-[0-9a-f]{16}$/);
        expect(trade.id).not.toBe(largeId); // Should NOT match the original large ID

        // External ID should be preserved exactly as string
        expect(trade.tradeId).toBe(largeId);
    });

    it('should preserve UUID IDs during CSV round-trip (re-import)', () => {
        const uuid = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
        const csvContent = `ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Stop Loss
${uuid},2023-01-01,12:00,BTCUSDT,Long,CLOSED,50000,49000`;

        const result = csvService.parseCSVContent(csvContent, {
            useUtcDateParsing: true,
        });
        const trade = result[0];

        // UUID should be preserved exactly as-is for deduplication
        expect(trade.id).toBe(uuid);
        expect(typeof trade.id).toBe('string');
    });

    it('should handle standard safe IDs correctly', () => {
        const safeId = "12345";
        const csvContent = `ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Stop Loss
${safeId},2023-01-01,12:00,BTCUSDT,Long,CLOSED,50000,49000`;

        const result = csvService.parseCSVContent(csvContent, {
            useUtcDateParsing: true,
        });
        const trade = result[0];

        // Internal ID should match input (coerced to string by normalizeJournalEntry)
        expect(trade.id).toBe("12345");
        expect(trade.tradeId).toBe("12345");
    });
});

describe('CSV Service — BUG-0499 (status coercion and close-day backfill)', () => {
    const header = `ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Stop Loss`;

    // BUG-1075: an import skips what it would otherwise have to guess. Stored
    // entries are still coerced on load.
    it('skips a row with a foreign status', () => {
        const csvContent = `${header}
t1,2023-01-01,12:00,BTCUSDT,Long,Breakeven,50000,49000`;

        const result = csvService.parseCSVContentDetailed(csvContent, {
            useUtcDateParsing: true,
        });
        expect(result.entries).toEqual([]);
        expect(result.skippedColumns).toEqual(["Status"]);
    });

    it('accepts buy/sell as aliases for long/short (BUG-0727 review)', () => {
        const csvContent = `ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Stop Loss
t1,2023-01-01,12:00,BTCUSDT,Buy,CLOSED,50000,49000
t2,2023-01-02,12:00,BTCUSDT,Sell,CLOSED,50000,49000`;

        const result = csvService.parseCSVContent(csvContent, {
            useUtcDateParsing: true,
        });

        expect(result.map((trade) => trade.tradeType)).toEqual(["long", "short"]);
    });

    it('drops a row whose trade type is not long or short (BUG-0727)', () => {
        const csvContent = `ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Stop Loss
t1,2023-01-01,12:00,BTCUSDT,Sideways,CLOSED,50000,49000`;

        const result = csvService.parseCSVContent(csvContent, {
            useUtcDateParsing: true,
        });

        expect(result).toHaveLength(0);
    });

    it('drops non-http(s) screenshot URLs but keeps https (BUG-0727)', () => {
        const header = `ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Stop Loss,Screenshot`;
        const rows = `t1,2023-01-01,12:00,BTCUSDT,Long,CLOSED,50000,49000,javascript:alert(1)
t2,2023-01-02,12:00,BTCUSDT,Long,CLOSED,50000,49000,"data:image/png;base64,AAAA"
t3,2023-01-03,12:00,BTCUSDT,Long,CLOSED,50000,49000,https://example.com/chart.png`;

        const result = csvService.parseCSVContent(`${header}\n${rows}`, {
            useUtcDateParsing: true,
        });

        expect(result[0].screenshot).toBeUndefined();
        expect(result[1].screenshot).toBeUndefined();
        expect(result[2].screenshot).toBe("https://example.com/chart.png");
    });

    it('backfills exitDate from the row date for closed rows only', () => {
        const csvContent = `${header}
t1,2023-01-01,12:00,BTCUSDT,Long,Won,50000,49000
t2,2023-01-02,12:00,BTCUSDT,Long,Open,50000,49000`;

        const [closed, open] = csvService.parseCSVContent(csvContent, {
            useUtcDateParsing: true,
        });
        // The row carries no separate close time; stating the row date keeps
        // the gate's day attribution measurable.
        expect(closed.exitDate).toBe(closed.date);
        // An open row has no close day yet — stamping one would also confuse
        // duration stats.
        expect(open.status).toBe("Open");
        expect(open.exitDate).toBeUndefined();
    });
});

describe('CSV Service — BUG-1067 (no guessed numbers)', () => {
    const header = `ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Stop Loss`;
    const parse = (rows: string[]) =>
        csvService.parseCSVContentDetailed([header, ...rows].join("\n"), { useUtcDateParsing: true });

    it('skips and counts a row with an ambiguous or unreadable number', () => {
        const result = parse([
            `t1,2023-01-01,12:00,BTCUSDT,Long,Won,"65,000",64000`,
            `t2,2023-01-01,12:00,BTCUSDT,Long,Won,65000,"1,250"`,
            `t3,2023-01-01,12:00,BTCUSDT,Long,Won,65000 USDT,64000`,
            `t4,2023-01-01,12:00,BTCUSDT,Long,Won,65000,64000`,
        ]);

        expect(result.skippedCount).toBe(3);
        expect(result.entries.map((e) => e.id)).toHaveLength(1);
        expect(result.entries[0].tradeId).toBe("t4");
    });

    it('keeps reading unambiguous comma forms', () => {
        const [trade] = parse([`t1,2023-01-01,12:00,BTCUSDT,Long,Won,"1.200,50","0,125"`]).entries;

        expect(trade.entryPrice?.toString()).toBe("1200.5");
        expect(trade.stopLossPrice?.toString()).toBe("0.125");
    });

    it('skips a row whose one-sided take-profit cell is unreadable', () => {
        const result = csvService.parseCSVContentDetailed(
            `${header},TP1 Preis,TP1 %\nt1,2023-01-01,12:00,BTCUSDT,Long,Won,65000,64000,"66,000",`,
            { useUtcDateParsing: true },
        );

        expect(result.skippedCount).toBe(1);
    });

    it('still reads a placeholder without digits as zero', () => {
        const [trade] = parse([`t1,2023-01-01,12:00,BTCUSDT,Long,Won,65000,n/a`]).entries;

        expect(trade.stopLossPrice?.toString()).toBe("0");
    });

    it('skips a row with a digit-less cell that is no known placeholder', () => {
        const result = parse([
            `t1,2023-01-01,12:00,BTCUSDT,Long,Won,65000,unknown`,
            `t2,2023-01-01,12:00,BTCUSDT,Long,Won,Infinity,64000`,
            `t3,2023-01-01,12:00,BTCUSDT,Long,Won,65000,-`,
        ]);

        expect(result.skippedCount).toBe(2);
    });

    it('does not log the unreadable cell content', () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        parse([`t1,2023-01-01,12:00,BTCUSDT,Long,Won,secret 7 note,64000`]);

        expect(JSON.stringify(warn.mock.calls.map((c) => c.map(String)))).not.toContain("secret 7 note");
        warn.mockRestore();
    });
});
