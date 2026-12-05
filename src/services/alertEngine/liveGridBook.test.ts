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
 * FEAT-0879 stage 3 — the live book (ADR-0031 decisions 7, 8, 9 and 12).
 *
 * A live grid's book is the venue's, not the paper book: the slot check reads
 * the venue's orders and positions, a stop-out or an account switch withdraws
 * exactly this grid's own resting orders by `clientId`, and `cancel-all` is
 * never sent.
 */

import { describe, expect, it } from "vitest";

import type { GridDocument } from "../../lib/rules/types";
import {
    findLiveSlotConflict,
    liveOrderOwner,
    ownedRestingOrders,
    type LiveBookOrder,
    type LiveBookPosition,
} from "./liveGridBook";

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
        consequence_level: "send",
        ...over,
    }) as GridDocument;

describe("ADR-0031 decision 9 — whose order it is", () => {
    it("reads the grid off a slot clientId and nothing else", () => {
        expect(liveOrderOwner("grid:g-1:s0:open")).toBe("g-1");
        expect(liveOrderOwner("grid:g-1:s-2:close")).toBe("g-1");
        expect(liveOrderOwner("manual-order")).toBeNull();
        expect(liveOrderOwner(undefined)).toBeNull();
    });
});

describe("ADR-0031 decision 9 — a stop-out withdraws exactly its own orders", () => {
    it("keeps this grid's resting orders and drops every other", () => {
        const orders = [
            order({ orderId: "o-1", clientId: "grid:g-1:s0:open" }),
            order({ orderId: "o-2", clientId: "grid:g-1:s1:open" }),
            order({ orderId: "o-3", clientId: "grid:g-2:s0:open" }),
            order({ orderId: "o-4" }),
            order({ orderId: "o-5", clientId: "grid:g-1:s0:close", tradeSide: "CLOSE" }),
        ];

        // Every leg: a stop-out withdraws the ladder, then closes the position.
        expect(ownedRestingOrders("g-1", orders).map((o) => o.orderId)).toEqual([
            "o-1",
            "o-2",
            "o-5",
        ]);
    });

    it("takes the opening leg or any leg, as asked", () => {
        const orders = [
            order({ orderId: "o-1", clientId: "grid:g-1:s0:open", tradeSide: "OPEN" }),
            order({ orderId: "o-2", clientId: "grid:g-1:s0:close", tradeSide: "CLOSE" }),
        ];

        expect(ownedRestingOrders("g-1", orders, "open").map((o) => o.orderId)).toEqual(["o-1"]);
        expect(ownedRestingOrders("g-1", orders).map((o) => o.orderId)).toEqual(["o-1", "o-2"]);
    });

    it("leaves a filled or cancelled order out: it cannot be cancelled again", () => {
        const orders = [
            order({ orderId: "o-1", clientId: "grid:g-1:s0:open", status: "FILLED" }),
            order({ orderId: "o-2", clientId: "grid:g-1:s1:open", status: "CANCELED" }),
            order({ orderId: "o-3", clientId: "grid:g-1:s2:open", status: "PARTIALLY_FILLED" }),
        ];

        expect(ownedRestingOrders("g-1", orders).map((o) => o.orderId)).toEqual(["o-3"]);
    });
});

describe("ADR-0031 decision 7 — the slot is read from the venue's book", () => {
    const conflict = (
        over: {
            grid?: Partial<GridDocument>;
            orders?: LiveBookOrder[];
            positions?: LiveBookPosition[];
            otherLiveGrids?: readonly { id: string; symbol: string; side: GridDocument["side"]; running: boolean }[];
        } = {},
    ) => {
        const grid = live(over.grid);
        return findLiveSlotConflict({
            grid,
            orders: over.orders ?? [],
            positions: over.positions ?? [],
            otherLiveGrids: over.otherLiveGrids ?? [],
        });
    };

    it("passes an empty book", () => {
        expect(conflict()).toBeNull();
    });

    it("passes this grid's own orders and closing orders of any side", () => {
        expect(
            conflict({
                orders: [
                    order({ clientId: "grid:g-1:s0:open" }),
                    order({ clientId: "manual-1", tradeSide: "CLOSE" }),
                ],
            }),
        ).toBeNull();
    });

    it("refuses a manual position on the slot", () => {
        expect(conflict({ positions: [{ symbol: "BTCUSDT", side: "long", qty: "0.1" }] })).toEqual({
            reason: "manual-position",
        });
    });

    it("leaves a filled or cancelled order out: only a resting one holds the slot", () => {
        expect(
            conflict({
                orders: [
                    order({ orderId: "m-1", clientId: "manual-1", status: "FILLED" }),
                    order({ orderId: "m-2", clientId: "manual-2", status: "CANCELED" }),
                ],
            }),
        ).toBeNull();
    });

    it("refuses a manual opening order on the slot, whatever its price", () => {
        expect(conflict({ orders: [order({ clientId: "manual-1" })] })).toEqual({
            reason: "manual-order",
        });
    });

    it("names another running live grid", () => {
        expect(
            conflict({
                orders: [order({ clientId: "grid:g-2:s0:open" })],
                otherLiveGrids: [{ id: "g-2", symbol: "BTCUSDT", side: "long", running: true }],
            }),
        ).toEqual({ reason: "other-grid", ownerId: "g-2" });
    });

    it("ignores another live grid's order that has no run behind it", () => {
        expect(
            conflict({
                orders: [order({ clientId: "grid:g-2:s0:open" })],
                otherLiveGrids: [{ id: "g-2", symbol: "BTCUSDT", side: "long", running: false }],
            }),
        ).toEqual({ reason: "manual-order" });
    });

    it("checks only the directions the grid opens", () => {
        // A short position on a long grid's symbol is not its slot.
        expect(conflict({ positions: [{ symbol: "BTCUSDT", side: "short", qty: "0.1" }] })).toBeNull();
        // A neutral grid opens both, so the short side is its slot too.
        expect(
            conflict({
                grid: { side: "neutral" },
                positions: [{ symbol: "BTCUSDT", side: "short", qty: "0.1" }],
            }),
        ).toEqual({ reason: "manual-position" });
    });

    it("does not read another symbol's book", () => {
        expect(
            conflict({
                orders: [order({ symbol: "ETHUSDT", clientId: "manual-1" })],
                positions: [{ symbol: "ETHUSDT", side: "long", qty: "1" }],
            }),
        ).toBeNull();
    });

    it("reads the symbol and side however they are spelled", () => {
        expect(
            conflict({
                grid: { symbol: "btcusdt" },
                positions: [{ symbol: "BTCUSDT", side: "long", qty: "0.1" }],
            }),
        ).toEqual({ reason: "manual-position" });
    });
});
