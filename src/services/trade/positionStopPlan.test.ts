/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/** BUG-1039 — which stop on a live grid's position protects, and which does not. */

import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";
import { judgeStop, namesStop, openPositionSize, readPositionStopPlan } from "./positionStopPlan";
import { TPSL_MODIFY_REFUSALS } from "./tpSlRestingPlan";

const D = (value: string) => new Decimal(value);
/** A pending row with the fields `docs/bitunix-api/06_tp_sl.md` documents. */
const row = (over: Record<string, unknown> = {}) => ({
    id: "1",
    positionId: "p-1",
    symbol: "SOLUSDT",
    slPrice: "61.23",
    slStopType: "MARK_PRICE",
    ...over,
});
const read = (...rows: unknown[]) => readPositionStopPlan({ rows }, "p-1");

describe("readPositionStopPlan", () => {
    it("reads both legs of the plan that covers the whole position", () => {
        const plan = read(row({ tpPrice: "60.65", tpStopType: "LAST_PRICE" }));

        expect(plan.stop).toEqual({ price: D("61.23"), stopType: "MARK_PRICE" });
        expect(plan.takeProfit).toEqual({ price: D("60.65"), stopType: "LAST_PRICE" });
    });

    it("does not take a stop with a quantity for the position's", () => {
        const plan = read(row({ slQty: "0.1" }));

        expect(plan.stop).toBeUndefined();
        expect(plan.partialStops).toEqual([D("61.23")]);
    });

    it("reads a quantity of zero as none named", () => {
        expect(read(row({ slQty: "0" })).stop).toEqual({ price: D("61.23"), stopType: "MARK_PRICE" });
    });

    it("reads the plan Bitunix's own window sets, with a quantity on both levels (BUG-1040)", () => {
        const both = { tpQty: "0.27", slQty: "0.27" };
        const target = { slPrice: null, tpPrice: "62.6", tpStopType: "MARK_PRICE", ...both };

        expect(read(row(both)).stop?.price).toEqual(D("61.23"));
        expect(read(row(target))).toMatchObject({ takeProfit: { price: D("62.6") }, partialStops: [] });
        expect(read(row(target)).stop).toBeUndefined();
    });

    it("needs the position's size where both levels rest at one quantity (BUG-1040)", () => {
        const bracket = row({ tpPrice: "60", tpStopType: "MARK_PRICE", tpQty: "0.27", slQty: "0.27" });
        const at = (size?: string, ...more: unknown[]) =>
            readPositionStopPlan([bracket, ...more], "p-1", size === undefined ? undefined : D(size));

        expect(at("0.27")).toMatchObject({ stop: { price: D("61.23") }, takeProfit: { price: D("60") } });
        // "No position plan" would let the caller replace this row.
        for (const size of [undefined, "0.2", "0.5"]) {
            expect(() => at(size)).toThrow(TPSL_MODIFY_REFUSALS.SCOPE_UNCLEAR);
        }
        // Beside the position plan itself a smaller bracket is a partial one.
        expect(at("0.5", row({ id: "2", slPrice: "62" }))).toEqual({
            stop: { price: D("62"), stopType: "MARK_PRICE" },
            partialStops: [D("61.23")],
        });
    });

    it("reads the size of one open position, and none it cannot read", () => {
        const positions = [
            { positionId: "p-1", size: "-0.27" },
            { positionId: "p-2", size: "x" },
            { positionId: "p-3", size: "0" },
        ];
        expect(openPositionSize(positions, "p-1")).toEqual(D("0.27"));
        for (const id of ["p-2", "p-3", "p-4"]) expect(openPositionSize(positions, id)).toBeUndefined();
    });

    it("leaves other positions out", () => {
        expect(read(row({ positionId: "p-2" }))).toEqual({ partialStops: [] });
    });

    it.each([
        ["two plans for the whole position", [row(), row({ id: "2", slPrice: "62" })], "PLAN_AMBIGUOUS"],
        ["a stop that names no position", [row({ positionId: undefined })], "PLAN_AMBIGUOUS"],
        ["a quantity that is no number", [row({ slQty: "x" })], "LEG_UNREADABLE"],
        ["a level whose price is no number", [row({ slPrice: "x" })], "SCOPE_UNCLEAR"],
        ["a trigger type it does not know", [row({ slStopType: "INDEX" })], "LEG_UNREADABLE"],
        ["a take-profit it could not repeat", [row({ tpPrice: "60", tpStopType: "MARK_PRICE", tpOrderType: "LIMIT" })], "LEG_UNREADABLE"],
        ["a take-profit without its trigger type", [row({ tpPrice: "60" })], "LEG_UNREADABLE"],
    ] as const)("refuses %s", (_name, rows, reason) => {
        expect(() => read(...rows)).toThrow(TPSL_MODIFY_REFUSALS[reason]);
    });

    it("refuses an answer without a list instead of reading it as no plan", () => {
        expect(() => readPositionStopPlan({ total: 1 }, "p-1")).toThrow(TPSL_MODIFY_REFUSALS.READ_FAILED);
        expect(() => readPositionStopPlan(null, "p-1")).toThrow(TPSL_MODIFY_REFUSALS.READ_FAILED);
    });

    it("says whether any stop is named, also in a plan it refuses", () => {
        expect(namesStop([row({ slStopType: "INDEX" })], "p-1")).toBe(true);
        expect(namesStop([row({ slPrice: undefined, tpPrice: "60" })], "p-1")).toBe(false);
        expect(namesStop([row({ positionId: "p-2" })], "p-1")).toBe(false);
    });
});

