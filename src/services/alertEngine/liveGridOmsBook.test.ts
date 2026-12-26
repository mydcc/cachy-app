/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify it under
 * the terms of the GNU Affero General Public License as published by the Free
 * Software Foundation, either version 3 of the License, or (at your option) any
 * later version.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
 * FOR A PARTICULAR PURPOSE.  See the GNU Affero General Public License for more
 * details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * FEAT-0879 stage 3 — the venue book, fed by the order management system.
 *
 * The OMS is where the private `order` and `position` channels already land
 * and where the REST reads put what they learned. This adapter turns it into
 * the book the live grid runtime reads, without a second cache of its own.
 */

import { describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

import type { OMSOrder, OMSPosition } from "../omsTypes";
import { omsService, subscribeOrderTransitions } from "../omsService";
import { createOmsVenueBook, mapOmsOrder, mapOmsPosition } from "./liveGridOmsBook";

function omsOrder(over: Partial<OMSOrder> = {}): OMSOrder {
    return {
        id: "o-1",
        clientOrderId: "grid:g-1:s0:open",
        symbol: "BTCUSDT",
        side: "buy",
        type: "limit",
        status: "pending",
        price: new Decimal(41000),
        amount: new Decimal("0.01"),
        filledAmount: new Decimal(0),
        timestamp: 1000,
        ...over,
    };
}

function omsPosition(over: Partial<OMSPosition> = {}): OMSPosition {
    return {
        symbol: "BTCUSDT",
        side: "long",
        amount: new Decimal("0.05"),
        entryPrice: new Decimal(41000),
        unrealizedPnl: new Decimal(0),
        leverage: new Decimal(5),
        marginMode: "isolated",
        ...over,
    };
}

describe("the OMS order, as the book reads it", () => {
    it("maps a pending order as resting and a partial one as partly filled", () => {
        expect(mapOmsOrder(omsOrder())).toMatchObject({
            orderId: "o-1",
            clientId: "grid:g-1:s0:open",
            symbol: "BTCUSDT",
            side: "BUY",
            qty: "0.01",
            price: "41000",
            filledQty: "0",
            status: "NEW",
        });
        expect(mapOmsOrder(omsOrder({ filledAmount: new Decimal("0.004") }))?.status).toBe(
            "PARTIALLY_FILLED",
        );
    });

    it("takes the venue's own fill average over the limit price", () => {
        expect(
            mapOmsOrder(omsOrder({ status: "filled", filledAmount: new Decimal("0.01"), avgPrice: new Decimal("40990") }))
                ?.avgPrice,
        ).toBe("40990");
        expect(mapOmsOrder(omsOrder())?.avgPrice).toBeUndefined();
    });

    it("carries the order's fee so far (M3)", () => {
        expect(mapOmsOrder(omsOrder({ fee: new Decimal("0.02") }))?.fee).toBe("0.02");
        expect(mapOmsOrder(omsOrder())?.fee).toBeUndefined();
    });

    it("maps the terminal states", () => {
        expect(mapOmsOrder(omsOrder({ status: "filled" }))?.status).toBe("FILLED");
        expect(mapOmsOrder(omsOrder({ status: "cancelled" }))?.status).toBe("CANCELED");
        expect(mapOmsOrder(omsOrder({ status: "expired" }))?.status).toBe("CANCELED");
        expect(mapOmsOrder(omsOrder({ status: "rejected" }))?.status).toBe("REJECTED");
    });

    it("leaves an order that names no grid out of the book", () => {
        expect(mapOmsOrder(omsOrder({ clientOrderId: undefined }))).toBeNull();
        expect(mapOmsOrder(omsOrder({ clientOrderId: "manual-1" }))).toBeNull();
    });

    it("maps a position with its id, entry and leverage, so a close can address it", () => {
        expect(mapOmsPosition(omsPosition({ positionId: "111" }))).toEqual({
            symbol: "BTCUSDT",
            side: "long",
            qty: "0.05",
            positionId: "111",
            entryPrice: "41000",
            leverage: "5",
        });
        expect(mapOmsPosition(omsPosition()).positionId).toBeUndefined();
        // FEAT-0904: handed on when stated, never invented.
        expect(mapOmsPosition(omsPosition({ funding: new Decimal("-0.2") })).funding).toBe("-0.2");
        expect(mapOmsPosition(omsPosition())).not.toHaveProperty("funding");
    });

    it("leaves out an entry and a leverage the venue has not named, which the OMS keeps as 0 (BUG-1037)", () => {
        const mapped = mapOmsPosition(omsPosition({ entryPrice: new Decimal(0), leverage: new Decimal(0) }));

        expect(mapped).not.toHaveProperty("entryPrice");
        expect(mapped).not.toHaveProperty("leverage");
    });
});

describe("the OMS-backed book", () => {
    function wiring() {
        let positions: OMSPosition[] = [];
        const listeners = new Set<(order: OMSOrder) => void>();
        const observe = vi.fn((fn: (order: OMSOrder) => void) => {
            listeners.add(fn);
            return () => {
                listeners.delete(fn);
            };
        });
        const book = createOmsVenueBook({
            positions: () => positions,
            observeOrder: observe,
            now: () => 9_000_000,
        });
        return {
            book,
            observe,
            setPositions: (next: OMSPosition[]) => {
                positions = next;
            },
            push: (order: OMSOrder) => listeners.forEach((fn) => fn(order)),
            listeners,
        };
    }

    it("registers one observer and books what it reports", () => {
        const w = wiring();
        const off = w.book.subscribe();

        w.push(omsOrder({ status: "filled", filledAmount: new Decimal("0.01") }));
        w.push(omsOrder({ status: "filled", filledAmount: new Decimal("0.01") }));

        expect(w.observe).toHaveBeenCalledTimes(1);
        expect(w.book.drainFills("g-1").map((f) => f.qty.toString())).toEqual(["0.01"]);
        off();
        expect(w.listeners.size).toBe(0);
    });

    it("books only the new part of an order after a reload (review 2, N2)", () => {
        let stored: Record<string, unknown> = {};
        const marks = {
            read: () => stored,
            write: (all: Record<string, unknown>) => {
                stored = JSON.parse(JSON.stringify(all));
            },
        };
        const before = new Set<(order: OMSOrder) => void>();
        const first = createOmsVenueBook({
            positions: () => [],
            observeOrder: (fn) => (before.add(fn), () => before.delete(fn)),
            marks,
        });
        first.subscribe();
        before.forEach((fn) => fn(omsOrder({ filledAmount: new Decimal("0.004") })));
        const drained = first.drainFills("g-1");
        expect(drained.map((f) => f.qty.toString())).toEqual(["0.004"]);
        // Journalled; an unsettled fill would come back too (BUG-0885).
        drained.forEach((f) => first.settleFill(f));

        // A new page: a new book over the same device storage.
        const after = new Set<(order: OMSOrder) => void>();
        const second = createOmsVenueBook({
            positions: () => [],
            observeOrder: (fn) => (after.add(fn), () => after.delete(fn)),
            marks,
        });
        second.subscribe();
        after.forEach((fn) => fn(omsOrder({ status: "filled", filledAmount: new Decimal("0.01") })));

        expect(second.drainFills("g-1").map((f) => f.qty.toString())).toEqual(["0.006"]);
    });

    it("detaches only its own listener, leaving another one in place (H7)", () => {
        const w = wiring();
        const other = vi.fn();
        w.listeners.add(other);
        const off = w.book.subscribe();

        off();
        w.push(omsOrder());

        expect(other).toHaveBeenCalledTimes(1);
        expect(w.listeners.size).toBe(1);
    });

    it("reads unreadable until the first venue read lands", () => {
        const w = wiring();

        expect(w.book.bookUnreadable()).toBe(true);
        w.book.applySnapshot({ orders: [], positions: [] });
        expect(w.book.bookUnreadable()).toBe(false);
        expect(w.book.needsReconcile()).toBe(false);
    });

    it("dates a fill when the venue changed the order, not when it was created (H5)", () => {
        const w = wiring();
        w.book.subscribe();

        // Created yesterday, filled today: the creation time would put today's
        // loss into yesterday, out of reach of today's limit.
        w.push(omsOrder({ status: "filled", filledAmount: new Decimal("0.01"), timestamp: 1000, updatedAt: 5_000_000 }));

        expect(w.book.drainFills("g-1").map((f) => f.at)).toEqual([5_000_000]);
    });

    it("dates a fill at its arrival when the venue names no change time (H5)", () => {
        const w = wiring();
        w.book.subscribe();

        w.push(omsOrder({ status: "filled", filledAmount: new Decimal("0.01"), timestamp: 1000 }));

        expect(w.book.drainFills("g-1").map((f) => f.at)).toEqual([9_000_000]);
    });

    it("dates a recovered fill at the venue's change time or now, never at 1970 (M5)", () => {
        const w = wiring();
        w.book.applySnapshot({ orders: [], positions: [] });
        w.book.markGap();
        w.book.applySnapshot({
            orders: [
                omsOrder({ id: "o-1", status: "filled", filledAmount: new Decimal("0.01"), updatedAt: 5_000_000 }),
                omsOrder({
                    id: "o-2",
                    clientOrderId: "grid:g-1:s1:open",
                    status: "filled",
                    filledAmount: new Decimal("0.01"),
                }),
            ].map((order) => mapOmsOrder(order)!),
            positions: [],
        });

        expect(w.book.drainFills("g-1").map((f) => f.at)).toEqual([5_000_000, 9_000_000]);
    });

    it("recovers a fill that landed while the socket was down", () => {
        const w = wiring();
        w.book.applySnapshot({ orders: [], positions: [] });
        w.book.markGap();

        const read = {
            orders: [mapOmsOrder(omsOrder({ status: "filled", filledAmount: new Decimal("0.01") }))!],
            positions: [],
        };
        w.book.applySnapshot(read);
        w.book.applySnapshot(read);

        expect(w.book.drainFills("g-1").map((f) => f.qty.toString())).toEqual(["0.01"]);
    });

    it("serves the positions the OMS holds now, not as of the last read", () => {
        const w = wiring();
        w.book.applySnapshot({ orders: [], positions: [] });
        // The position channel and the REST position read both land in the
        // OMS; a copy taken at the last read would miss a position opened since.
        w.setPositions([omsPosition()]);

        expect(w.book.positions()).toEqual([
            {
                symbol: "BTCUSDT",
                side: "long",
                qty: "0.05",
                entryPrice: "41000",
                leverage: "5",
            },
        ]);
    });
});

describe("FEAT-0879 review #2 — a partial fill reaches the grid through the real OMS", () => {
    it("books each growing partial fill of a resting order as its own delta", () => {
        omsService.reset();
        const book = createOmsVenueBook({ positions: () => [], observeOrder: subscribeOrderTransitions });
        const unsubscribe = book.subscribe();
        book.applySnapshot({ orders: [], positions: [] });

        omsService.updateOrder(omsOrder());
        omsService.updateOrder(omsOrder({ filledAmount: new Decimal("0.004") }));
        omsService.updateOrder(omsOrder({ filledAmount: new Decimal("0.007") }));

        expect(book.drainFills("g-1").map((f) => f.qty.toString())).toEqual(["0.004", "0.003"]);
        unsubscribe();
        omsService.reset();
    });
});

describe("FEAT-0879 review 3 R8 — a manual order is seen, never adopted", () => {
    it("owes a venue read when an order that names no grid moves", () => {
        omsService.reset();
        const book = createOmsVenueBook({ positions: () => [], observeOrder: subscribeOrderTransitions });
        const unsubscribe = book.subscribe();
        book.applySnapshot({ orders: [], positions: [] });

        omsService.updateOrder(omsOrder({ id: "m-1", clientOrderId: "cachy-123" }));

        expect(book.needsReconcile()).toBe(true);
        expect(book.orders()).toEqual([]);
        unsubscribe();
        omsService.reset();
    });

    it("stays current for an order on a symbol no live grid trades", () => {
        omsService.reset();
        const book = createOmsVenueBook({
            positions: () => [],
            observeOrder: subscribeOrderTransitions,
            isWatchedSymbol: (symbol) => symbol === "ETHUSDT",
        });
        const unsubscribe = book.subscribe();
        book.applySnapshot({ orders: [], positions: [] });

        omsService.updateOrder(omsOrder({ id: "m-1", clientOrderId: "cachy-123", symbol: "BTCUSDT" }));
        expect(book.needsReconcile()).toBe(false);

        omsService.updateOrder(omsOrder({ id: "m-2", clientOrderId: "cachy-124", symbol: "ETHUSDT" }));
        expect(book.needsReconcile()).toBe(true);
        unsubscribe();
        omsService.reset();
    });
});
