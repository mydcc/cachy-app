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
 * FEAT-0879 stage 3 — the venue's book as a cache (ADR-0031 decision 8).
 *
 * The private `order` channel keeps the cache fresh between reads; REST is
 * the truth after a gap, a restart, a refusal or a rate-limit answer. A fill
 * that happened while the socket was down is recovered from the snapshot's
 * cumulative quantity exactly once, because the fill book books deltas.
 */

import { describe, expect, it } from "vitest";

import { createLiveVenueBook } from "./liveVenueBook";

const order = (over: Record<string, unknown> = {}) => ({
  orderId: "o-1",
  clientId: "grid:g-1:s0:open",
  symbol: "BTCUSDT",
  side: "BUY" as const,
  tradeSide: "OPEN" as const,
  qty: "0.01",
  price: "41000",
  avgPrice: "41000",
  at: 1000,
  status: "NEW",
  ...over,
});

describe("ADR-0031 decision 8 — nothing is placed on an unread cache", () => {
    it("reads unreadable until the first reconcile, and readable after it", () => {
        const book = createLiveVenueBook();

        expect(book.bookUnreadable()).toBe(true);
        expect(book.needsReconcile()).toBe(true);

        book.applySnapshot({ orders: [], positions: [] });

        expect(book.bookUnreadable()).toBe(false);
        expect(book.needsReconcile()).toBe(false);
    });

    it("needs a reconcile again after a gap, and reads a stale snapshot until then", () => {
        const book = createLiveVenueBook();
        book.applySnapshot({ orders: [order()], positions: [] });

        book.markGap();

        expect(book.needsReconcile()).toBe(true);
        // The cache keeps what it had: a gap is not a reason to forget orders.
        expect(book.orders().map((o) => o.orderId)).toEqual(["o-1"]);
    });
});

describe("ADR-0031 decision 8 — the order channel feeds the cache", () => {
    it("adds a new resting order and updates it in place", () => {
        const book = createLiveVenueBook();
        book.applySnapshot({ orders: [], positions: [] });

        book.applyOrderMessage(order());
        book.applyOrderMessage(order({ status: "PARTIALLY_FILLED", filledQty: "0.004" }));

        expect(book.orders()).toEqual([
            expect.objectContaining({
                orderId: "o-1",
                status: "PARTIALLY_FILLED",
                clientId: "grid:g-1:s0:open",
            }),
        ]);
    });

    it("books the fill and hands it to the grid once", () => {
        const book = createLiveVenueBook();
        book.applySnapshot({ orders: [], positions: [] });

        book.applyOrderMessage(order({ status: "PARTIALLY_FILLED", filledQty: "0.004" }));
        book.applyOrderMessage(order({ status: "FILLED", filledQty: "0.01" }));

        expect(book.drainFills("g-1").map((f) => f.qty.toString())).toEqual(["0.004", "0.006"]);
        expect(book.drainFills("g-1")).toEqual([]);
    });

    it("halts on an order it cannot account for, instead of adopting it", () => {
        const book = createLiveVenueBook();
        book.applySnapshot({ orders: [], positions: [] });

        expect(book.applyOrderMessage(order({ clientId: "someone-else" }))).toBe("unaccounted");
        expect(book.needsReconcile()).toBe(true);
        expect(book.orders()).toEqual([]);
    });

    it("never takes a position from the socket", () => {
        const book = createLiveVenueBook();
        book.applySnapshot({ orders: [], positions: [] });

        book.applyOrderMessage(order());

        expect(book.positions()).toEqual([]);
    });
});

