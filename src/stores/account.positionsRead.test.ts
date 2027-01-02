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

import { describe, it, expect, beforeEach } from "vitest";
import { accountState } from "./account.svelte";

// Bitget's REST answer names no positionId; its WS push carries the pair-and-side key (BUG-1108).
const restRows = (size: string) => [
    { symbol: "BTCUSDT", side: "LONG", size, entryPrice: "100", liquidationPrice: "50" },
];
const push = (qty: string) => ({
    positionId: "BTCUSDT-long",
    symbol: "BTCUSDT",
    side: "long",
    qty,
});
const rows = () => accountState.positions.map((p) => [p.symbol, p.size.toString()]);

describe("hydratePositions with pushes that arrived during the read", () => {
    beforeEach(() => accountState.reset());

    it("applies a push to the row it belongs to, though the read names no id", () => {
        const read = accountState.beginPositionsRead();
        accountState.updatePositionFromWs(push("3"));
        accountState.hydratePositions(restRows("2"), "live", read);
        accountState.endPositionsRead(read);

        expect(rows()).toEqual([["BTCUSDT", "3"]]);
        // Only the read knows this figure.
        expect(accountState.positions[0].liquidationPrice.toString()).toBe("50");
    });

    it("keeps the side of a row when the push sends an empty one", () => {
    const read = accountState.beginPositionsRead();
    accountState.hydratePositions(restRows("2"), "live");
    accountState.updatePositionFromWs({ ...push("3"), side: "" });
    accountState.hydratePositions(restRows("2"), "live", read);

    expect(accountState.positions.map((p) => p.side)).toEqual(["long"]);
  });

  it("removes the row a close push belongs to", () => {
        const read = accountState.beginPositionsRead();
        accountState.updatePositionFromWs(push("0"));
        accountState.hydratePositions(restRows("2"), "live", read);

        expect(rows()).toEqual([]);
    });

    it("forgets a read that ended", () => {
        const read = accountState.beginPositionsRead();
        accountState.endPositionsRead(read);
        accountState.updatePositionFromWs(push("3"));

        expect(read.pushes).toEqual([]);
    });
});
