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
 * FEAT-0904 — the venue's funding must survive REST hydration as its own
 * figure. `realizedPnl` excludes it (docs/bitunix-api/05_position.md), so it
 * cannot be recovered from that number later; dropping it at this boundary
 * loses the only copy.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { accountState } from "./account.svelte";
import type { NormalizedPosition } from "../types/exchange";

function venuePosition(over: Partial<NormalizedPosition> = {}): NormalizedPosition {
    return {
        positionId: "p-1",
        symbol: "BTCUSDT",
        side: "LONG",
        size: "0.5",
        entryPrice: "60000",
        marginMode: "ISOLATION",
        ...over,
    };
}

describe("accountState.hydratePositions funding", () => {
    beforeEach(() => {
        accountState.reset();
    });

    it("carries the venue's cumulative funding into the position", () => {
        accountState.hydratePositions([venuePosition({ funding: "-0.25" })], "live");

        expect(accountState.positions[0]?.funding?.toString()).toBe("-0.25");
    });

    it("leaves a missing funding unknown, never zero", () => {
        accountState.hydratePositions([venuePosition()], "live");

        expect(accountState.positions).toHaveLength(1);
        expect(accountState.positions[0]?.funding).toBeUndefined();
    });

    it("takes funding from a position push and keeps it over a push without", () => {
        accountState.hydratePositions([venuePosition({ funding: "-0.25" })], "live");
        const push = { positionId: "p-1", symbol: "BTCUSDT", side: "LONG", qty: "0.5", event: "UPDATE" };

        accountState.updatePositionFromWs({ ...push, funding: "-0.5" });
        expect(accountState.positions[0]?.funding?.toString()).toBe("-0.5");

        accountState.updatePositionFromWs(push);
        expect(accountState.positions[0]?.funding?.toString()).toBe("-0.5");
    });
});
