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
 * BUG-0839 — a resting paper LIMIT entry carrying tpPrice / slPrice must
 * preserve its attached plans through storage reload, attach them onto the
 * opened position when the feed crosses it (with the position's owner), and
 * log unexpected errors inside settleRestingOrders instead of swallowing them.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: true }));

vi.mock("./logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { logger } from "./logger";
import { paperExchange, setPaperPriceFeed } from "./paperExchange";
import { paperState } from "../stores/paperTrading.svelte";
import { CONSTANTS } from "../lib/constants";

const PRICE = new Decimal(50000);
const HASH = "ab".repeat(32);

const BOT_STAMP = {
    origin: "bot",
    botId: "rule-bot-1",
    ruleId: "rule-bot-1",
    strategyHash: HASH,
};

let feed: Record<string, Decimal | null> = {};

beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    paperState.reloadFromStorage();
    paperState.resetBook();
    paperState.setConfig("failureMode", "none");
    paperState.setConfig("slippageBps", "0");
    paperState.setConfig("takerFeeBps", "0");
    paperState.setConfig("startingBalance", "10000");
    paperState.resetBook();
    paperState.setEnabled(true);
    feed = { BTCUSDT: PRICE };
    setPaperPriceFeed((symbol) => feed[symbol] ?? null);
});

async function placeLimitEntry(payload: Record<string, unknown> = {}) {
    return paperExchange.handle("/api/orders", {
        type: "place-order",
        symbol: "BTCUSDT",
        side: "BUY",
        orderType: "LIMIT",
        price: "49000",
        qty: "0.02",
        tradeSide: "OPEN",
        ...payload,
    });
}

