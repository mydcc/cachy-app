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
 * FEAT-0879 stage 3 — what a live grid does at the venue once it fills:
 * withdraw exactly its own openings, put the position stop where the grid
 * says it goes, and journal the fill at once (ADR-0031 decisions 5, 9, 10
 * and 12).
 */

import { describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

import type { GridDocument } from "../../lib/rules/types";
import type { LiveBookOrder } from "./liveGridBook";
import {
    ensureVenueStops,
    liveGridJournalEntry,
    withdrawOpeningOrders,
    type LiveJournalInput,
} from "./liveGridOps";
import type { LiveSlotFill } from "./liveGridVenue";

function order(over: Partial<LiveBookOrder> = {}): LiveBookOrder {
    return {
        orderId: "o-1",
        symbol: "BTCUSDT",
        side: "BUY",
        tradeSide: "OPEN",
        qty: "0.01",
        price: "40000",
        status: "NEW",
        ...over,
    };
}

const live = (over: Partial<GridDocument> = {}): GridDocument =>
    ({
        kind: "grid",
        id: "g-1",
        symbol: "BTCUSDT",
        side: "long",
        lower_price: "40000",
        upper_price: "44000",
        leverage: "5",
        stop_out: [
            {
                kind: "compare",
                left: { kind: "price", field: "close" },
                op: "lt",
                right: { kind: "constant", value: "38000" },
                timeframe: "1h",
            },
        ],
        consequence_level: "send",
        ...over,
    }) as GridDocument;

describe("ADR-0031 decision 12 — withdrawing the openings", () => {
    it("cancels exactly this grid's resting openings, by order and clientId", async () => {
        const cancel = vi.fn(async () => ({ failed: [] }));
        const orders = [
            order({ orderId: "o-1", clientId: "grid:g-1:s0:open" }),
            order({ orderId: "o-2", clientId: "grid:g-1:s1:open", status: "PARTIALLY_FILLED" }),
            order({ orderId: "o-3", clientId: "grid:g-2:s0:open" }),
            order({ orderId: "o-4", clientId: "grid:g-1:s0:close", tradeSide: "CLOSE" }),
            order({ orderId: "o-5" }),
            order({ orderId: "o-6", clientId: "grid:g-1:s2:open", status: "FILLED" }),
        ];

        const result = await withdrawOpeningOrders("g-1", orders, cancel);

        expect(cancel).toHaveBeenCalledWith([
            { orderId: "o-1", clientId: "grid:g-1:s0:open", symbol: "BTCUSDT", botId: "g-1" },
            { orderId: "o-2", clientId: "grid:g-1:s1:open", symbol: "BTCUSDT", botId: "g-1" },
        ]);
        expect(result).toEqual({ cancelled: 2, failed: [] });
    });

    it("sends nothing when the grid holds no opening", async () => {
        const cancel = vi.fn(async () => ({ failed: [] }));

        expect(await withdrawOpeningOrders("g-1", [], cancel)).toEqual({ cancelled: 0, failed: [] });
        expect(cancel).not.toHaveBeenCalled();
    });

    it("reports the orders the venue refused to cancel", async () => {
        const cancel = vi.fn(async () => ({ failed: ["o-2"] }));
        const orders = [
            order({ orderId: "o-1", clientId: "grid:g-1:s0:open" }),
            order({ orderId: "o-2", clientId: "grid:g-1:s1:open" }),
        ];

        expect(await withdrawOpeningOrders("g-1", orders, cancel)).toEqual({
            cancelled: 2,
            failed: ["o-2"],
        });
    });
});

describe("ADR-0031 decision 5 — the venue stop after the first fill", () => {
    it("places only the sides that have none yet", async () => {
        const place = vi.fn(async () => undefined);
        const grid = live({
            side: "neutral",
            stop_out: [
                {
                    kind: "compare",
                    left: { kind: "price", field: "close" },
                    op: "lt",
                    right: { kind: "constant", value: "38000" },
                    timeframe: "1h",
                },
                {
                    kind: "compare",
                    left: { kind: "price", field: "close" },
                    op: "gt",
                    right: { kind: "constant", value: "46000" },
                    timeframe: "1h",
                },
            ],
        });

        const result = await ensureVenueStops(grid, new Set(["long"]), place);

        expect(place).toHaveBeenCalledTimes(1);
        expect(place).toHaveBeenCalledWith({ side: "short", price: new Decimal(46000) });
        expect(result).toEqual({ placed: ["short"], failed: [] });
    });

    it("places nothing twice", async () => {
        const place = vi.fn(async () => undefined);

        expect(await ensureVenueStops(live(), new Set(["long"]), place)).toEqual({
            placed: [],
            failed: [],
        });
        expect(place).not.toHaveBeenCalled();
    });

    it("reports a stop the venue refused, and keeps the other side's try", async () => {
        const place = vi.fn(async (stop: { side: string }) => {
            if (stop.side === "long") throw new Error("refused");
        });
        const grid = live({
            side: "neutral",
            stop_out: [
                {
                    kind: "compare",
                    left: { kind: "price", field: "close" },
                    op: "lt",
                    right: { kind: "constant", value: "38000" },
                    timeframe: "1h",
                },
                {
                    kind: "compare",
                    left: { kind: "price", field: "close" },
                    op: "gt",
                    right: { kind: "constant", value: "46000" },
                    timeframe: "1h",
                },
            ],
        });

        expect(await ensureVenueStops(grid, new Set(), place)).toEqual({
            placed: ["short"],
            failed: ["long"],
        });
    });
});

describe("ADR-0031 decision 10 — every live fill is journalled at once", () => {
    const fill = (over: Partial<LiveSlotFill> = {}): LiveSlotFill => ({
        gridId: "g-1",
        slotIndex: 2,
        leg: "open",
        orderId: "o-1",
        qty: new Decimal("0.01"),
        price: new Decimal("41000"),
        at: Date.parse("2026-12-04T10:00:00Z"),
        ...over,
    });

    const input = (over: Partial<LiveJournalInput> = {}): LiveJournalInput => ({
        id: "j-1",
        fill: fill(),
        grid: live(),
        direction: "long",
        accountId: "acc-1",
        accountSize: new Decimal("10000"),
        fee: new Decimal("0.25"),
        strategyHash: "ab".repeat(32),
        stopPrice: new Decimal("38000"),
        ...over,
    });

    it("writes an open entry the daily-loss counter can place in time", () => {
        const entry = liveGridJournalEntry(input());

        expect(entry).toMatchObject({
            id: "j-1",
            symbol: "BTCUSDT",
            tradeType: "long",
            status: "Open",
            origin: "bot",
            botId: "g-1",
            ruleId: "g-1",
            strategyHash: "ab".repeat(32),
            accountId: "acc-1",
            provider: "bitunix",
            isManual: true,
            isPaper: false,
            leverage: new Decimal(5),
            entryPrice: new Decimal(41000),
            stopLossPrice: new Decimal(38000),
            positionSize: new Decimal("0.01"),
            entryFee: new Decimal("0.25"),
            totalNetProfit: new Decimal(0),
        });
        expect(entry.date).toBe("2026-12-04T10:00:00.000Z");
        // 3000 of move on a 0.01 position: 30 of risk on a 10 000 account.
        expect(entry.riskAmount).toEqual(new Decimal(30));
        expect(entry.riskPercentage).toEqual(new Decimal("0.3"));
    });

    it("books the close with its own fee and a signed result", () => {
        const entry = liveGridJournalEntry(
            input({
                id: "j-2",
                fill: fill({ leg: "close", price: new Decimal("42000"), at: Date.parse("2026-12-04T12:00:00Z") }),
                opening: { price: new Decimal("41000"), qty: new Decimal("0.01"), at: Date.parse("2026-12-04T10:00:00Z") },
                fee: new Decimal("0.3"),
            }),
        );

        // 0.01 × 1000 gained, less the closing fee.
        expect(entry.status).toBe("Won");
        expect(entry.realizedPnl).toEqual(new Decimal("9.7"));
        expect(entry.totalNetProfit).toEqual(new Decimal("9.7"));
        expect(entry.exitPrice).toEqual(new Decimal(42000));
        expect(entry.exitDate).toBe("2026-12-04T12:00:00.000Z");
        expect(entry.exitOrigin).toBe("bot");
        expect(entry.isPaper).toBe(false);
    });

    it("books a partial close as its own size, not the whole position", () => {
        const entry = liveGridJournalEntry(
            input({
                fill: fill({ leg: "close", qty: new Decimal("0.004"), price: new Decimal("42000") }),
                opening: { price: new Decimal("41000"), qty: new Decimal("0.01"), at: 0 },
                fee: new Decimal("0.1"),
            }),
        );

        expect(entry.positionSize?.toString()).toBe("0.004");
        // 0.004 × 1000 less the closing fee.
        expect(entry.totalNetProfit.toString()).toBe("3.9");
    });

    it("charges a close its share of the opening fee, so the day's loss counts both legs (review #9)", () => {
        const entry = liveGridJournalEntry(
            input({
                fill: fill({ leg: "close", qty: new Decimal("0.004"), price: new Decimal("42000") }),
                opening: { price: new Decimal("41000"), qty: new Decimal("0.01"), at: 0, fee: new Decimal("0.2") },
                fee: new Decimal("0.1"),
            }),
        );

        // 0.004 × 1000, less the closing fee 0.1 and 0.4 of the opening fee 0.2.
        expect(entry.totalNetProfit.toString()).toBe("3.82");
        expect(entry.totalFees.toString()).toBe("0.18");
    });

    it("signs a short's result the other way round", () => {
        const entry = liveGridJournalEntry(
            input({
                direction: "short",
                fill: fill({ leg: "close", price: new Decimal("40000") }),
                opening: { price: new Decimal("41000"), qty: new Decimal("0.01"), at: 0 },
            }),
        );

        expect(entry.status).toBe("Won");
        expect(entry.realizedPnl).toEqual(new Decimal("9.75"));
    });

    it("reads a loss as one, and never as a zero-risk trade", () => {
        const entry = liveGridJournalEntry(
            input({
                fill: fill({ leg: "close", price: new Decimal("38200") }),
                opening: { price: new Decimal("41000"), qty: new Decimal("0.01"), at: 0 },
            }),
        );

        expect(entry.status).toBe("Lost");
        expect(entry.totalNetProfit.lt(0)).toBe(true);
        expect(entry.totalRR.lt(0)).toBe(true);
    });

    it("does not divide by a zero account or zero risk", () => {
        const entry = liveGridJournalEntry(
            input({ accountSize: new Decimal(0), stopPrice: new Decimal("41000") }),
        );

        expect(entry.riskPercentage).toEqual(new Decimal(0));
        expect(entry.totalRR).toEqual(new Decimal(0));
    });
});
