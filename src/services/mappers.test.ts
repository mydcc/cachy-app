/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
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
import { Decimal } from "decimal.js";
import { mapToOMSPosition, mapToOMSOrder, calculateLiveUnrealizedPnl } from "./mappers";

describe("Mappers", () => {
    describe("mapToOMSPosition", () => {
        it("should map valid position data correctly", () => {
            const raw = {
                symbol: "BTCUSDT",
                side: "buy", // 'buy' implies 'long' in some contexts, or 'long' explicitly
                amount: "1.5",
                entryPrice: "50000.50",
                unrealizedPNL: "100.20",
                leverage: "10",
                marginMode: "cross",
                liquidationPrice: "40000"
            };

            const result = mapToOMSPosition(raw);

            expect(result.symbol).toBe("BTCUSDT");
            expect(result.side).toBe("long");
            expect(result.amount).toBeInstanceOf(Decimal);
            expect(result.amount.toString()).toBe("1.5");
            expect(result.entryPrice.toString()).toBe("50000.5");
            expect(result.unrealizedPnl.toString()).toBe("100.2");
            expect(result.leverage.toString()).toBe("10");
            expect(result.marginMode).toBe("cross");
            expect(result.liquidationPrice?.toString()).toBe("40000");
        });

        it("should handle 'short' side variants", () => {
            const cases = ["short", "sell", "SELL", "SHORT"];
            cases.forEach(side => {
                const result = mapToOMSPosition({ symbol: "X", side });
                expect(result.side).toBe("short");
            });
        });

        it("should default missing numeric fields to 0", () => {
            const result = mapToOMSPosition({ symbol: "ETHUSDT" });
            expect(result.amount.toString()).toBe("0");
            expect(result.entryPrice.toString()).toBe("0");
            expect(result.unrealizedPnl.toString()).toBe("0");
        });

        it("should handle CLOSE event amount zeroing logic", () => {
             // If the event is explicitly 'CLOSE', amount should be 0 regardless of qty
             const raw = {
                 event: "CLOSE",
                 qty: "100"
             };
             const result = mapToOMSPosition(raw);
             expect(result.amount.toString()).toBe("0");
        });

        it("should prioritize avgOpenPrice over entryPrice", () => {
            const raw = {
                avgOpenPrice: "200",
                entryPrice: "100"
            };
            const result = mapToOMSPosition(raw);
            expect(result.entryPrice.toString()).toBe("200");
        });

        // Regression (BUG-0062): closePosition()/flashClosePosition() need
        // positionId/positionMode to close a HEDGE-mode position correctly.
        // Both are present on Bitunix's raw position payload but were
        // silently dropped before reaching OMSPosition.
        it("carries positionId through and normalizes positionMode to lowercase", () => {
            const result = mapToOMSPosition({
                symbol: "BTCUSDT",
                positionId: "662491704776252252",
                positionMode: "HEDGE",
            });
            expect(result.positionId).toBe("662491704776252252");
            expect(result.positionMode).toBe("hedge");
        });

        it("normalizes ONE_WAY to one_way", () => {
            const result = mapToOMSPosition({ symbol: "BTCUSDT", positionMode: "ONE_WAY" });
            expect(result.positionMode).toBe("one_way");
        });

        it("keeps a spelling the venue never documented unknown instead of guessing one_way (BUG-1001)", () => {
            for (const raw of ["ONEWAY", "hedge-ish", "", 1, null]) {
                expect(mapToOMSPosition({ symbol: "BTCUSDT", positionMode: raw }).positionMode).toBeUndefined();
            }
            expect(mapToOMSPosition({ symbol: "BTCUSDT", positionMode: " one_way " }).positionMode).toBe("one_way");
        });

        it("leaves positionId/positionMode undefined when absent", () => {
            const result = mapToOMSPosition({ symbol: "BTCUSDT" });
            expect(result.positionId).toBeUndefined();
            expect(result.positionMode).toBeUndefined();
        });
    });

    describe("mapToOMSOrder", () => {
        it("should map valid order data correctly", () => {
             const raw = {
                 orderId: "12345",
                 symbol: "BTCUSDT",
                 side: "BUY",
                 type: "LIMIT",
                 orderStatus: "FILLED",
                 price: "50000",
                 qty: "1",
                 dealAmount: "1",
                 ctime: 1600000000000
             };

             const result = mapToOMSOrder(raw);
             expect(result.id).toBe("12345");
             expect(result.side).toBe("buy");
             expect(result.status).toBe("filled");
             expect(result.price.toString()).toBe("50000");
             expect(result.amount.toString()).toBe("1");
             expect(result.filledAmount.toString()).toBe("1");
        });

        // FEAT-0879 H5: the order channel is where a live grid learns its fills.
        // docs/bitunix-api/08_websocket.md, Order Channel push parameters.
        it("keeps what a live grid needs from an order-channel push", () => {
            const result = mapToOMSOrder({
                event: "UPDATE",
                orderId: "11",
                symbol: "BTCUSDT",
                side: "BUY",
                type: "LIMIT",
                qty: "0.01",
                price: "41000",
                ctime: "2024-05-16T08:13:09.123456789Z",
                mtime: "2024-05-16T09:00:00.500000000Z",
                orderStatus: "PART_FILLED",
                averagePrice: "40990",
                dealAmount: "0.004",
                fee: "0.0164",
                clientId: "grid:g-1:s3:open",
            });

            expect(result.clientOrderId).toBe("grid:g-1:s3:open");
            expect(result.avgPrice?.toString()).toBe("40990");
            expect(result.fee?.toString()).toBe("0.0164");
            expect(result.status).toBe("pending");
            // The channel's times are ISO strings: a NaN here dates a fill nowhere.
            expect(result.timestamp).toBe(Date.parse("2024-05-16T08:13:09.123Z"));
            expect(result.updatedAt).toBe(Date.parse("2024-05-16T09:00:00.500Z"));
        });

        it("reads a partly filled, then cancelled order as finished", () => {
            expect(mapToOMSOrder({ orderId: "1", orderStatus: "PART_FILLED_CANCELED" }).status).toBe(
                "cancelled",
            );
        });

        it("leaves the optional fields absent when the venue sends none", () => {
            const result = mapToOMSOrder({ orderId: "1", ctime: 1600000000000 });

            expect(result.clientOrderId).toBeUndefined();
            expect(result.avgPrice).toBeUndefined();
            expect(result.fee).toBeUndefined();
            expect(result.updatedAt).toBeUndefined();
            expect(result.timestamp).toBe(1600000000000);
        });

        it("should convert numeric orderId to string safely", () => {
            const raw = { orderId: 12345 };
            const result = mapToOMSOrder(raw);
            expect(result.id).toBe("12345");
        });

        it("should handle missing numeric fields", () => {
            const result = mapToOMSOrder({});
            expect(result.price.toString()).toBe("0");
            expect(result.amount.toString()).toBe("0");
        });

        it("should not throw when a numeric field holds a non-numeric string", () => {
            // Regression: `new Decimal("MARKET")` throws (decimal.js does not
            // return NaN like Number() does), which used to crash the whole
            // reactive tree consuming OMS state when a raw WS/API field ended
            // up here malformed.
            const raw = {
                orderId: "1",
                symbol: "ETHUSDT",
                side: "BUY",
                type: "MARKET",
                price: "MARKET",
                qty: "MARKET",
                dealAmount: "MARKET",
            };

            const result = mapToOMSOrder(raw);
            expect(result.price.toString()).toBe("0");
            expect(result.amount.toString()).toBe("0");
            expect(result.filledAmount.toString()).toBe("0");
        });
    });

    // Bug: a user reported PnL on an open position only refreshing after a
    // full page reload — Bitunix's WS position channel doesn't push on
    // every price tick, only on order events, so a value read straight off
    // the account store goes stale between those.
    describe("calculateLiveUnrealizedPnl", () => {
        it("computes long PnL as (mark - entry) * size", () => {
            const pnl = calculateLiveUnrealizedPnl(
                "long",
                new Decimal("100"),
                new Decimal("110"),
                new Decimal("2"),
            );
            expect(pnl.toString()).toBe("20");
        });

        it("computes short PnL as (entry - mark) * size", () => {
            const pnl = calculateLiveUnrealizedPnl(
                "short",
                new Decimal("100"),
                new Decimal("90"),
                new Decimal("2"),
            );
            expect(pnl.toString()).toBe("20");
        });

        it("is negative when a long position is underwater", () => {
            const pnl = calculateLiveUnrealizedPnl(
                "long",
                new Decimal("100"),
                new Decimal("95"),
                new Decimal("1"),
            );
            expect(pnl.toString()).toBe("-5");
        });

        it("tracks a rising mark price the way a page reload's REST snapshot would", () => {
            const entry = new Decimal("1921.34");
            const size = new Decimal("0.003");
            const atOpen = calculateLiveUnrealizedPnl("short", entry, new Decimal("1921.34"), size);
            const afterMove = calculateLiveUnrealizedPnl("short", entry, new Decimal("1918.00"), size);
            expect(atOpen.toString()).toBe("0");
            expect(afterMove.gt(atOpen)).toBe(true);
        });
    });
});

// BUG-0751: no venue documents `filledQty`; `dealAmount` is the one field.
describe("mapToOMSOrder traded amount", () => {
    it.each([
        ["stated as zero", { dealAmount: "0" }],
        ["absent, indistinguishable from zero at this layer", {}],
    ])("is 0 when dealAmount is %s", (_label, payload) => {
        expect(mapToOMSOrder({ orderId: "1", ...payload }).filledAmount.toString()).toBe("0");
    });

    it("ignores an undocumented filledQty", () => {
        expect(mapToOMSOrder({ orderId: "1", filledQty: "5" }).filledAmount.toString()).toBe("0");
    });
});
