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

/**
 * BUG-1037 — a push of the position channel names only part of a position. What
 * it leaves out is unknown: it must neither overwrite what the OMS knows nor be
 * borrowed from another position.
 */

import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("./logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { mapToOMSPositionPush } from "./mappers";
import { omsService, subscribePositionPushes } from "./omsService";
import type { OMSPositionPushOutcome } from "./omsTypes";

const outcomes: OMSPositionPushOutcome[] = [];
let unsubscribe: () => void = () => undefined;

/** The fields the channel documents (docs/bitunix-api/08_websocket.md); no entry price. */
const push = (over: Record<string, unknown> = {}) =>
    omsService.applyPositionPush(
        mapToOMSPositionPush({
            event: "UPDATE",
            positionId: "p-1",
            symbol: "SOLUSDT",
            side: "SHORT",
            qty: "10",
            leverage: "5",
            marginMode: "ISOLATION",
            positionMode: "HEDGE",
            unrealizedPNL: "-1",
            ...over,
        }),
    );

const read = (over: Record<string, unknown> = {}) =>
    omsService.updatePosition({
        symbol: "SOLUSDT",
        side: "short",
        amount: new Decimal(10),
        entryPrice: new Decimal("60.85"),
        unrealizedPnl: new Decimal(0),
        leverage: new Decimal(5),
        marginMode: "isolated",
        liquidationPrice: new Decimal(70),
        markPrice: new Decimal(61),
        positionId: "p-1",
        positionMode: "hedge",
        lastUpdated: 1,
        ...over,
    });

const only = () => {
    const positions = omsService.getPositions();
    expect(positions).toHaveLength(1);
    return positions[0];
};

beforeEach(() => {
    omsService.reset();
    outcomes.length = 0;
    unsubscribe = subscribePositionPushes((outcome) => outcomes.push(outcome));
});
afterEach(() => unsubscribe());

describe("BUG-1037 — a push for the position the OMS holds", () => {
    it("keeps entry, liquidation and mark price it does not name, and asks for nothing", () => {
        read();
        push();

        expect(only()).toMatchObject({
            entryPrice: new Decimal("60.85"),
            liquidationPrice: new Decimal(70),
            markPrice: new Decimal(61),
            unrealizedPnl: new Decimal(-1),
        });
        expect(outcomes).toEqual([{ symbol: "SOLUSDT", changed: false, needsRead: false }]);
    });

    it("neither deletes nor turns it without quantity and side, and does not call its size fresh", () => {
        read();
        push({ qty: undefined, side: undefined });

        expect(only()).toMatchObject({ side: "short", amount: new Decimal(10), lastUpdated: 1 });
    });

    it("reads an unreadable quantity as unknown, not as closed", () => {
        read();
        for (const qty of ["", "abc", null]) push({ qty });

        expect(only().amount.toString()).toBe("10");
    });

    it("asks for the new average entry once it grew, not when it shrank", () => {
        read();
        push({ qty: "15" });
        push({ qty: "5" });

        expect(outcomes.map((o) => [o.changed, o.needsRead])).toEqual([
            [true, true],
            [true, false],
        ]);
    });

    it("keeps a push without an id only at the same side and size", () => {
        read();
        push({ positionId: undefined });
        expect(only()).toMatchObject({ positionId: "p-1", entryPrice: new Decimal("60.85") });
        expect(outcomes.at(-1)).toMatchObject({ needsRead: false });

        push({ positionId: undefined, qty: "12" });
        // It may be another position: nothing is guessed, and no close may trust the held size.
        expect(only()).toMatchObject({ positionId: "p-1", amount: new Decimal(10), lastUpdated: 0 });
        expect(outcomes.at(-1)).toMatchObject({ needsRead: true });
    });
});

describe("BUG-1037 — a push that names no symbol", () => {
    it("finds its position by the id, and touches none when it cannot", () => {
        read();
        push({ symbol: undefined, qty: "5" });
        expect(only()).toMatchObject({ symbol: "SOLUSDT", amount: new Decimal(5) });

        const before = only();
        push({ symbol: undefined, positionId: undefined });
        expect(only()).toEqual(before);
        expect(outcomes.at(-1)).toMatchObject({ changed: false, needsRead: true });
    });
});

describe("BUG-1037 — a push for another position", () => {
    it("never takes over the entry price of the one before", () => {
        read();
        push({ positionId: "p-2" });

        expect(only()).toMatchObject({ positionId: "p-2", entryPrice: new Decimal(0) });
        expect(only().liquidationPrice).toBeUndefined();
        expect(outcomes.at(-1)).toMatchObject({ changed: true, needsRead: true });
    });

    it("takes nothing over when the same id turned to the other side", () => {
        read();
        push({ side: "LONG" });

        expect(only()).toMatchObject({ side: "long", entryPrice: new Decimal(0) });
        expect(outcomes.at(-1)).toMatchObject({ needsRead: true });
    });

    it("takes nothing over after an account switch cleared the OMS", () => {
        read();
        omsService.reset();
        push();

        expect(only().entryPrice.isZero()).toBe(true);
        expect(outcomes.at(-1)).toMatchObject({ needsRead: true });
    });

    it("asks for the entry price of one it has never seen", () => {
        push({ event: "OPEN" });

        expect(only()).toMatchObject({ positionId: "p-1", side: "short", positionMode: "hedge" });
        expect(outcomes).toEqual([{ symbol: "SOLUSDT", changed: true, needsRead: true }]);
    });

    it("stores no position it cannot place, and asks for it", () => {
        push({ side: undefined });
        push({ qty: undefined });

        expect(omsService.getPositions()).toEqual([]);
        expect(outcomes.every((o) => o.needsRead)).toBe(true);
    });
});

describe("BUG-1037 — a close", () => {
    it.each([
        ["quantity 0", { qty: "0" }, false],
        ["the CLOSE event", { event: "CLOSE" }, false],
        ["the CLOSE event without quantity and side", { event: "CLOSE", qty: undefined, side: undefined }, false],
        // Without an id it may have been another one: a read settles it.
        ["quantity 0 without an id", { qty: "0", positionId: undefined }, true],
    ])("removes the position on %s", (_name, over, needsRead) => {
        read();
        push(over);

        expect(omsService.getPositions()).toEqual([]);
        expect(outcomes.at(-1)).toMatchObject({ changed: true, needsRead });
    });

    it("keeps a position held without an id when another id closes, but trusts its size no longer", () => {
        read({ positionId: undefined });
        push({ event: "CLOSE", positionId: "p-0" });

        expect(only()).toMatchObject({ amount: new Decimal(10), lastUpdated: 0 });
        expect(outcomes.at(-1)).toMatchObject({ changed: false, needsRead: true });
    });

    it("leaves a new position alone when the one before it reports its close late", () => {
        read({ positionId: "p-2" });
        push({ event: "CLOSE" });

        expect(only().positionId).toBe("p-2");
        expect(outcomes.at(-1)).toMatchObject({ changed: false, needsRead: true });
    });
});

describe("BUG-1017 — the symbols that held a position", () => {
    const closed = { amount: new Decimal(0) };

    it("keeps a closed symbol, once, until the reset", () => {
        read();
        read(closed);
        expect(omsService.getPositions()).toHaveLength(0);
        expect(omsService.getSessionPositionSymbols()).toEqual(["SOLUSDT"]);

        omsService.reset();
        expect(omsService.getSessionPositionSymbols()).toEqual([]);
    });

    it("records a symbol a push opens", () => {
        push();
        expect(omsService.getSessionPositionSymbols()).toEqual(["SOLUSDT"]);
    });

    it("records a symbol first heard of by its close", () => {
        push({ event: "CLOSE", qty: "0" });
        expect(omsService.getSessionPositionSymbols()).toEqual(["SOLUSDT"]);
    });
});