describe("BUG-0839 — paper LIMIT entry fills with attached TP/SL plans", () => {
    it("attaches TP and SL plans carrying the bot owner when a bot LIMIT entry fills", async () => {
        await placeLimitEntry({
            ...BOT_STAMP,
            tpPrice: "52000",
            slPrice: "48000",
        });

        expect(paperState.positions).toHaveLength(0);
        expect(paperState.orders).toHaveLength(1);

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(48900));

        expect(paperState.positions).toHaveLength(1);
        const position = paperState.positions[0];
        expect(position.origin).toBe("bot");
        expect(position.botId).toBe("rule-bot-1");
        expect(position.ruleId).toBe("rule-bot-1");
        expect(position.strategyHash).toBe(HASH);

        const plans = paperState.orders.filter((o) => o.planGroupId !== undefined);
        expect(plans).toHaveLength(2);
        const tp = plans.find((o) => o.planType === "TP");
        const sl = plans.find((o) => o.planType === "SL");

        expect(tp).toMatchObject({
            symbol: "BTCUSDT",
            positionId: position.positionId,
            planScope: "position",
            triggerPrice: "52000",
            triggerDirection: "above",
            reduceOnly: true,
            tradeSide: "CLOSE",
            origin: "bot",
            botId: "rule-bot-1",
            ruleId: "rule-bot-1",
            strategyHash: HASH,
        });
        expect(sl).toMatchObject({
            symbol: "BTCUSDT",
            positionId: position.positionId,
            planScope: "position",
            triggerPrice: "48000",
            triggerDirection: "below",
            reduceOnly: true,
            tradeSide: "CLOSE",
            origin: "bot",
            botId: "rule-bot-1",
            ruleId: "rule-bot-1",
            strategyHash: HASH,
        });
    });

    it("attaches TP and SL plans with no bot owner when a manual LIMIT entry fills", async () => {
        await placeLimitEntry({
            origin: "manual",
            tpPrice: "52000",
            slPrice: "48000",
        });

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(48900));

        expect(paperState.positions).toHaveLength(1);
        const position = paperState.positions[0];
        expect(position.origin).toBe("manual");
        expect(position.botId).toBeUndefined();

        const plans = paperState.orders.filter((o) => o.planGroupId !== undefined);
        expect(plans).toHaveLength(2);
        for (const plan of plans) {
            expect(plan.positionId).toBe(position.positionId);
            expect(plan.planScope).toBe("position");
            expect(plan.origin).toBe("manual");
            expect(plan.botId).toBeUndefined();
            expect(plan.ruleId).toBeUndefined();
            expect(plan.strategyHash).toBeUndefined();
        }
    });

    it("preserves attached TP/SL fields across a storage reload and attaches plans on later fill", async () => {
        await placeLimitEntry({
            ...BOT_STAMP,
            tpPrice: "52000",
            tpStopType: "LAST_PRICE",
            tpOrderType: "LIMIT",
            slPrice: "48000",
            slStopType: "MARK_PRICE",
            slOrderType: "MARKET",
        });

        paperState.reloadFromStorage();

        expect(paperState.orders).toHaveLength(1);
        const reloaded = paperState.orders[0];
        expect(reloaded.tpPrice).toBe("52000");
        expect(reloaded.tpStopType).toBe("LAST_PRICE");
        expect(reloaded.tpOrderType).toBe("LIMIT");
        expect(reloaded.slPrice).toBe("48000");
        expect(reloaded.slStopType).toBe("MARK_PRICE");
        expect(reloaded.slOrderType).toBe("MARKET");

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(48900));

        const plans = paperState.orders.filter((o) => o.planGroupId !== undefined);
        expect(plans).toHaveLength(2);
        const tp = plans.find((o) => o.planType === "TP");
        const sl = plans.find((o) => o.planType === "SL");
        expect(tp?.stopType).toBe("LAST_PRICE");
        expect(tp?.orderType).toBe("LIMIT");
        expect(sl?.stopType).toBe("MARK_PRICE");
        expect(sl?.orderType).toBe("MARKET");
    });

    it("logs an opening fill failure in settleRestingOrders while keeping a missing-position close quiet", async () => {
        // 1. A closing resting order against no position stays quiet.
        await placeLimitEntry({
            side: "BUY",
            price: "51000",
            reduceOnly: true,
            tradeSide: "CLOSE",
        });
        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(51000));
        expect(logger.error).not.toHaveBeenCalled();
        expect(paperState.orders).toHaveLength(0);

        // 2. An unexpected throw during an opening fill is logged, not swallowed.
        await placeLimitEntry({ ...BOT_STAMP, price: "49000" });
        const spy = vi
            .spyOn(paperExchange as unknown as { applyOpen: () => never }, "applyOpen")
            .mockImplementationOnce(() => {
                throw new Error("boom during open");
            });
        try {
            paperExchange.settleRestingOrders("BTCUSDT", new Decimal(48900));
        } finally {
            spy.mockRestore();
        }

        expect(logger.error).toHaveBeenCalledTimes(1);
        expect(paperState.positions).toHaveLength(0);
    });

    it("keeps SL direction below on a long gap-fill past slPrice and triggers the stop on the entry quote", async () => {
        await placeLimitEntry({
            ...BOT_STAMP,
            price: "49000",
            slPrice: "48000",
        });

        // Feed gaps straight below the SL price when the limit fills.
        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(47000));
        expect(paperState.positions).toHaveLength(0);
        expect(paperState.orders).toHaveLength(0);
        expect(paperState.fills).toHaveLength(2);
        expect(paperState.fills[0].tradeSide).toBe("OPEN");
        expect(paperState.fills[1].tradeSide).toBe("CLOSE");
        expect(paperState.fills[1].exitBy).toBe("plan");

        // Rebounding on the next tick leaves no unprotected position behind.
        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(48500));
        expect(paperState.positions).toHaveLength(0);
    });

    it("triggers a freshly attached SL when the entry fills at the exact stop quote and rebounds next tick", async () => {
        paperState.setConfig("slippageBps", "10"); // +0.1% puts BUY fill above stop
        await placeLimitEntry({
            ...BOT_STAMP,
            price: "49000",
            slPrice: "48000",
        });

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(48000));
        expect(paperState.positions).toHaveLength(0);
        expect(paperState.orders).toHaveLength(0);
        expect(paperState.fills.map((f) => f.tradeSide)).toEqual(["OPEN", "CLOSE"]);

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(48100));
        expect(paperState.positions).toHaveLength(0);
    });

    it("skips a cancelled stop from an earlier closed position instead of closing a replacement position", async () => {
        feed.BTCUSDT = new Decimal(49000);
        await paperExchange.handle("/api/orders", {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "MARKET",
            qty: "0.02",
            ...BOT_STAMP,
            slPrice: "47500",
        });
        const pos1Id = paperState.positions[0].positionId;

        await placeLimitEntry({
            ...BOT_STAMP,
            price: "46000",
            qty: "0.03",
            slPrice: "44000",
        });

        await paperExchange.handle("/api/tpsl", {
            action: "place",
            params: { symbol: "BTCUSDT", positionId: pos1Id, slPrice: "47000", slQty: "0.02" },
        });

        // Order sequence in book: SL 47500 closes pos-1, limit 46000 opens pos-2,
        // and the cancelled SL 47000 for pos-1 must not touch pos-2.
        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(46000));

        expect(paperState.positions).toHaveLength(1);
        expect(paperState.positions[0].positionId).not.toBe(pos1Id);
        expect(paperState.positions[0].amount).toBe("0.03");
        expect(paperState.orders).toHaveLength(1);
        expect(paperState.orders[0].triggerPrice).toBe("44000");
        expect(paperState.orders[0].positionId).toBe(paperState.positions[0].positionId);
    });

    it("attaches SHORT TP below and SL above when a resting SELL limit fills", async () => {
        await placeLimitEntry({
            ...BOT_STAMP,
            side: "SELL",
            price: "51000",
            tpPrice: "48000",
            slPrice: "52500",
        });

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(51100));

        expect(paperState.positions).toHaveLength(1);
        expect(paperState.positions[0].side).toBe("short");
        const tp = paperState.orders.find((o) => o.planType === "TP");
        const sl = paperState.orders.find((o) => o.planType === "SL");
        expect(tp?.triggerDirection).toBe("below");
        expect(sl?.triggerDirection).toBe("above");
    });

    it("replaces existing position-wide plans on scale-in and preserves the existing position owner", async () => {
        await paperExchange.handle("/api/orders", {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "MARKET",
            qty: "0.02",
            origin: "manual",
            slPrice: "47000",
        });

        await placeLimitEntry({
            ...BOT_STAMP,
            price: "49000",
            slPrice: "48000",
        });
        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(48900));

        expect(paperState.positions).toHaveLength(1);
        expect(paperState.positions[0].origin).toBe("manual");
        expect(paperState.positions[0].botId).toBeUndefined();

        const plans = paperState.orders.filter((o) => o.planGroupId !== undefined);
        expect(plans).toHaveLength(1);
        expect(plans[0].triggerPrice).toBe("48000");
        expect(plans[0].origin).toBe("manual");
        expect(plans[0].botId).toBeUndefined();
        expect(paperExchange.cancelOrdersOwnedBy("rule-bot-1")).toBe(0);
    });

    it("cancels newly attached plans via cancelOrdersOwnedBy after a bot limit fills", async () => {
        await placeLimitEntry({
            ...BOT_STAMP,
            tpPrice: "52000",
            slPrice: "48000",
        });

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(48900));
        expect(paperState.orders.filter((o) => o.planGroupId !== undefined)).toHaveLength(2);

        expect(paperExchange.cancelOrdersOwnedBy("rule-bot-1")).toBe(2);
        expect(paperState.orders).toHaveLength(0);
        expect(paperState.positions).toHaveLength(1);
    });

    it("keeps resting orders intact when a stored tpPrice field is corrupt on reload", async () => {
        await placeLimitEntry({
            ...BOT_STAMP,
            tpPrice: "52000",
            slPrice: "48000",
        });

        const blob = JSON.parse(
            localStorage.getItem(CONSTANTS.LOCAL_STORAGE_PAPER_KEY) as string,
        ) as { orders: Record<string, unknown>[] };
        blob.orders[0].tpPrice = "not-a-number";
        localStorage.setItem(CONSTANTS.LOCAL_STORAGE_PAPER_KEY, JSON.stringify(blob));

        paperState.reloadFromStorage();

        expect(paperState.orders).toHaveLength(1);
        expect(paperState.orders[0].tpPrice).toBeUndefined();
        expect(paperState.orders[0].slPrice).toBe("48000");
    });
});

