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

    it("books each fill's own share of the order's fee (M3)", () => {
        const book = createLiveFillBook();

        // The venue reports the order's fee so far, as it does its filled size.
        book.apply(event({ clientId: "grid:g-1:s2:open", orderId: "o-1", filledQty: "0.004", fee: "0.01" }));
        book.apply(event({ clientId: "grid:g-1:s2:open", orderId: "o-1", filledQty: "0.01", fee: "0.025" }));

        expect(book.drain("g-1").map((f) => f.fee?.toString())).toEqual(["0.01", "0.015"]);
    });

    it("leaves a fill's fee unknown when the venue names none", () => {
        const book = createLiveFillBook();
        book.apply(event({ clientId: "grid:g-1:s2:open", orderId: "o-1" }));

        expect(book.drain("g-1")[0].fee).toBeUndefined();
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
                cumulative: new Decimal("0.5"),
                price: new Decimal("41000.5"),
                at: 77,
            },
        ]);
    });
});

describe("FEAT-0879 review 2 — what an order has booked, across reloads and prices", () => {
    const event = (over: Partial<Parameters<ReturnType<typeof createLiveFillBook>["apply"]>[0]> = {}) => ({
        clientId: "grid:g-1:s0:open",
        orderId: "o-1",
        status: "PARTIALLY_FILLED" as const,
        filledQty: "0.4",
        avgPrice: "40000",
        at: 1,
        ...over,
    });

    function memoryMarks() {
        let stored: Record<string, unknown> = {};
        return {
            read: () => stored,
            write: (all: Record<string, unknown>) => {
                stored = JSON.parse(JSON.stringify(all));
            },
        };
    }

    it("books only what was not booked before a reload (N2)", () => {
        const marks = memoryMarks();
        createLiveFillBook(marks).apply(event({ fee: "0.08" }));

        // The page reloads; the venue now reports the order further filled.
        const fill = createLiveFillBook(marks).apply(event({ filledQty: "0.7", fee: "0.14", at: 2 }));

        expect(fill.kind).toBe("fill");
        if (fill.kind !== "fill") return;
        expect(fill.fill.qty.toString()).toBe("0.3");
        expect(fill.fill.fee?.toString()).toBe("0.06");
    });

    it("keeps a fill nobody drained across a reload, until it is settled (BUG-0885)", () => {
        const marks = memoryMarks();
        createLiveFillBook(marks).apply(event({ fee: "0.08", account: "acc-1" }));

        const second = createLiveFillBook(marks);
        expect(second.drain("g-1", "acc-2")).toEqual([]);
        const [fill] = second.drain("g-1", "acc-1");
        expect([fill.qty.toString(), fill.price.toString(), fill.fee?.toString()]).toEqual(["0.4", "40000", "0.08"]);
        expect(second.drain("g-1", "acc-1")).toEqual([]);

        // Drained is not journalled: a reload hands it out again.
        const third = createLiveFillBook(marks);
        const [again] = third.drain("g-1", "acc-1");
        expect(again.cumulative?.toString()).toBe("0.4");
        third.settle(again);

        expect(createLiveFillBook(marks).drain("g-1", "acc-1")).toEqual([]);
    });

    it("settles one part of an order and keeps the other (BUG-0885)", () => {
        const marks = memoryMarks();
        const book = createLiveFillBook(marks);
        book.apply(event({ filledQty: "0.4" }));
        book.apply(event({ filledQty: "0.7", at: 2 }));

        book.settle(book.drain("g-1")[0]);

        expect(createLiveFillBook(marks).drain("g-1").map((f) => f.qty.toString())).toEqual(["0.3"]);
    });

    it("settles a fill by what it is, not by which object it is (BUG-0885)", () => {
        const marks = memoryMarks();
        const book = createLiveFillBook(marks);
        book.apply(event());

        book.settle({ ...book.drain("g-1")[0] });

        expect(createLiveFillBook(marks).drain("g-1")).toEqual([]);
    });

    it("remembers across a reload that the runtime already had the fill (BUG-0885)", () => {
        const marks = memoryMarks();
        const book = createLiveFillBook(marks);
        book.apply(event());
        const [fill] = book.drain("g-1");
        expect(fill.delivered).toBeUndefined();

        book.markDelivered(fill);

        expect(createLiveFillBook(marks).drain("g-1")[0].delivered).toBe(true);
    });

    it("says whether a fill is still waiting (BUG-0885)", () => {
        const marks = memoryMarks();
        const book = createLiveFillBook(marks);
        expect(book.hasQueued("g-1")).toBe(false);
        book.apply(event({ account: "acc-1" }));
        const reloaded = createLiveFillBook(marks);
        expect(reloaded.hasQueued("g-1")).toBe(true);
        expect(reloaded.hasQueued("g-1", "acc-1")).toBe(true);
        // Nothing a drain would hand out: another grid's, or another account's.
        expect(reloaded.hasQueued("g-2")).toBe(false);
        expect(reloaded.hasQueued("g-1", "acc-2")).toBe(false);
        reloaded.drain("g-1");
        expect(reloaded.hasQueued("g-1")).toBe(false);
    });

    it("names a fill as queued until it is settled, drained or not (BUG-0887)", () => {
        const marks = memoryMarks();
        const book = createLiveFillBook(marks);
        expect(book.queued("g-1")).toHaveLength(0);

        book.apply(event());
        const [fill] = book.drain("g-1");
        // Drained, not yet journalled: still the grid's.
        expect(book.queued("g-1")).toHaveLength(1);
        expect(book.queued("g-2")).toHaveLength(0);
        book.settle(fill);
        expect(book.queued("g-1")).toHaveLength(0);
    });

    it("never guesses a stored fill it cannot read (BUG-0885)", () => {
        const marks = memoryMarks();
        createLiveFillBook(marks).apply(event());
        const all = JSON.parse(JSON.stringify(marks.read()));
        const mark = Object.values(all)[0] as { queued: Array<Record<string, unknown>> };
        mark.queued = [
            { ...mark.queued[0], side: "HOLD" },
            { ...mark.queued[0], fee: "NaN" },
            { ...mark.queued[0], at: 9 },
        ];
        marks.write(all);

        expect(createLiveFillBook(marks).drain("g-1").map((f) => f.at)).toEqual([9]);
    });

    it.each([
        ["every fill, for a grid that was bound", "acc-0", ["acc-0", "acc-0", "acc-0"]],
        ["only another account's, for a grid never bound", undefined, ["acc-0"]],
        ["nothing, for a grid bound to the same account again", "acc-1", []],
    ])("names what a rebinding has to journal elsewhere: %s (BUG-0888)", (_name, previous, owners) => {
        const marks = memoryMarks();
        const book = createLiveFillBook(marks);
        book.apply(event({ orderId: "o-1", account: "acc-0", at: 1 }));
        book.apply(event({ orderId: "o-2", account: "acc-1", at: 2 }));
        book.apply(event({ orderId: "o-3", account: undefined, at: 3 }));

        expect(book.takeRebound("g-1", previous, "acc-1").map((entry) => entry.account)).toEqual(owners);
        // A read: each stays queued, here and on the device, until it is settled.
        expect(book.takeRebound("g-1", previous, "acc-1")).toHaveLength(owners.length);
        expect(createLiveFillBook(marks).drain("g-1")).toHaveLength(3);
        expect(book.drain("g-1")).toHaveLength(3);
    });

    it("hands a settled fill out no more (BUG-0888)", () => {
        const book = createLiveFillBook();
        book.apply(event({ orderId: "o-1", account: "acc-0", at: 1 }));
        book.apply(event({ orderId: "o-2", account: "acc-0", at: 2 }));

        book.settle(book.takeRebound("g-1", "acc-0", "acc-1")[0].fill);

        expect(book.drain("g-1").map((fill) => fill.orderId)).toEqual(["o-2"]);
    });

    it("never evicts the mark of an order with a fill still queued (BUG-0885)", () => {
        // Copied on read only: a copy on each of the 4000 writes times the test out.
        let stored: Record<string, unknown> = {};
        const marks = {
            read: () => JSON.parse(JSON.stringify(stored)) as Record<string, unknown>,
            write: (all: Record<string, unknown>) => {
                stored = all;
            },
        };
        const book = createLiveFillBook(marks);
        book.apply(event({ orderId: "kept", clientId: "grid:g-keep:s0:open" }));
        for (let i = 0; i < 2001; i++) {
            book.apply(event({ orderId: `o-${i}` }));
            book.settle(book.drain("g-1")[0]);
        }

        const reloaded = createLiveFillBook(marks);
        expect(reloaded.drain("g-keep")).toHaveLength(1);
        expect(reloaded.booked("o-0").toString()).toBe("0");
    });

    it("prices a later part of an order at its own price, not the order's average (N8)", () => {
        const book = createLiveFillBook();
        book.apply(event({ filledQty: "0.004", avgPrice: "39000" }));

        const second = book.apply(event({ filledQty: "0.01", avgPrice: "38940", at: 2 }));

        if (second.kind !== "fill") throw new Error(second.kind);
        // (0.01 × 38940 − 0.004 × 39000) / 0.006
        expect(second.fill.price.toString()).toBe("38900");
    });

    it("gives a fill after one without a fee only its share of the order's fee (N9)", () => {
        const book = createLiveFillBook();
        book.apply(event({ filledQty: "0.004" }));

        const second = book.apply(event({ filledQty: "0.01", fee: "0.2", at: 2 }));

        if (second.kind !== "fill") throw new Error(second.kind);
        // The first fill's fee was estimated when it was booked: counting the
        // whole 0.2 now would charge it twice.
        expect(second.fill.fee?.toString()).toBe("0.12");

        // From here on the venue's own cumulative is the reference.
        const third = book.apply(event({ filledQty: "0.02", fee: "0.4", at: 3 }));
        if (third.kind !== "fill") throw new Error(third.kind);
        expect(third.fill.fee?.toString()).toBe("0.2");
    });

    it("reads a fee the venue states as a deduction as the cost it is (N9)", () => {
        const fill = createLiveFillBook().apply(event({ fee: "-0.08" }));

        if (fill.kind !== "fill") throw new Error(fill.kind);
        expect(fill.fill.fee?.toString()).toBe("0.08");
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
