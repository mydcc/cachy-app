// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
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
 * BUG-0864 — a limit order that rests in the book adds liquidity. It is
 * charged the maker fee and trades at its own price. A limit that was
 * marketable when it was placed takes liquidity: taker fee, market price.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: true }));

import { paperExchange, setPaperPriceFeed } from "./paperExchange";
import { paperState } from "../stores/paperTrading.svelte";

let feed: Record<string, Decimal | null> = {};

beforeEach(() => {
    localStorage.clear();
    paperState.reloadFromStorage();
    paperState.setConfig("failureMode", "none");
    paperState.setConfig("slippageBps", "0");
    paperState.setConfig("takerFeeBps", "6");
    paperState.setConfig("makerFeeBps", "2");
    paperState.setConfig("startingBalance", "100000");
    paperState.resetBook();
    feed = { BTCUSDT: new Decimal(50000) };
    setPaperPriceFeed((symbol) => feed[symbol] ?? null);
});

function placeLimit(fields: Record<string, unknown>) {
    return paperExchange.handle("/api/orders", {
        type: "place-order",
        symbol: "BTCUSDT",
        orderType: "LIMIT",
        qty: "1",
        leverage: "10",
        ...fields,
    });
}

const lastFill = () => paperState.fills[paperState.fills.length - 1];

describe("BUG-0864 — resting limit fills pay the maker fee", () => {
    it("charges the maker fee and the limit price on a buy that rested below the market", async () => {
        await placeLimit({ side: "BUY", price: "45000" });

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(44000));

        const fill = lastFill();
        expect(fill.price).toBe("45000");
        // 45 000 × 2 bps = 9, not 45 000 × 6 bps = 27
        expect(fill.fee).toBe("9");
        expect(paperState.positions[0].entryPrice).toBe("45000");
    });

    it("charges the maker fee on a sell that rested above the market", async () => {
        await placeLimit({ side: "SELL", price: "55000" });

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(55500));

        const fill = lastFill();
        expect(fill.price).toBe("55000");
        expect(fill.fee).toBe("11");
    });

    it("charges the maker fee on a resting reduce-only close", async () => {
        await paperExchange.handle("/api/orders", {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "MARKET",
            qty: "1",
            leverage: "10",
        });
        await placeLimit({ side: "BUY", price: "52000", reduceOnly: true, tradeSide: "CLOSE" });

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(52500));

        const fill = lastFill();
        expect(fill.tradeSide).toBe("CLOSE");
        expect(fill.price).toBe("52000");
        expect(fill.fee).toBe("10.4");
    });

    it("keeps the taker fee for a limit that was marketable when it was placed", async () => {
        // A buy limit above the market crosses at once: it takes liquidity.
        await placeLimit({ side: "BUY", price: "55000" });

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(50000));

        const fill = lastFill();
        expect(fill.price).toBe("50000");
        expect(fill.fee).toBe("30");
    });

    it("keeps the taker fee when no price was known at placement", async () => {
        feed = {};
        await placeLimit({ side: "BUY", price: "45000" });

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(45000));

        expect(lastFill().fee).toBe("27");
    });

    it("keeps the taker fee on a limit that waits for a trigger price", async () => {
        // A stop-limit executes at a venue as a market order once triggered,
        // so it adds no liquidity however its limit sits to the market.
        await placeLimit({ side: "BUY", price: "45000", triggerPrice: "46000" });

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal("46000"));
        paperExchange.settleRestingOrders("BTCUSDT", new Decimal("45000"));

        const fill = lastFill();
        expect(fill.price).toBe("45000");
        expect(fill.fee).toBe("27");
        expect(paperState.orders).toHaveLength(0);
    });

    it("remembers that an order rests as maker across a reload", async () => {
        await placeLimit({ side: "BUY", price: "45000" });

        paperState.reloadFromStorage();
        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(45000));

        expect(lastFill().fee).toBe("9");
    });
});