describe("BUG-0881 — break-even stops on an open paper position", () => {
    async function openAt(side: "BUY" | "SELL", price: number) {
        feed = { BTCUSDT: new Decimal(100) };
        await paperExchange.handle("/api/orders", {
            type: "place-order",
            symbol: "BTCUSDT",
            side,
            orderType: "MARKET",
            qty: "1",
            tradeSide: "OPEN",
        });
        feed = { BTCUSDT: new Decimal(price) };
        return paperState.positions[0].positionId;
    }

    const stop = () => paperState.orders.find((o) => o.planType === "SL");

    function setStop(positionId: string | undefined, slPrice: string) {
        return paperExchange.handle("/api/tpsl", {
            action: "place-position",
            params: { symbol: "BTCUSDT", positionId, slPrice },
        });
    }

    it.each([
        { side: "BUY" as const, market: 110, level: "105", quiet: 106, direction: "below" },
        { side: "SELL" as const, market: 90, level: "95", quiet: 94, direction: "above" },
    ])("$side: a stop at $level waits for the price to come back to it", async (c) => {
        const positionId = await openAt(c.side, c.market);
        await setStop(positionId, c.level);
        expect(stop()?.triggerDirection).toBe(c.direction);

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(c.market));
        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(c.quiet));
        expect(paperState.positions).toHaveLength(1);

        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(c.level));
        expect(paperState.positions).toHaveLength(0);
    });

    it("keeps the direction when a stop is modified across the entry", async () => {
        const positionId = await openAt("BUY", 110);
        await setStop(positionId, "95");
        await paperExchange.handle("/api/tpsl", {
            action: "modify",
            params: { orderId: stop()?.planGroupId, slPrice: "105" },
        });
        expect(stop()).toMatchObject({ triggerPrice: "105", triggerDirection: "below" });
        paperExchange.settleRestingOrders("BTCUSDT", new Decimal(110));
        expect(paperState.positions).toHaveLength(1);
    });

    it.each(["110", "111"])("refuses a long stop at %s with the market at 110", async (level) => {
        const positionId = await openAt("BUY", 110);
        await expect(setStop(positionId, level)).rejects.toMatchObject({
            message: expect.stringContaining("tpSlMustBeBelow"),
        });
        expect(stop()).toBeUndefined();
    });

    it("refuses when the feed has no price", async () => {
        const positionId = await openAt("BUY", 110);
        feed = {};
        await expect(setStop(positionId, "95")).rejects.toMatchObject({
            message: expect.stringContaining("referenceUnavailable"),
        });
        expect(stop()).toBeUndefined();
    });
});