describe("judgeStop", () => {
    // Short at about 61: the grid's stop above, the trader's moved down towards the price.
    const short = { side: "short" as const, want: D("65.70"), mark: D("61") };
    const long = { side: "long" as const, want: D("55"), mark: D("61") };
    const stop = (price: string, stopType?: "MARK_PRICE" | "LAST_PRICE") => ({
        stop: { price: D(price), ...(stopType ? { stopType } : {}) },
        partialStops: [],
    });

    it.each([
        ["a short's closer stop", short, stop("61.23", "MARK_PRICE"), "kept"],
        ["a long's closer stop", long, stop("60", "MARK_PRICE"), "kept"],
        ["the grid's own stop", short, stop("65.7", "MARK_PRICE"), "own"],
        ["a closer stop on the last price", short, stop("61.23", "LAST_PRICE"), "kept-last"],
        ["a stop at the grid's price on the last price", short, stop("65.7", "LAST_PRICE"), "kept-last"],
        ["a closer stop that names no trigger", short, stop("61.23"), "kept-last"],
        ["a short's stop further away", short, stop("66", "MARK_PRICE"), "insufficient"],
        ["a long's stop further away", long, stop("54", "MARK_PRICE"), "insufficient"],
        ["a short's stop the mark has passed", short, stop("60.5", "MARK_PRICE"), "passed"],
        ["a long's stop the mark has passed", long, stop("61", "MARK_PRICE"), "passed"],
        ["no stop", short, { partialStops: [] }, "insufficient"],
        ["only a partial stop", short, { partialStops: [D("61.23")] }, "insufficient"],
        ["a partial stop at the grid's price", short, { partialStops: [D("65.7")] }, "insufficient"],
    ] as const)("judges %s", (_name, ask, plan, verdict) => {
        expect(judgeStop({ ...plan, partialStops: [...plan.partialStops] }, ask)).toBe(verdict);
    });

    it("does not guess about a closer stop without a mark price", () => {
        expect(judgeStop(stop("61.23", "MARK_PRICE"), { ...short, mark: null })).toBe("unjudged");
    });

    it("moves the grid's own stop with the grid, also away from the price", () => {
        expect(judgeStop(stop("64", "MARK_PRICE"), { ...short, own: D("64") })).toBe("insufficient");
    });

    it("recognises the stop it sent even if the venue reports a quantity for it", () => {
        expect(judgeStop({ partialStops: [D("65.7")] }, { ...short, own: D("65.7") })).toBe("own");
    });
});
