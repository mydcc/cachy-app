/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/** BUG-1040 — what a TP/SL row covers. The rows are the ones a live account listed. */

import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";
import { dependsOnPositionSize, tpSlRowScope } from "./tpSlRowScope";

const P = "62.6";
describe("tpSlRowScope", () => {
    it.each([
        ["neither level names a quantity", { price: P }, { price: "60" }, "position"],
        ["a zero quantity names none", { price: P, qty: "0" }, {}, "position"],
        ["a quantity for a stop that is not set", { price: P, qty: "0.27" }, { qty: "0.27" }, "position"],
        ["a quantity for a target that is not set", { price: "0", qty: "0.27" }, { price: "60", qty: "0.27" }, "position"],
        ["a target with its own quantity", { price: P, qty: "0.13" }, {}, "partial"],
        ["a stop over the full size, as an entry attaches it", {}, { price: "60", qty: "0.27" }, "partial"],
        ["both levels, one without a quantity", { price: P, qty: "0.27" }, { price: "60" }, "partial"],
        ["both levels at different quantities", { price: P, qty: "0.13" }, { price: "60", qty: "0.27" }, "partial"],
        ["a quantity that is no number", { price: P, qty: "x" }, {}, "unclear"],
        ["a quantity below zero", { price: P }, { qty: "-1" }, "unclear"],
        ["a quantity without end", { price: P, qty: "Infinity" }, {}, "unclear"],
        ["a price that is no number, beside a quantity", { price: "x", qty: "0.27" }, {}, "unclear"],
        ["a stop price that is no number, beside a quantity", {}, { price: "x", qty: "0.27" }, "unclear"],
    ] as const)("%s", (_name, tp, sl, scope) => {
        expect(tpSlRowScope(tp, sl, new Decimal("0.27"))).toBe(scope);
        expect(tpSlRowScope(tp, sl)).toBe(scope);
        expect(dependsOnPositionSize(tp, sl)).toBe(false);
    });

    it.each([
        ["0.27", "position"],
        ["0.5", "partial"],
        ["0.2", "unclear"],
        [undefined, "unclear"],
    ] as const)("two levels at 0.27 in a position of %s", (size, scope) => {
        const [tp, sl] = [{ price: P, qty: "0.27" }, { price: "60", qty: "0.270" }];
        expect(dependsOnPositionSize(tp, sl)).toBe(true);
        expect(tpSlRowScope(tp, sl, size === undefined ? undefined : new Decimal(size))).toBe(scope);
    });
});
