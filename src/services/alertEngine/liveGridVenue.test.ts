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
 * FEAT-0879 stage 3 — ADR-0031 decision 8: the venue is the book, the
 * runtime's view is a cache. Placements are throttled below the venue's
 * limit, nothing is placed before a reconcile after a gap, a restart, a
 * refusal or a rate-limit answer, and fills are matched by `clientId`, so a
 * partial fill books exactly its own size.
 */

import { describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

import type { Condition, GridDocument } from "../../lib/rules/types";
import {
    LIVE_GRID_PLACEMENT_INTERVAL_MS,
    createLiveFillBook,
    createPlacementThrottle,
    createReconcileGate,
    gridClientIdOf,
    liveGridVenueStops,
    missingVenueStops,
} from "./liveGridVenue";

describe("ADR-0031 decision 8 — throttled placement", () => {
    it("waits out the interval between two placements and none when time has passed", async () => {
        let now = 1000;
        const sleep = vi.fn(async (ms: number) => {
            now += ms;
        });
        const throttle = createPlacementThrottle({ now: () => now, sleep });

        await throttle.place(async () => 1);
        expect(sleep).not.toHaveBeenCalled();

        await throttle.place(async () => 2);
        expect(sleep).toHaveBeenCalledWith(LIVE_GRID_PLACEMENT_INTERVAL_MS);

        now += LIVE_GRID_PLACEMENT_INTERVAL_MS;
        sleep.mockClear();
        await throttle.place(async () => 3);
        expect(sleep).not.toHaveBeenCalled();
    });

    it("runs concurrent placements one after the other", async () => {
        let now = 0;
        const sleep = vi.fn(async (ms: number) => {
            now += ms;
        });
        const order: string[] = [];
        const throttle = createPlacementThrottle({ now: () => now, sleep });

        const slow = throttle.place(async () => {
            order.push("a");
        });
        const fast = throttle.place(async () => {
            order.push("b");
        });
        await Promise.all([slow, fast]);

        expect(order).toEqual(["a", "b"]);
        expect(sleep).toHaveBeenCalled();
    });

    it("releases the next placement when one fails", async () => {
        let now = 0;
        const sleep = vi.fn(async (ms: number) => {
            now += ms;
        });
        const throttle = createPlacementThrottle({ now: () => now, sleep });

        await expect(
            throttle.place(async () => {
                throw new Error("refused");
            }),
        ).rejects.toThrow("refused");
        await expect(throttle.place(async () => "next")).resolves.toBe("next");
    });
});

describe("ADR-0031 decision 8 — nothing is placed before a reconcile", () => {
    it("may place at first, and not again until reconciled after a gap", () => {
        const gate = createReconcileGate();

        expect(gate.mayPlace()).toBe(true);
        gate.require("gap");
        expect(gate.mayPlace()).toBe(false);
        gate.satisfied();
        expect(gate.mayPlace()).toBe(true);
    });

    it.each(["restart", "refused", "rate-limited"] as const)(
        "requires a reconcile after a %s",
        (reason) => {
            const gate = createReconcileGate();
            gate.require(reason);

            expect(gate.mayPlace()).toBe(false);
            expect(gate.pending).toEqual([reason]);
            gate.satisfied();
            expect(gate.pending).toEqual([]);
        },
    );

    it("stays blocked while a second cause arrives before the reconcile", () => {
        const gate = createReconcileGate();
        gate.require("gap");
        gate.require("rate-limited");

        expect(gate.pending).toEqual(["gap", "rate-limited"]);
        gate.satisfied();
        expect(gate.mayPlace()).toBe(true);
    });
});

describe("ADR-0031 decision 8 — fills matched by clientId", () => {
    const event = (over: Partial<Parameters<ReturnType<typeof createLiveFillBook>["apply"]>[0]> = {}) => ({
        clientId: "grid-1",
        status: "FILLED" as const,
        filledQty: "0.01",
        avgPrice: "40000",
        at: 1,
        ...over,
    });

    it("names the grid, slot and leg of an order, and nothing else", () => {
        expect(gridClientIdOf("grid:g-1:s3:open")).toEqual({
            gridId: "g-1",
            slotIndex: 3,
            leg: "open",
        });
        expect(gridClientIdOf("grid:g-1:s-1:close")).toEqual({
            gridId: "g-1",
            slotIndex: -1,
            leg: "close",
        });
        expect(gridClientIdOf("grid:g-1:s0:open:extra")).toBeNull();
        expect(gridClientIdOf("manual-123")).toBeNull();
    });

    it("books a partial fill as exactly its size, then the rest", () => {
        const book = createLiveFillBook();

        const first = book.apply(event({ clientId: "grid:g-1:s2:open", filledQty: "0.004" }));
        const second = book.apply(event({ clientId: "grid:g-1:s2:open", filledQty: "0.01", at: 2 }));

        expect(first).toMatchObject({ kind: "fill" });
        expect(second).toMatchObject({ kind: "fill" });
        if (first.kind === "fill" && second.kind === "fill") {
            expect(first.fill.qty.toString()).toBe("0.004");
            expect(second.fill.qty.toString()).toBe("0.006");
            expect(second.fill.slotIndex).toBe(2);
            expect(second.fill.leg).toBe("open");
        }
        expect(book.drain("g-1").map((f) => f.qty.toString())).toEqual(["0.004", "0.006"]);
        expect(book.drain("g-1")).toEqual([]);
    });

    it("books the slot's next cycle: its clientId repeats, its venue order does not", () => {
        const book = createLiveFillBook();

        book.apply(event({ clientId: "grid:g-1:s0:open", orderId: "o-1", filledQty: "0.01" }));
        // The slot closed and opened again: same deterministic clientId, a new
        // venue order, and its cumulative fill starts from zero.
        const next = book.apply(event({ clientId: "grid:g-1:s0:open", orderId: "o-2", filledQty: "0.01", at: 5 }));

        expect(next).toMatchObject({ kind: "fill" });
        expect(book.drain("g-1").map((f) => f.orderId)).toEqual(["o-1", "o-2"]);
    });

    it("books nothing twice for a repeated event", () => {
        const book = createLiveFillBook();
        book.apply(event({ clientId: "grid:g-1:s0:open", filledQty: "0.01" }));

        expect(book.apply(event({ clientId: "grid:g-1:s0:open", filledQty: "0.01" }))).toEqual({
            kind: "ignored",
        });
        expect(book.drain("g-1")).toHaveLength(1);
    });

    it("reports an order it cannot account for instead of adopting it", () => {
        const book = createLiveFillBook();

        expect(book.apply(event({ clientId: "someone-else" }))).toEqual({ kind: "unaccounted" });
        expect(book.drain("g-1")).toEqual([]);
    });

    it("keeps the grids' fills apart", () => {
        const book = createLiveFillBook();
        book.apply(event({ clientId: "grid:g-1:s0:open" }));
        book.apply(event({ clientId: "grid:g-2:s0:open" }));

        expect(book.drain("g-1").map((f) => f.gridId)).toEqual(["g-1"]);
        expect(book.drain("g-2").map((f) => f.gridId)).toEqual(["g-2"]);
    });

    it("does not book a fill without a price", () => {
        const book = createLiveFillBook();

        const result = book.apply(event({ clientId: "grid:g-1:s0:open", avgPrice: undefined }));

        expect(result).toEqual({ kind: "unaccounted" });
        expect(book.drain("g-1")).toEqual([]);
    });

    it("carries the side the order was placed at, for a neutral grid's slots", () => {
        const book = createLiveFillBook();
        book.apply(event({ clientId: "grid:g-1:s0:open", side: "SELL" }));

        expect(book.drain("g-1")[0].side).toBe("SELL");
    });

    it("carries the venue ids and the arrival time with each fill", () => {
        const book = createLiveFillBook();
        book.apply(
            event({
                clientId: "grid:g-1:s1:close",
                orderId: "ord-1",
                filledQty: new Decimal("0.5").toString(),
                avgPrice: "41000.5",
                at: 77,
            }),
        );

        expect(book.drain("g-1")).toEqual([
            {
                gridId: "g-1",
                slotIndex: 1,
                leg: "close",
                orderId: "ord-1",
                qty: new Decimal("0.5"),
                price: new Decimal("41000.5"),
                at: 77,
            },
        ]);
    });
});

describe("ADR-0031 decision 5 — the venue stop sits at the grid's price stop", () => {
    const stop = (op: "lt" | "gt", value: string): Condition =>
        ({
            kind: "compare",
            left: { kind: "price", field: "close" },
            op,
            right: { kind: "constant", value },
            timeframe: "1h",
        }) as Condition;

    const grid = (side: "long" | "short" | "neutral", stops: Condition[]): GridDocument =>
        ({ kind: "grid", side, stop_out: stops }) as GridDocument;

    it("names one stop for a directional grid", () => {
        expect(liveGridVenueStops(grid("long", [stop("lt", "38000")]))).toEqual([
            { side: "long", price: new Decimal(38000) },
        ]);
        expect(liveGridVenueStops(grid("short", [stop("gt", "52000")]))).toEqual([
            { side: "short", price: new Decimal(52000) },
        ]);
    });

    it("names both for a neutral grid", () => {
        expect(liveGridVenueStops(grid("neutral", [stop("lt", "38000"), stop("gt", "52000")]))).toEqual([
            { side: "long", price: new Decimal(38000) },
            { side: "short", price: new Decimal(52000) },
        ]);
    });

    it("takes the tightest stop of each direction", () => {
        expect(
            liveGridVenueStops(grid("long", [stop("lt", "34000"), stop("lt", "38000")])),
        ).toEqual([{ side: "long", price: new Decimal(38000) }]);
    });

    it("names nothing when the grid states no pure price stop for a side", () => {
        const indicatorStop = {
            kind: "compare",
            left: { kind: "indicator", indicator: { id: "rsi", params: {} } },
            op: "lt",
            right: { kind: "constant", value: "30" },
            timeframe: "1h",
        } as Condition;

        expect(liveGridVenueStops(grid("long", [indicatorStop]))).toEqual([]);
    });

    it("takes the run's resolved stop, so a relative range has one too", () => {
        const relative = { kind: "grid", side: "long", stop_out: [] } as GridDocument;

        expect(liveGridVenueStops(relative)).toEqual([]);
        expect(liveGridVenueStops(relative, new Decimal(39000))).toEqual([
            { side: "long", price: new Decimal(39000) },
        ]);
        expect(missingVenueStops(relative, new Set(), new Decimal(39000))).toEqual([
            { side: "long", price: new Decimal(39000) },
        ]);
    });

    it("names the sides still without a venue stop", () => {
        const live = grid("neutral", [stop("lt", "38000"), stop("gt", "52000")]);

        expect(missingVenueStops(live, new Set()).map((s) => s.side)).toEqual(["long", "short"]);
        expect(missingVenueStops(live, new Set(["long"])).map((s) => s.side)).toEqual(["short"]);
        expect(missingVenueStops(live, new Set(["long", "short"]))).toEqual([]);
    });
});
