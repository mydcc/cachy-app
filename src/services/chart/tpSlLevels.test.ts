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

/** BUG-1058 / BUG-1059 — whose level it is, what it closes, which fires first. */

import { describe, it, expect } from "vitest";
import { Decimal } from "decimal.js";
import { firstToFire, levelQuantity, ownerOf, type TriggerType } from "./tpSlLevels";
import type { TpSlOrder } from "../trade/tradeParams";

const plan = (id: string, over: Partial<TpSlOrder> = {}): TpSlOrder => ({
    orderId: id,
    symbol: "BTCUSDT",
    planType: "LOSS",
    triggerPrice: "90",
    status: "NEW",
    workingType: "MARK_PRICE",
    ...over,
});

const long = { positionId: "l", side: "long" as const };
const short = { positionId: "s", side: "short" as const };

describe("ownerOf", () => {
    it("gives a level to the position it names, on either side", () => {
        expect(ownerOf(plan("a", { positionId: "s" }), [long, short])).toBe(short);
    });

    it("gives it to none when that position is not there, or it names none and there are two", () => {
        expect(ownerOf(plan("a", { positionId: "gone" }), [long])).toBeUndefined();
        expect(ownerOf(plan("a"), [long, short])).toBeUndefined();
    });

    it("takes the only position where one of the two names no id", () => {
        expect(ownerOf(plan("a"), [long])).toBe(long);
        const unnamed = { side: "long" as const };
        expect(ownerOf(plan("a", { positionId: "x" }), [unnamed])).toBe(unnamed);
    });

    it("never gives a level of one side to a position of the other", () => {
        expect(ownerOf(plan("a", { side: "SELL" }), [long])).toBeUndefined();
    });
});

describe("levelQuantity", () => {
    const size = new Decimal(2);
    const amount = (order: TpSlOrder, orders: TpSlOrder[] = [order]) =>
        levelQuantity(order, orders, size)?.toString() ?? null;

    it("is the level's own amount, never more than the position", () => {
        expect(amount(plan("a", { qty: "0.5" }))).toBe("0.5");
        expect(amount(plan("a", { qty: "7" }))).toBe("2");
    });

    it.each([undefined, "", "0", "x"])("is the whole position for a quantity of %j", (qty) => {
        expect(amount(plan("a", { qty }))).toBe("2");
    });

    it("is unknown where only the other level of the same row names one", () => {
        const stop = plan("1-sl", { sourceOrderId: "1" });
        const target = plan("1-tp", { sourceOrderId: "1", planType: "PROFIT", triggerPrice: "120", qty: "1" });

        expect(amount(stop, [stop, target])).toBeNull();
        expect(amount(target, [stop, target])).toBe("1");
        expect(amount(stop, [stop, { ...target, sourceOrderId: "2" }])).toBe("2");
    });
});

describe("firstToFire", () => {
    const first = (
        levels: TpSlOrder[],
        kind: "stopLoss" | "takeProfit",
        side: "long" | "short",
        prices: Partial<Record<TriggerType, number>> = { MARK_PRICE: 100 },
    ) =>
        firstToFire(levels, kind, side, (type) =>
            prices[type] === undefined ? null : new Decimal(prices[type]),
        )?.orderId ?? null;
    const at = (id: string, triggerPrice: string, workingType = "MARK_PRICE") =>
        plan(id, { triggerPrice, workingType });

    it.each([
        ["stopLoss", "long", "60", "90", "b"],
        ["stopLoss", "short", "110", "140", "a"],
        ["takeProfit", "long", "120", "140", "a"],
        ["takeProfit", "short", "60", "90", "b"],
    ] as const)("names the %s of a %s nearest to the price", (kind, side, a, b, expected) => {
        expect(first([at("a", a), at("b", b)], kind, side)).toBe(expected);
    });

    it("puts a level the price is already past before any other", () => {
        expect(first([at("a", "99"), at("b", "105")], "stopLoss", "long")).toBe("b");
    });

    it("measures each level against the price of its own trigger type", () => {
        const levels = [at("mark", "90"), at("last", "92", "LAST_PRICE")];

        expect(first(levels, "stopLoss", "long", { MARK_PRICE: 91, LAST_PRICE: 100 })).toBe("mark");
    });

    it("claims nothing where a price or a trigger type is unknown", () => {
        const levels = [at("a", "90"), at("b", "92", "LAST_PRICE")];
        expect(first(levels, "stopLoss", "long")).toBeNull();
        expect(first([at("a", "90"), plan("c", { workingType: undefined })], "stopLoss", "long")).toBeNull();
    });

    it("names a lone level without any price", () => {
        expect(first([at("a", "90")], "stopLoss", "long", {})).toBe("a");
    });
});
