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

/*
 * FEAT-0967 — the shadow observer sees every verdict and decides none.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Decimal } from "decimal.js";
import {
    orderGate,
    registerAccountSyncObserver,
    registerActualPositionMode,
    type OrderIntent,
} from "./orderGate";

// BUG-1005: the fixtures close a HEDGE position; the gate checks that claim.
beforeEach(() => registerActualPositionMode(() => "HEDGE"));
afterEach(() => registerActualPositionMode(null));

function reduceIntent(): OrderIntent {
    return {
        kind: "reduce",
        endpoint: "/api/orders",
        payload: {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "MARKET",
            qty: "0.5",
            reduceOnly: false,
            tradeSide: "CLOSE",
            positionId: "pos-1",
            positionMode: "HEDGE",
        },
        displayed: {
            provider: "bitunix",
            accountFingerprint: "abc123",
            symbol: "BTCUSDT",
            side: "BUY",
            positionAmount: new Decimal("0.5"),
            fullClose: true,
            positionId: "pos-1",
        },
    };
}

afterEach(() => {
    registerAccountSyncObserver(null);
    vi.unstubAllGlobals();
});

describe("orderGate — account-sync shadow observer", () => {
    it("hands the observer the verdict verify reached", () => {
        const seen = vi.fn();
        registerAccountSyncObserver(seen);
        const expected = orderGate.verify(reduceIntent());
        expect(expected.approved).toBe(true);

        const verdict = orderGate.verifyOrThrow(reduceIntent());

        expect(seen).toHaveBeenCalledTimes(1);
        expect(seen.mock.calls[0]?.[1]).toEqual(expected);
        expect(verdict).toEqual(expected);
    });

    it("a throwing observer changes no verdict and its error is surfaced, not swallowed", () => {
        const deferred: Array<() => void> = [];
        vi.stubGlobal("queueMicrotask", (fn: () => void) => deferred.push(fn));
        const expected = orderGate.verify(reduceIntent());
        registerAccountSyncObserver(() => {
            throw new Error("observer bug");
        });

        expect(expected.approved).toBe(true);

        // A close goes through although the observer broke.
        expect(orderGate.verifyOrThrow(reduceIntent())).toEqual(expected);
        expect(deferred).toHaveLength(1);
        expect(() => deferred[0]!()).toThrow("observer bug");
    });
});