describe("ADR-0031 decision 8 — REST is the truth after a gap", () => {
    it("replaces orders and positions with the snapshot", () => {
        const book = createLiveVenueBook();
        book.applySnapshot({ orders: [order()], positions: [] });

        book.applySnapshot({
            orders: [order({ orderId: "o-2", clientId: "grid:g-1:s1:open" })],
            positions: [{ symbol: "BTCUSDT", side: "long", qty: "0.01" }],
        });

        expect(book.orders().map((o) => o.orderId)).toEqual(["o-2"]);
        expect(book.positions()).toEqual([{ symbol: "BTCUSDT", side: "long", qty: "0.01" }]);
    });

    it("recovers a fill that happened while the socket was down, exactly once", () => {
        const book = createLiveVenueBook();
        book.applySnapshot({ orders: [order()], positions: [] });
        book.markGap();

        book.applySnapshot({ orders: [order({ status: "FILLED", filledQty: "0.01" })], positions: [] });
        book.applySnapshot({ orders: [order({ status: "FILLED", filledQty: "0.01" })], positions: [] });

        expect(book.drainFills("g-1").map((f) => f.qty.toString())).toEqual(["0.01"]);
    });

    it("keeps a grid's fills when two grids share the channel", () => {
        const book = createLiveVenueBook();
        book.applySnapshot({ orders: [], positions: [] });

        book.applyOrderMessage(order({ clientId: "grid:g-1:s0:open", filledQty: "0.01", status: "FILLED" }));
        book.applyOrderMessage(
            order({ orderId: "o-2", clientId: "grid:g-2:s0:open", filledQty: "0.02", status: "FILLED" }),
        );

        expect(book.drainFills("g-2").map((f) => f.qty.toString())).toEqual(["0.02"]);
        expect(book.drainFills("g-1").map((f) => f.qty.toString())).toEqual(["0.01"]);
    });

    it("stays owed when a gap fell into a read that was already running (review #1)", () => {
        const book = createLiveVenueBook();
        book.beginRead();

        book.markGap();
        book.applySnapshot({ orders: [], positions: [] });

        // The read began before the gap, so it cannot have seen what the gap lost.
        expect(book.needsReconcile()).toBe(true);
        expect(book.bookUnreadable()).toBe(false);
    });

    it("stays owed when it cannot book a grid's own order, e.g. a close without a price (review #3)", () => {
        const book = createLiveVenueBook();

        book.applySnapshot({
            orders: [
                order({
                    clientId: "grid:g-1:s-1:close",
                    status: "FILLED",
                    filledQty: "0.01",
                    price: undefined,
                    avgPrice: undefined,
                }),
            ],
            positions: [],
        });

        expect(book.needsReconcile()).toBe(true);
    });

    it("is current after a snapshot that holds the trader's own orders: those are not the grid's to book", () => {
        const book = createLiveVenueBook();

        book.applySnapshot({ orders: [order({ clientId: "manual-1" }), order({ orderId: "o-2", clientId: undefined })], positions: [] });

        expect(book.needsReconcile()).toBe(false);
    });

    it("marks a refused request and a rate-limit answer for a reconcile", () => {
        const book = createLiveVenueBook();
        book.applySnapshot({ orders: [], positions: [] });

        book.markRefused();
        expect(book.needsReconcile()).toBe(true);
        book.applySnapshot({ orders: [], positions: [] });
        expect(book.needsReconcile()).toBe(false);

        book.markRateLimited();
        expect(book.needsReconcile()).toBe(true);
    });
});

describe("FEAT-0879 review 3 — the side of a fill, and orders the book has only just placed", () => {
    it("keeps the venue side on the fill: a neutral grid's short opening is not a long (R2)", () => {
        const book = createLiveVenueBook();
        book.applySnapshot({ orders: [], positions: [] });

        book.applyOrderMessage(order({ side: "SELL", status: "FILLED", filledQty: "0.01" }));

        expect(book.drainFills("g-1").map((f) => f.side)).toEqual(["SELL"]);
    });

    it("lists an order from its placement answer, before the channel echoes it (R1)", () => {
        const book = createLiveVenueBook();
        book.applySnapshot({ orders: [], positions: [] });

        book.notePlaced(order({ filledQty: "0" }));

        expect(book.orders()).toEqual([expect.objectContaining({ orderId: "o-1", status: "NEW" })]);
    });

    it("never lets a late placement answer undo what the channel already said (R1)", () => {
        const book = createLiveVenueBook();
        book.applySnapshot({ orders: [], positions: [] });
        book.applyOrderMessage(order({ status: "FILLED", filledQty: "0.01" }));

        book.notePlaced(order({ filledQty: "0" }));

        expect(book.orders()).toEqual([expect.objectContaining({ status: "FILLED" })]);
    });

    it("keeps an order placed while a read ran, unless the read lists it itself (R1)", () => {
        const book = createLiveVenueBook();
        book.beginRead();
        book.notePlaced(order({ filledQty: "0" }));
        book.notePlaced(order({ orderId: "o-2", clientId: "grid:g-1:s1:open", filledQty: "0" }));

        book.applySnapshot({ orders: [order({ status: "PARTIALLY_FILLED", filledQty: "0.004" })], positions: [] });

        expect(book.orders().map((o) => [o.orderId, o.status])).toEqual([
            ["o-1", "PARTIALLY_FILLED"],
            ["o-2", "NEW"],
        ]);
    });
});
